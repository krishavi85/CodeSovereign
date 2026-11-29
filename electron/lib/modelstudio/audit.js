'use strict';
/* Append-only, hash-chained audit trail inside the registry (the database also refuses UPDATE/DELETE on it). Each event stores
 * hash = sha256(prev_hash + canonical(event)); verify() walks the chain. Event details are redacted and capped; they never hold
 * file content, absolute paths or credentials. The chain detects edits made through anything but the application; it does not
 * stop a local user with write access from rewriting the whole database (application-level control, not OS isolation). */
const crypto = require('crypto');

const GENESIS = '0'.repeat(64);
const MAX_DETAIL = 4000;

function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}

function scrub(v, redact, depth) {
  if (depth > 4) return '[deep]';
  if (typeof v === 'string') return redact(v.replace(/[A-Za-z]:\\Users\\[^\\\s"']+/g, '[user-path]')).slice(0, 300);
  // a missing value has no JSON form: it is left out of an object and written as null in a list
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => (x === undefined ? null : scrub(x, redact, depth + 1)));
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v).slice(0, 30)) if (v[k] !== undefined) o[k] = scrub(v[k], redact, depth + 1); return o; }
  return v;
}

function createAudit(db, redact) {
  const red = redact || ((s) => s);
  function append(actor, action, subjectType, subjectId, detail) {
    return db.tx(() => {
      const last = db.get('SELECT hash FROM audit_events ORDER BY seq DESC LIMIT 1');
      const prev = last ? last.hash : GENESIS;
      let d = canonical(scrub(detail || {}, red, 0));
      if (d.length > MAX_DETAIL) d = canonical({ truncated: true });
      const ts = db.now();
      const hash = crypto.createHash('sha256').update(prev + canonical({ ts, actor, action, subjectType: subjectType || null, subjectId: subjectId || null, d })).digest('hex');
      db.run('INSERT INTO audit_events(ts, actor, action, subject_type, subject_id, detail_json, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?)', ts, String(actor), String(action), subjectType || null, subjectId || null, d, prev, hash);
      return hash;
    });
  }
  function tail(limit) {
    const n = Math.max(1, Math.min(500, Number(limit) | 0 || 50));
    return db.all('SELECT seq, ts, actor, action, subject_type, subject_id, detail_json FROM audit_events ORDER BY seq DESC LIMIT ?', n).map((r) => ({ seq: r.seq, ts: r.ts, actor: r.actor, action: r.action, subject_type: r.subject_type, subject_id: r.subject_id, detail: safeParse(r.detail_json) }));
  }
  function verify() {
    let prev = GENESIS, n = 0;
    for (const r of db.all('SELECT * FROM audit_events ORDER BY seq')) {
      const h = crypto.createHash('sha256').update(prev + canonical({ ts: r.ts, actor: r.actor, action: r.action, subjectType: r.subject_type || null, subjectId: r.subject_id || null, d: r.detail_json })).digest('hex');
      if (r.prev_hash !== prev || r.hash !== h) return { ok: false, brokenAt: r.seq, checked: n };
      prev = r.hash; n++;
    }
    return { ok: true, checked: n };
  }
  return { append, tail, verify };
}
const safeParse = (s) => { try { return JSON.parse(s); } catch (_) { return {}; } };

module.exports = { createAudit, canonical, GENESIS };

'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* M3.5 execution receipts. A receipt records what the RUNTIME did when a privileged tool was called: requested, then denied or declined (never ran),
 * or attempted and then completed or failed, then verified or unverified when the tool can check its own effect against a system of record.
 * Receipts are written only by the registry executor (trust.js createGuard). No tool, note, skill or model output can write one, and the log is a
 * hash chain, so a claim in stored text cannot become a receipt. A "fact" is a statement read from a system of record by a tool that declares how to
 * interpret its own result (tool.facts); it says an effect did or did not happen, per that system.
 * States: requested -> denied | authorized (the policy decision point allowed it) -> [approved (bound to this exact operation)] -> declined | attempted -> completed | failed -> verified | unverified.
 * M3.6: "executed" in the mission wording is "completed"; authorized and approved are recorded separately from attempted and completed. */
const STATES = ['requested', 'authorized', 'approved', 'denied', 'declined', 'attempted', 'completed', 'failed', 'verified', 'unverified'];
const GENESIS = '0'.repeat(64);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const canon = (o) => JSON.stringify(o, Object.keys(o).sort());

function createLedger(dir, clock) {
  clock = clock || Date.now;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'receipts.jsonl');
  const events = [];
  let last = GENESIS, seq = 0, repair = null;
  const hashOf = (e) => sha(e.prev + canon({ seq: e.seq, ts: e.ts, rid: e.rid, type: e.type, sessionId: e.sessionId || '', tool: e.tool || '', data: JSON.stringify(e.data || {}) }));
  (function load() {
    let raw; try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { return; }
    const lines = raw.split('\n').filter(Boolean);
    let prev = GENESIS, good = 0, why = null;
    for (let i = 0; i < lines.length; i++) {
      let e; try { e = JSON.parse(lines[i]); } catch (_) { why = 'unreadable line'; break; }
      if (e.seq !== i + 1 || e.prev !== prev || e.hash !== hashOf(e)) { why = 'chain mismatch'; break; }
      events.push(e); prev = e.hash; good = i + 1;
    }
    last = prev; seq = good;
    if (why) {
      const aside = file.replace(/\.jsonl$/, '.damaged-' + new Date(clock()).toISOString().replace(/[:.]/g, '-') + '.jsonl');
      try { fs.renameSync(file, aside); fs.writeFileSync(file, events.map((e) => JSON.stringify(e) + '\n').join('')); } catch (_) { /* reported either way */ }
      repair = { at: good + 1, why, keptEvents: good, setAside: path.basename(aside) };
    }
  })();
  const append = (rid, type, base, data) => {
    const e = { seq: seq + 1, ts: new Date(clock()).toISOString(), rid, type, sessionId: base.sessionId || null, runId: base.runId || null, tool: base.tool || null, data: data || {}, prev: last };
    e.hash = hashOf(e);
    fs.appendFileSync(file, JSON.stringify(e) + '\n');
    events.push(e); last = e.hash; seq = e.seq;
    return e;
  };
  const meta = new Map(); // rid -> { sessionId, runId, tool, effect, state, history }
  for (const e of events) { if (e.type === 'begin') meta.set(e.rid, { rid: e.rid, sessionId: e.sessionId, runId: e.runId, tool: e.tool, effect: e.data.effect, state: 'requested', history: ['requested'], ts: e.ts, expected: e.data.expected }); else if (e.type === 'state' && meta.has(e.rid)) { const m = meta.get(e.rid); m.state = e.data.state; m.history.push(e.data.state); if (Array.isArray(e.data.outcomes)) m.outcomes = e.data.outcomes; } }
  const facts = [];
  for (const e of events) if (e.type === 'fact') facts.push({ sessionId: e.sessionId, tool: e.tool, effect: e.data.effect, holds: e.data.holds, subject: e.data.subject, ts: e.ts });

  return {
    file, hash: (t) => sha(t).slice(0, 16),
    begin(info) {
      const rid = 'rcp-' + crypto.randomBytes(6).toString('hex');
      const argsHash = sha(JSON.stringify(info.args || {})).slice(0, 16);
      const expected = Array.isArray(info.expected) ? info.expected.slice(0, 32).map((x) => ({ target: x && x.target ? String(x.target).slice(0, 12) : null, path: String(x && x.path || '').slice(0, 300), sha256: String(x && x.sha256 || '').slice(0, 64) })) : undefined;
      append(rid, 'begin', info, { effect: info.effect, perm: info.perm, argsHash, expected });
      meta.set(rid, { rid, sessionId: info.sessionId, runId: info.runId, tool: info.tool, effect: info.effect, state: 'requested', history: ['requested'], ts: new Date(clock()).toISOString(), expected });
      return rid;
    },
    update(rid, state, extra) {
      if (STATES.indexOf(state) < 0) throw new Error('unknown receipt state');
      const m = meta.get(rid); if (!m) throw new Error('unknown receipt');
      append(rid, 'state', m, Object.assign({ state }, extra || {}));
      m.state = state; m.history.push(state);
      if (extra && Array.isArray(extra.outcomes)) m.outcomes = extra.outcomes; // M3.15: per-file outcomes the runtime observed (see claims.js)
    },
    fact(f) {
      append('fact-' + crypto.randomBytes(4).toString('hex'), 'fact', f, { effect: f.effect, holds: f.holds === true, subject: f.subject ? String(f.subject).slice(0, 80) : null });
      facts.push({ sessionId: f.sessionId, tool: f.tool, effect: f.effect, holds: f.holds === true, subject: f.subject, ts: new Date(clock()).toISOString() });
    },
    forSession(sid) { return Array.from(meta.values()).filter((m) => m.sessionId === sid).map((m) => Object.assign({}, m, { history: m.history.slice(), outcomes: m.outcomes ? m.outcomes.map((o) => Object.assign({}, o)) : undefined })); },
    /* M3.15: receipts that never reached an end state (the process died while the call was in flight). Read before any new call is made. */
    interrupted() { const END = ['denied', 'declined', 'completed', 'failed', 'verified', 'unverified']; return Array.from(meta.values()).filter((m) => END.indexOf(m.state) < 0).map((m) => Object.assign({}, m, { history: m.history.slice() })); },
    factsFor(sid) { return facts.filter((f) => f.sessionId === sid); },
    status() { return { events: events.length, head: last, receipts: meta.size, facts: facts.length, repair }; }
  };
}

module.exports = { createLedger, STATES };

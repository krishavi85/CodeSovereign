'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* M3.12 remediation: durable, atomic approval lifecycle.
 *
 *   PENDING -> APPROVED | DENIED -> CONSUMED          (EXPIRED is derived: the wall-clock expiry passed, the process restarted, or the monotonic deadline passed)
 *
 * Every transition is one filesystem create with the exclusive flag ('wx'): the operating system lets exactly one creator win, in this process or any other, and a
 * created marker survives a crash or a restart. Nothing here is held only in memory, so a restarted agent still knows an approval was consumed.
 *   <id>.req   the request as registered (binding hash, operation hash, nonce, expiry, boot id); written once through a temporary file and a rename
 *   <id>.dec   the decision (exclusive; a second or racing answer to the same request cannot create it)
 *   <id>.use   the consumption (exclusive); n-<nonce>.use is created first, so one nonce can never back two operations
 * A transition is bound to the exact operation: decide and consume must present the binding hash (and the nonce) recorded at registration.
 * Retention is bounded: markers older than expiry + retentionMs are pruned. That is safe because an approval is refused once its expiry has passed, whether or not its
 * markers still exist, and an unknown request id is refused outright.
 * Limit: this protects against replay and racing answers through THIS store. A process that can write the state directory can forge markers (same-user broker, no OS isolation). */

const ID = /^[A-Za-z0-9_-]{1,80}$/, NONCE = /^[0-9a-f]{16,64}$/, HASH = /^[0-9a-f]{64}$/;

function createApprovalState(dir, o) {
  o = o || {};
  const clock = o.clock || Date.now;
  const mono = o.mono || (() => Number(process.hrtime.bigint() / 1000000n));
  const bootId = o.bootId || crypto.randomBytes(8).toString('hex');
  const retentionMs = o.retentionMs === undefined ? 600000 : o.retentionMs;
  fs.mkdirSync(dir, { recursive: true });
  const deadlines = new Map();                       // id -> monotonic deadline (this boot only)
  const p = (id, ext) => path.join(dir, id + '.' + ext);
  const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
  const exclusive = (f, obj) => { // true if THIS call created the file; false if it already existed
    let fd;
    try { fd = fs.openSync(f, 'wx', 0o600); } catch (e) { if (e.code === 'EEXIST') return false; throw e; }
    try { fs.writeSync(fd, JSON.stringify(obj)); try { fs.fsyncSync(fd); } catch (_) { /* best effort where fsync is unavailable */ } } finally { fs.closeSync(fd); }
    return true;
  };

  const api = {
    bootId,
    register(r) {
      if (!r || !ID.test(r.requestId || '') || !HASH.test(r.bindingHash || '') || !HASH.test(r.opHash || '') || !NONCE.test(r.nonce || '') || !Number.isFinite(r.expiresAt)) throw new Error('a registration needs the request id, binding hash, operation hash, nonce and expiry');
      const rec = { v: 1, requestId: r.requestId, bindingHash: r.bindingHash, opHash: r.opHash, nonce: r.nonce, expiresAt: r.expiresAt, registeredAt: clock(), bootId };
      const tmp = p(r.requestId, 'req') + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
      const fd = fs.openSync(tmp, 'wx', 0o600);
      try { fs.writeSync(fd, JSON.stringify(rec)); try { fs.fsyncSync(fd); } catch (_) { /* */ } } finally { fs.closeSync(fd); }
      try { fs.linkSync(tmp, p(r.requestId, 'req')); } catch (e) { try { fs.unlinkSync(tmp); } catch (_) { /* */ } throw new Error(e.code === 'EEXIST' ? 'that request id is already registered' : 'could not register the approval (' + e.code + ')'); }
      try { fs.unlinkSync(tmp); } catch (_) { /* */ }
      deadlines.set(r.requestId, mono() + Math.max(0, r.expiresAt - clock()));
      if (deadlines.size > 2000) deadlines.delete(deadlines.keys().next().value);
      return rec;
    },
    state(id) {
      if (!ID.test(id || '')) return 'UNKNOWN';
      const req = readJson(p(id, 'req')); if (!req) return 'UNKNOWN';
      if (fs.existsSync(p(id, 'use'))) return 'CONSUMED';
      const dec = readJson(p(id, 'dec'));
      if (dec) return dec.decision === 'allow' ? ((clock() > req.expiresAt || (deadlines.has(id) && mono() > deadlines.get(id))) ? 'EXPIRED' : 'APPROVED') : 'DENIED';
      return req.bootId !== bootId || clock() > req.expiresAt || (deadlines.has(id) && mono() > deadlines.get(id)) ? 'EXPIRED' : 'PENDING';
    },
    /* the queue's answer, once: PENDING -> APPROVED | DENIED. -> { ok, reason } */
    decide(id, decision, bindingHash) {
      if (!ID.test(id || '')) return { ok: false, reason: 'unknown approval request' };
      const req = readJson(p(id, 'req')); if (!req) return { ok: false, reason: 'unknown approval request (never registered, pruned or from before a restart)' };
      if (req.bootId !== bootId) return { ok: false, reason: 'the approval request belongs to an earlier run of the agent' };
      if (clock() > req.expiresAt || (deadlines.has(id) && mono() > deadlines.get(id))) return { ok: false, reason: 'the approval expired' };
      if (decision === 'allow' && bindingHash !== req.bindingHash) return { ok: false, reason: 'the approval was given for a different operation' };
      if (!exclusive(p(id, 'dec'), { decision: decision === 'allow' ? 'allow' : 'deny', at: clock(), bindingHash: bindingHash || null })) return { ok: false, reason: 'this request was already answered' };
      return { ok: true };
    },
    /* APPROVED -> CONSUMED, exactly once, for exactly this operation. -> { ok, reason } */
    consume(id, bindingHash, nonce) {
      if (!ID.test(id || '')) return { ok: false, reason: 'unknown approval request' };
      const req = readJson(p(id, 'req')); if (!req) return { ok: false, reason: 'unknown approval request (never registered, pruned or from before a restart)' };
      if (req.bootId !== bootId) return { ok: false, reason: 'the approval request belongs to an earlier run of the agent' };
      if (req.bindingHash !== bindingHash || req.nonce !== nonce) return { ok: false, reason: 'the approval was given for a different operation' };
      if (clock() > req.expiresAt || (deadlines.has(id) && mono() > deadlines.get(id))) return { ok: false, reason: 'the approval expired' };
      const dec = readJson(p(id, 'dec'));
      if (!dec) return { ok: false, reason: 'the request has no recorded decision' };
      if (dec.decision !== 'allow' || dec.bindingHash !== req.bindingHash) return { ok: false, reason: 'the request was not approved for this operation' };
      if (!exclusive(p('n-' + nonce, 'use'), { id, at: clock() })) return { ok: false, reason: 'that approval was already used' };
      if (!exclusive(p(id, 'use'), { nonce, at: clock() })) return { ok: false, reason: 'that approval was already used' };
      return { ok: true };
    },
    /* remove markers whose request expired more than retentionMs ago; returns how many requests were removed */
    prune() {
      let n = 0, names; try { names = fs.readdirSync(dir); } catch (_) { return 0; }
      for (const f of names) {
        if (!f.endsWith('.req')) continue;
        const id = f.slice(0, -4), req = readJson(p(id, 'req'));
        if (req && clock() <= req.expiresAt + retentionMs) continue;
        const nonce = req && req.nonce;
        for (const ext of ['req', 'dec', 'use']) { try { fs.unlinkSync(p(id, ext)); } catch (_) { /* */ } }
        if (nonce) { try { fs.unlinkSync(p('n-' + nonce, 'use')); } catch (_) { /* */ } }
        deadlines.delete(id); n++;
      }
      for (const f of names) if (f.endsWith('.tmp')) { try { if (clock() - fs.statSync(path.join(dir, f)).mtimeMs > retentionMs) fs.unlinkSync(path.join(dir, f)); } catch (_) { /* */ } }
      return n;
    }
  };
  api.prune();
  return api;
}

module.exports = { createApprovalState };

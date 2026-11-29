'use strict';
const { verifyMac, sha } = require('./protocol');
const { safeWrite, reconcileTemps } = require('./fileops');

/* The broker's order engine, shared by the two transports (child.js: stdio pipe; spool-child.js: spool folder). It knows nothing about transport.
 * handle(order) -> { ok, ... } without signing; the transport signs and sends. All limits come from `cfg`, which the transport takes from its own trusted
 * source (the start message for the pipe broker, an administrator-owned config file for the spool broker), never from an order. */
function createEngine({ key, cfg, test }) {
  const seen = new Set();
  const cancelled = new Set();
  const cancel = (id) => { cancelled.add(String(id)); if (cancelled.size > 1000) cancelled.delete(cancelled.values().next().value); };
  async function handle(o) {
    const t0 = Date.now();
    const fail = (code, message, stage) => ({ ok: false, error: code, message, stage: stage || 'broker', ms: Date.now() - t0 });
    if (!verifyMac(key, o)) return fail('BAD_MAC', 'the work order is not authentic', 'auth');
    if (typeof o.id !== 'string' || typeof o.nonce !== 'string' || o.nonce.length < 16) return fail('BAD_ORDER', 'malformed work order', 'auth');
    if (seen.has(o.nonce)) return fail('REPLAY', 'this work order was already executed', 'auth');
    const now = Date.now();
    if (typeof o.expiresAt !== 'number' || typeof o.issuedAt !== 'number' || o.expiresAt < now || o.expiresAt - o.issuedAt > 120000 || o.issuedAt > now + 5000) return fail('EXPIRED', 'the work order has expired or has an invalid lifetime', 'auth');
    seen.add(o.nonce); if (seen.size > 10000) seen.delete(seen.values().next().value);
    if (o.op !== 'create' && o.op !== 'overwrite' && o.op !== 'reconcile') return fail('BAD_OP', 'unsupported operation', 'auth');
    if (o.op === 'overwrite' && cfg.allowOverwrite !== true) return fail('OP_NOT_ALLOWED', 'overwrite is not enabled for this broker', 'auth');
    if (typeof o.content !== 'string' || sha(Buffer.from(o.content, 'utf8')) !== o.contentSha256) return fail('HASH_MISMATCH', 'the content does not match the approved hash', 'auth');
    if (cancelled.has(o.id)) { cancelled.delete(o.id); return fail('ABORTED', 'cancelled before it started', 'queue'); }
    // M3.15: recovery of this installation's own orphaned temp files. Its limits come from cfg and fileops, not from the order; the order only chooses dry-run and a minimum age (clamped).
    if (o.op === 'reconcile') {
      try { const a = o.args && typeof o.args === 'object' ? o.args : {}; return { ok: true, reconcile: reconcileTemps({ workspace: cfg.workspaceReal, tempKey: cfg.tempKey, ageMs: a.ageMs, dryRun: a.dryRun !== false, maxBytes: cfg.maxBytes }), ms: Date.now() - t0 }; } catch (e) { return fail('RECONCILE_FAILED', String(e && e.message || e).slice(0, 200), 'reconcile'); }
    }
    try {
      const hooks = test && cfg.testDelay ? { beforeCommit: () => { if (cfg.testDelay.mode === 'busy') { const e = Date.now() + cfg.testDelay.ms; while (Date.now() < e) { /* uninterruptible work, as a slow disk would be */ } } } } : undefined;
      if (test && cfg.testDelay && cfg.testDelay.mode === 'sleep') { const end = Date.now() + cfg.testDelay.ms; while (Date.now() < end && !cancelled.has(o.id)) await new Promise((r) => setTimeout(r, 20)); }
      if (cancelled.has(o.id)) { cancelled.delete(o.id); return fail('ABORTED', 'cancelled before it started', 'queue'); }
      const res = safeWrite({ workspace: cfg.workspaceReal, path: o.path, content: o.content, mode: o.op, maxBytes: cfg.maxBytes, extensions: cfg.extensions, deadlineMs: cfg.deadlineMs, hooks, noFsync: true, tempKey: cfg.tempKey });
      return { ok: true, path: res.path, sha256: res.sha256, bytes: res.bytes, mode: res.mode, pinned: res.pinned === true, ms: Date.now() - t0 };
    } catch (e) { return { ok: false, error: String(e.code || 'ERROR'), message: String(e.message).slice(0, 300), stage: e.stage || 'write', ms: Date.now() - t0 }; }
  }
  return { handle, cancel };
}

module.exports = { createEngine };

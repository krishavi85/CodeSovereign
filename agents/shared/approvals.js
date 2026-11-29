'use strict';
const { uid, now } = require('./util');

// pending approvals live in memory on purpose: after a restart nothing is pending, so nothing can be approved by a stale request.
// Unanswered requests are denied when they time out.
//
// Contract (v2, additive; every consumer written against v1 keeps working):
//   request(info)  -> Promise<{ decision: 'allow'|'deny', reason, id, bind, echo, decidedAt }>
//       `echo` is the hash the DECIDER supplied (undefined if none): a caller that must be sure the decider was shown this exact operation compares echo with the hash
//       it computed, instead of trusting `bind` (which is simply what the caller sent).
//       `info` is free-form for the caller; if it carries `bind` (an operation hash the caller computed), the answer carries the same `bind`, so the caller
//       can reject an answer that belongs to another operation. `id` is the approval reference (unique per request, usable once).
//   decide(id, decision, bind?) -> boolean       (v1 signature and meaning; the optional third argument is the hash the decider was shown)
//       info.requireBind === true (opt-in, needs info.bind): an allow is accepted only if it echoes that hash
//   decideDetailed(id, decision, bind?) -> { decided, reason }   same, with the reason an answer was refused
//   requestBound(build) -> Promise<same answer>   (v3) id and expiry are assigned before the request info is built, so the info (and the hash the decider must echo) can name them
//   list() -> [{ id, createdAt, expiresAt, info }]
class ApprovalQueue {
  constructor(opts) { this.pending = new Map(); this.timeoutMs = (opts && opts.timeoutMs) || 120000; this.onChange = (opts && opts.onChange) || function () {}; }
  request(info) { return this._open(uid('apr'), info); }
  /* v3, two-stage (M3.12): the queue assigns the request id and its expiry FIRST and hands them to `build`, which returns the request info. A caller that must bind an
   * approval cryptographically to this exact request (id and expiry inside the hash it asks the decider to echo) builds its binding there. build({ id, createdAt,
   * expiresAt, expiresAtMs }) runs synchronously; if it throws, nothing is queued and the promise rejects. If the info carries a binding record, its requestId must be
   * this id (the queue refuses a record that names another request). */
  requestBound(build) {
    const id = uid('apr'), createdAt = now(), expiresAtMs = Date.parse(createdAt) + this.timeoutMs;
    let info;
    try {
      info = build({ id, createdAt, expiresAt: new Date(expiresAtMs).toISOString(), expiresAtMs });
      if (info && info.binding && (info.binding.requestId !== id || info.binding.expiresAt !== expiresAtMs)) throw new Error('the binding record does not name this request');
    } catch (e) { return Promise.reject(e); }
    return this._open(id, info, createdAt);
  }
  _open(id, info, createdAt0) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => this._settle(id, 'deny', 'timed out'), this.timeoutMs);
      const createdAt = createdAt0 || now();
      this.pending.set(id, { id, createdAt, expiresAt: new Date(Date.parse(createdAt) + this.timeoutMs).toISOString(), info, resolve, timer });
      this.onChange('requested', { id, info });
    });
  }
  _settle(id, decision, why, echo, extra) {
    const p = this.pending.get(id);
    if (!p) return false;
    clearTimeout(p.timer); this.pending.delete(id);
    p.resolve({ decision, reason: why || 'decided by the user', id, bind: p.info && p.info.bind !== undefined ? p.info.bind : undefined, echo, decidedAt: now(), by: extra && extra.by, attest: extra && extra.attest });
    this.onChange('decided', { id, decision });
    return true;
  }
  decideDetailed(id, decision, bind, extra) {
    const p = this.pending.get(id);
    if (!p) return { decided: false, reason: 'no such pending approval (already decided, expired or from before a restart)' };
    // M3.12 remediation: a request marked requireOwner (privileged operations) is decided only with the owner credential. `extra.by` is set by the HTTP layer from the credential, never from the body.
    if (p.info && p.info.requireOwner === true && !(extra && (extra.by === 'owner' || extra.by === 'approver'))) return { decided: false, reason: 'this approval must be given with the owner credential' };
    if (Date.now() > Date.parse(p.expiresAt)) return { decided: false, reason: 'this approval request has expired' };
    // an allow for a different operation than the one the decider was shown is refused and the request stays pending
    if (decision === 'allow' && bind !== undefined && p.info && p.info.bind !== undefined && p.info.bind !== bind) return { decided: false, reason: 'the operation hash does not match this request' };
    // opt-in strictness: a request created with `requireBind: true` accepts an allow only from a decider that echoes the operation hash it was shown
    if (decision === 'allow' && p.info && p.info.requireBind === true && p.info.bind !== undefined && bind !== p.info.bind) return { decided: false, reason: 'this approval must echo the operation hash that was shown' };
    return { decided: this._settle(id, decision === 'allow' ? 'allow' : 'deny', undefined, bind, extra), reason: null };
  }
  decide(id, decision, bind, extra) { return this.decideDetailed(id, decision, bind, extra).decided; }
  list() { return Array.from(this.pending.values()).map((p) => ({ id: p.id, createdAt: p.createdAt, expiresAt: p.expiresAt, info: p.info })); }
  denyAll(why) { for (const id of Array.from(this.pending.keys())) this._settle(id, 'deny', why || 'shutting down'); }
}

module.exports = { ApprovalQueue };

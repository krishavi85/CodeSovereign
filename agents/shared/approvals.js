'use strict';
const { uid, now } = require('./util');

// pending approvals live in memory on purpose: after a restart nothing is pending, so nothing can be approved by a stale request.
// Unanswered requests are denied when they time out.
class ApprovalQueue {
  constructor(opts) { this.pending = new Map(); this.timeoutMs = (opts && opts.timeoutMs) || 120000; this.onChange = (opts && opts.onChange) || function () {}; }
  request(info) {
    const id = uid('apr');
    return new Promise((resolve) => {
      const timer = setTimeout(() => this._settle(id, 'deny', 'timed out'), this.timeoutMs);
      this.pending.set(id, { id, createdAt: now(), info, resolve, timer });
      this.onChange('requested', { id, info });
    });
  }
  _settle(id, decision, why) {
    const p = this.pending.get(id);
    if (!p) return false;
    clearTimeout(p.timer); this.pending.delete(id);
    p.resolve({ decision, reason: why || 'decided by the user' });
    this.onChange('decided', { id, decision });
    return true;
  }
  decide(id, decision) { return this._settle(id, decision === 'allow' ? 'allow' : 'deny'); }
  list() { return Array.from(this.pending.values()).map((p) => ({ id: p.id, createdAt: p.createdAt, info: p.info })); }
  denyAll(why) { for (const id of Array.from(this.pending.keys())) this._settle(id, 'deny', why || 'shutting down'); }
}

module.exports = { ApprovalQueue };

'use strict';

/* Compatibility shim for the shared approval queue. Since the queue's v2 contract (agents/shared/approvals.js) the answer carries the request id and the
 * operation hash natively and this function does nothing. Against an older shared runtime (answers are only { decision, reason }) it wraps the queue
 * INSTANCE so that the answer carries `id` and `bind` here too; the shared file is never modified. Returns 'native' or 'wrapped'. */
function ensureNativeApprovalFields(queue) {
  if (!queue || typeof queue.request !== 'function') return 'none';
  if (typeof queue.decideDetailed === 'function') return 'native';
  if (queue.__approvalCompat) return 'wrapped';
  const orig = queue.request.bind(queue);
  queue.request = function (info) {
    const p = orig(info);
    let id = null; try { const e = queue.list().find((x) => x.info === info); id = e ? e.id : null; } catch (_) { id = null; }
    return p.then((r) => Object.assign({}, r, { id: r && r.id !== undefined ? r.id : (id === null ? undefined : id), bind: r && r.bind !== undefined ? r.bind : (info && info.bind !== undefined ? info.bind : undefined) }));
  };
  Object.defineProperty(queue, '__approvalCompat', { value: true });
  return 'wrapped';
}

module.exports = { ensureNativeApprovalFields };

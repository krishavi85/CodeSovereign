'use strict';
const crypto = require('crypto');

/* M3.12 approval display integrity.
 *
 * What the user is shown must be the operation the authorization system validated. This module is the single definition of that representation:
 *   - buildDisplay(binding, fullArgs): the exact data an approval prompt must present, derived only from the binding record and the complete serialized arguments
 *     (nothing is shortened: a request whose arguments are too large to present in full is refused before it is asked, see MAX_PRESENT);
 *   - render(display): the text a client shows, produced only from the display record;
 *   - presentApproval(entry, opts): the REFERENCE CLIENT. It takes a pending approval as listed by the queue, re-derives everything from the binding and the full
 *     arguments, and returns { ok, problems, text, echo }. `echo` (the hash the decider sends back) is released only when what would be shown is consistent with
 *     what is bound. A client that shows something else, or echoes without checking, is outside this guarantee (the guard still requires the exact hash, but it cannot
 *     see a screen).
 * Everything here is deterministic and has no model in it. */

const MAX_PRESENT = 16000;   // characters of serialized arguments a prompt must be able to show in full
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const stable = (v) => { if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']'; if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}'; return JSON.stringify(v === undefined ? null : v); };

// the binding record without its own display hash (the display is derived from the rest)
const withoutDisplayHash = (b) => { const c = Object.assign({}, b); delete c.displayHash; return c; };

function buildDisplay(binding, fullArgs) {
  const b = binding;
  return { v: 1, request: b.requestId, user: b.user, agent: b.agent, route: b.via, session: b.sessionId, run: b.runId, operation: b.operation, tool: b.tool, targets: (b.resources || []).slice(), details: String(fullArgs), argsHash: b.argsHash, expiresAt: b.expiresAt };
}

function render(display) {
  let args = display.details; try { args = JSON.stringify(JSON.parse(display.details), null, 2); } catch (_) { /* shown as is */ }
  return [
    'APPROVAL REQUEST ' + display.request,
    'Operation: ' + display.operation + ' (' + display.tool + ')',
    'Target: ' + display.targets.join(', '),
    'Requested by agent ' + display.agent + ' for user ' + display.user + ' via ' + display.route,
    'Session ' + display.session + ', run ' + display.run,
    'Expires: ' + new Date(display.expiresAt).toISOString(),
    'Exact arguments (' + display.details.length + ' characters, sha256 ' + display.argsHash.slice(0, 16) + '):',
    args
  ].join('\n');
}

/* entry: one element of queue.list(): { id, createdAt, expiresAt, info }. opts: { now (ms) } -> { ok, problems[], text, echo } */
function presentApproval(entry, opts) {
  const now = (opts && opts.now) || Date.now();
  const problems = [];
  const info = entry && entry.info, b = info && info.binding;
  if (!info || !b || typeof info.bind !== 'string' || typeof info.fullArgs !== 'string' || !info.display) return { ok: false, problems: ['the request carries no operation binding or no complete arguments; it cannot be presented'], text: null, echo: null };
  if (entry.id !== b.requestId) problems.push('the request id differs from the id inside the binding');
  if (sha(stable(b)) !== info.bind) problems.push('the binding hash does not match the binding record');
  if (sha(info.fullArgs) !== b.argsHash) problems.push('the arguments shown do not match the bound content hash (changed or shortened)');
  const rebuilt = buildDisplay(withoutDisplayHash(b), info.fullArgs);
  if (sha(stable(rebuilt)) !== b.displayHash) problems.push('the display data does not match the display hash in the binding');
  if (stable(rebuilt) !== stable(info.display)) problems.push('the display record differs from the one derived from the binding');
  if (stable(info.resources || null) !== stable(b.resources)) problems.push('the target listed with the request differs from the bound target');
  if (info.effect !== b.operation || info.tool !== b.tool) problems.push('the operation listed with the request differs from the bound operation');
  if (!info.identity || info.identity.user !== b.user || info.identity.agent !== b.agent) problems.push('the identity listed with the request differs from the bound identity');
  if (entry.expiresAt && Date.parse(entry.expiresAt) !== b.expiresAt) problems.push('the queue expiry differs from the bound expiry');
  if (now > b.expiresAt) problems.push('the request has expired (stale prompt)');
  if (problems.length) return { ok: false, problems, text: null, echo: null };
  return { ok: true, problems: [], text: render(rebuilt), echo: info.bind };
}

module.exports = { MAX_PRESENT, buildDisplay, render, presentApproval, withoutDisplayHash, sha, stable };

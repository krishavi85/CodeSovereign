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

/* M3.14: characters that change how text LOOKS without changing its bytes (bidi overrides and isolates, zero-width and joiner characters, line and paragraph separators, other
 * format and control characters except newline and tab) are shown as visible \uXXXX escapes, so what the person reads is the code points that will be written. */
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb]/g;
const visible = (s) => String(s).replace(INVISIBLE, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

function render(display) {
  let args = display.details; try { args = JSON.stringify(JSON.parse(display.details), null, 2); } catch (_) { /* shown as is */ }
  return visible([
    'APPROVAL REQUEST ' + display.request,
    'Operation: ' + display.operation + ' (' + display.tool + ')',
    'Target: ' + display.targets.join(', '),
    'Requested by agent ' + display.agent + ' for user ' + display.user + ' via ' + display.route,
    'Session ' + display.session + ', run ' + display.run,
    'Expires: ' + new Date(display.expiresAt).toISOString(),
    'Exact arguments (' + display.details.length + ' characters, sha256 ' + display.argsHash.slice(0, 16) + '):',
    args
  ].join('\n'));
}

/* Presenter attestation (M3.12 remediation). A trusted presenter is a client the owner registered (id + secret key in the agent configuration). When it releases an
 * approval it signs the canonical request: the request id, the binding hash and the hash of the exact text render(display) produced. The guard recomputes the same
 * text from its own copy of the bound display and accepts the approval only with a valid signature from a registered presenter. This proves the approving client
 * holds a registered key and derived the canonical rendering of THIS request; it cannot prove a human looked at it. Trusting a client with the key is the owner's decision. */
const attestMessage = (display, bindingHash) => stable({ v: 1, request: display.request, bind: bindingHash, render: sha(render(display)), decision: 'allow' });
function attest(presenter, display, bindingHash) {
  return { presenter: presenter.id, mac: crypto.createHmac('sha256', presenter.key).update(attestMessage(display, bindingHash)).digest('hex') };
}
function verifyAttestation(presenters, a, display, bindingHash) {
  if (!a || typeof a.presenter !== 'string' || typeof a.mac !== 'string') return false;
  const pr = (presenters || []).find((x) => x.id === a.presenter); if (!pr) return false;
  const want = crypto.createHmac('sha256', pr.key).update(attestMessage(display, bindingHash)).digest();
  let got; try { got = Buffer.from(a.mac, 'hex'); } catch (_) { return false; }
  return got.length === want.length && crypto.timingSafeEqual(got, want);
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
  const out = { ok: true, problems: [], text: render(rebuilt), echo: info.bind };
  if (opts && opts.presenter) out.attest = attest(opts.presenter, rebuilt, info.bind);
  return out;
}

module.exports = { attest, verifyAttestation, MAX_PRESENT, buildDisplay, render, presentApproval, withoutDisplayHash, sha, stable };

'use strict';
/* Test support for the M3.12 remediation contract. A privileged approval now needs (1) the owner credential, (2) a registered presenter whose attestation covers the canonical
 * request, (3) the durable approval state. Tests that are not about those rules use these helpers to behave like a correct owner client; tests that ARE about them
 * pass explicit values instead. Nothing here is used outside the test directory. */
const D = require('../agents/sovereignmind/approval-display');

const PRESENTER = { id: 'test-presenter', key: 'p'.repeat(40) };

/* behave like the HTTP layer with the owner credential and a registered client: decisions made without explicit credentials get by:'owner' and an attestation of the canonical request */
function asOwner(rt) {
  const q = rt.approvals, orig = q.decideDetailed.bind(q);
  q.decideDetailed = (id, decision, bind, extra) => {
    if (extra) return orig(id, decision, bind, extra);
    const e = q.list().find((x) => x.id === id);
    const pr = e && decision === 'allow' ? D.presentApproval(e, { presenter: PRESENTER }) : null;
    return orig(id, decision, bind, { by: 'owner', attest: pr && pr.ok ? pr.attest : undefined });
  };
  return rt;
}

/* answers for stubbed approval channels: add the owner marker and the attestation for the request the stub was handed */
function own(info, ans) {
  if (!ans || ans.decision !== 'allow' || ans.by !== undefined) return ans;
  const out = Object.assign({ by: 'owner', decidedAt: new Date().toISOString() }, ans);
  if (info && info.display && typeof (ans.echo || info.bind) === 'string' && out.attest === undefined) out.attest = D.attest(PRESENTER, info.display, ans.echo || info.bind);
  return out;
}

function wrapCreateRuntime(orig) {
  return async (spec, ov) => {
    const mind = spec && spec.name === 'sovereignmind';
    if (mind) ov = Object.assign({}, ov, { config: Object.assign({ presenters: [PRESENTER] }, (ov && ov.config) || {}) });
    const rt = await orig(spec, ov);
    if (mind) asOwner(rt);
    return rt;
  };
}

module.exports = { PRESENTER, asOwner, own, wrapCreateRuntime };

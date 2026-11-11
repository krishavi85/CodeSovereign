'use strict';
/* The independent verifier. It is NOT a model and it shares no code path with either brain's output handling: it re-validates the stored patch
 * proposal from the bytes, then applies deterministic checks. Only a verification produced here can make a run `verified`
 * (and the database refuses `verified` without it, see migration 7). */
const contracts = require('./contracts');
const { redactText, injectionMarkers } = require('../modelstudio/dataset/scan');

const VERIFIER_ID = 'independent-verifier-1';
const MAX_TOTAL_BYTES = 120000;

/* verify({ patchText, acceptance }) -> { verdict:'pass'|'fail', checks:[{name, ok, detail?}] } */
function verify({ patchText, acceptance }) {
  const checks = []; const add = (name, ok, detail) => checks.push(Object.assign({ name, ok: !!ok }, detail ? { detail: String(detail).slice(0, 160) } : {}));
  let patch = null;
  try { patch = JSON.parse(patchText); } catch (_) { /* reported below */ }
  add('parses', patch !== null && typeof patch === 'object');
  if (!patch) return { verdict: 'fail', checks };
  const errs = contracts.check('patchProposal', patch);
  add('contract', errs.length === 0, errs[0]);
  if (errs.length) return { verdict: 'fail', checks };
  add('paths_safe', patch.files.every((f) => contracts.safePath(f.path)));
  add('size_bounds', patch.files.reduce((n, f) => n + Buffer.byteLength(f.content), 0) <= MAX_TOTAL_BYTES);
  add('no_secrets', patch.files.every((f) => redactText(f.content).total === 0));
  add('no_embedded_instructions', patch.files.every((f) => injectionMarkers(f.content).length === 0));
  for (const a of acceptance || []) {
    const f = patch.files.find((x) => x.path === a.path);
    add('acceptance:' + a.path, !!f && f.content.includes(a.mustContain), f ? 'token not found' : 'file not in the patch');
  }
  return { verdict: checks.every((c) => c.ok) ? 'pass' : 'fail', checks };
}

module.exports = { verify, VERIFIER_ID };

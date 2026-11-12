'use strict';
/* Is there a VERIFIED isolation environment in which approved tests could run? (DB-5.9)
 *
 * In this build the honest answer is NO: the application has no OS-level isolation (no container, restricted token or VM); commands run with the signed-in
 * user's rights (release blocker 1). Tests are code. The hand-off therefore never reports a test result as counted evidence, and never says "verified", unless
 * this probe says an isolation is verified. The only way to change that answer is a real implementation that returns an attestation; nothing in the page, in
 * a proposal, in the environment or in a setting can. A caller-supplied probe exists for the TESTS of the hand-off logic only (main.js never passes one). */
function createIsolation(opts) {
  const probe = (opts && typeof opts.probe === 'function') ? opts.probe : null;
  return {
    status() {
      if (probe) { try { const r = probe(); if (r && r.verified === true && typeof r.kind === 'string') return { verified: true, kind: String(r.kind).slice(0, 40), attestation: r.attestation || null }; } catch (_) { /* fall through: not verified */ } }
      return { verified: false, kind: 'none', reason: 'This build has no OS-level isolation: commands would run with your own user rights, so test results cannot be counted as evidence.' };
    }
  };
}
module.exports = { createIsolation };

'use strict';
const { world } = require('./verified-common');

module.exports = async (t) => {
  const certOf = (opts) => { const w = world(opts); w.evaluate(); return w.DoD.certificate(); };

  const ok = certOf();
  t.match('certificate: verified headline', ok, /- \*\*Status:\*\* \*\*SOVEREIGN VERIFIED\*\*/);
  t.doesNotMatch('certificate: nothing listed when verified', ok, /NOT CHECKED|## Not proven/);

  const mid = certOf({ reports: { 'visual-findings.json': undefined } });
  t.match('certificate: middle headline', mid, /- \*\*Status:\*\* \*\*CHECKS PASSED — NOT FULLY PROVEN\*\*/);
  t.doesNotMatch('certificate: the middle level never says SOVEREIGN VERIFIED', mid, /SOVEREIGN VERIFIED/);
  t.match('certificate: an unchecked row says so', mid, /Visual integrity\s+\| NOT CHECKED/);
  t.match('certificate: the reasons are listed', mid, /## Not proven\n\n- Visual layout was not checked\./);

  t.match('certificate: failed', certOf({ gates: { testsPass: false, buildPasses: true } }), /\*\*NOT VERIFIED\*\*/);

  const old = world();
  old.sov['definition-of-done.json'] = { generatedAt: 1, PASS: true, criteria: {} };
  const oldCert = old.DoD.certificate();
  t.match('certificate: a record without a level is not verified', oldCert, /CHECKS PASSED — NOT FULLY PROVEN/);
  t.doesNotMatch('certificate: ... and never says SOVEREIGN VERIFIED', oldCert, /SOVEREIGN VERIFIED/);

  const desk = certOf({ target: 'desktop', reports: { 'desktop-evidence.json': { status: 'PARTIAL', stages: { sourceGeneration: 'PASS', compileCheck: 'PASS', test: 'PASS' } } } });
  t.match('certificate: partial desktop', desk, /CHECKS PASSED — NOT FULLY PROVEN[\s\S]*## Not proven/);
  t.doesNotMatch('certificate: partial desktop wording', desk, /SOVEREIGN VERIFIED/);
  const ios = certOf({ target: 'ios', reports: { 'mobile-ios-evidence.json': { sourceGeneration: 'PASS', staticValidation: 'PASS', build: 'BLOCKED' } } });
  t.match('certificate: partial ios', ios, /CHECKS PASSED — NOT FULLY PROVEN/);
  t.doesNotMatch('certificate: partial ios wording', ios, /SOVEREIGN VERIFIED/);
  const evm = certOf({ target: 'evm', reports: { 'blockchain-evidence.json': { status: 'PASS', contracts: ['A'], assertions: [{ pass: true }], steps: [] }, 'privacy-findings.json': undefined } });
  t.match('certificate: runtime target row', evm, /Privacy respected\s+\| NOT CHECKED/);
};

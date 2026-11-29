'use strict';
const { world } = require('./verified-common');
const manual = { requirementId: 'R1', claim: 'Feels fast', assertions: 0, failures: 0, confidence: 'UNVERIFIED', evidence: [{ result: 'NA' }] };

module.exports = async (t) => {
  const full = world().evaluate();
  t.deepEqual('levels: everything checked is verified', [full.PASS, full.level, full.unproven, full.notChecked], [true, 'verified', [], []]);
  t.equal('levels: no build script is not needed', world({ scripts: { test: 'x' } }).evaluate().level, 'verified');

  const cases = [
    ['no test script', { scripts: { build: 'x' } }, 'testsSucceed'],
    ['no connection report', { reports: { 'connection-health.json': undefined } }, 'dependenciesConnected'],
    ['no security report', { reports: { 'security-findings.json': undefined } }, 'securityGatesPass'],
    ['no architecture report', { reports: { 'architecture-findings.json': undefined } }, 'architectureSound'],
    ['no privacy report', { reports: { 'privacy-findings.json': undefined } }, 'privacyRespected'],
    ['accessibility could not check', { reports: { 'a11y-findings.json': { note: 'the page could not be read', byImpact: {} } } }, 'accessibilityPass'],
    ['no visual report', { reports: { 'visual-findings.json': undefined } }, 'visualIntegrityPass'],
    ['no dependency report', { reports: { 'dependency-intel.json': undefined } }, 'licensesCompatible'],
    ['performance not present', { reports: { 'perf-findings.json': { present: false } } }, 'performanceHealthy'],
    ['unreadable report', { reports: { 'privacy-findings.json': 'garbage' } }, 'privacyRespected'],
    ['empty report', { reports: { 'architecture-findings.json': {} } }, 'architectureSound'],
    ['manual-only requirement', { claims: [manual] }, 'acceptanceCriteriaPass'],
    ['requirement with no claim', { claims: [] }, 'acceptanceCriteriaPass'],
    ['journeys defined, no evidence', { journeys: [{ id: 'J1' }] }, 'acceptanceCriteriaPass'],
    ['localisation asked, no report', { requirements: [{ id: 'R1', statement: 'Translate into French (localisation)' }] }, 'acceptanceCriteriaPass']
  ];
  for (const [name, opts, key] of cases) {
    const d = world(opts).evaluate();
    t.deepEqual('levels: ' + name, [d.PASS, d.level, (d.notChecked || []).includes(key), (d.unproven || []).length > 0], [true, 'unproven', true, true]);
  }

  const noHtml = world({ reports: { 'a11y-findings.json': { note: 'no HTML in the workspace — accessibility audit not applicable', byImpact: {} } } }).evaluate();
  t.equal('levels: accessibility does not apply without any page', noHtml.level, 'verified');

  const na = { 'a11y-findings.json': { note: 'no HTML in the workspace — accessibility audit not applicable', byImpact: {} } };
  t.equal('levels: pages only in tests or build output are not product pages, as the accessibility audit sees it', world({ reports: na, files: ['/test/fixtures/page.html', '/dist/index.html', '/coverage/report.html'] }).evaluate().level, 'verified');
  t.equal('levels: a product page with a not-applicable report is unproven', world({ reports: na, files: ['/public/index.html'] }).evaluate().level, 'unproven');

  const red = world({ gates: { testsPass: false, buildPasses: true } }).evaluate();
  t.deepEqual('levels: a failing test is failed', [red.PASS, red.level], [false, 'failed']);
  const none = world({ requirements: [], claims: [] }).evaluate();
  t.equal('levels: no requirements is not verified', none.level === 'verified' || none.level === undefined, false);

  const { DoD } = world();
  t.deepEqual('levels: reading old records', [DoD.levelOf(null), DoD.levelOf({ PASS: true }), DoD.levelOf({ PASS: true, level: 'x' }), DoD.levelOf({ PASS: false, level: 'verified' })], ['failed', 'unproven', 'unproven', 'failed']);
  t.deepEqual('levels: headlines', ['verified', 'unproven', 'failed'].map((l) => DoD.headline(l)), ['SOVEREIGN VERIFIED', 'CHECKS PASSED — NOT FULLY PROVEN', 'NOT VERIFIED']);
};

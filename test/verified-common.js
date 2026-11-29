'use strict';
/* A small world for engine.dod.js: every report present and every requirement proven, so each test removes one thing. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPORTS = {
  'connection-health.json': { broken: [] }, 'security-findings.json': { bySeverity: {} },
  'architecture-findings.json': { bySeverity: {} }, 'privacy-findings.json': { bySeverity: {} },
  'a11y-findings.json': { byImpact: {} }, 'visual-findings.json': { byImpact: {} },
  'dependency-intel.json': { byImpact: {}, licensesCompatible: true }, 'perf-findings.json': { present: true, healthy: true },
  'runtime-trace.json': { trace: [{ control: { name: 'Save' }, status: 'REAL' }] }, 'simulation-report.json': { signals: [] }
};

function world(opts) {
  const o = opts || {};
  const files = { '/package.json': JSON.stringify({ scripts: o.scripts || { test: 'node t', build: 'node b' } }), '/public/app.js': '1' };
  for (const p of o.files || []) files[p] = '<p>x</p>';
  const sov = Object.assign({ 'execution-evidence.json': { gates: o.gates || { testsPass: true, buildPasses: true } } }, REPORTS, o.reports || {});
  for (const k of Object.keys(sov)) if (sov[k] === undefined) delete sov[k];
  const requirements = o.requirements || [{ id: 'R1', statement: 'Save works' }];
  const claims = o.claims || [{ requirementId: 'R1', claim: 'Save works', assertions: 1, failures: 0, confidence: 'VERIFIED', evidence: [{ result: 'PASS' }] }];
  const contract = { product: { name: 'demo' }, requirements, journeys: o.journeys || [], target: o.target };
  const win = {};
  win.window = win; win.console = { info() {}, log() {}, warn() {}, error() {} };
  win.Engine = {
    FS: { _data: Object.fromEntries(Object.keys(files).map((k) => [k, {}])), read: (p) => (p in files ? files[p] : null), isFile: (p) => p in files, exists: (p) => p in files },
    Sovereign: { read: (p) => (p in sov ? sov[p] : null), write: (p, d) => { sov[p] = d; } },
    Contract: { load: () => contract }, Ledger: { load: () => ({ claims, totals: { assertions: claims.length } }) }
  };
  vm.createContext(win);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'dist', 'engine.dod.js'), 'utf8'), win);
  // values made inside the vm are copied so that deepEqual compares plain data
  const plain = (v) => JSON.parse(JSON.stringify(v));
  return { win, sov, DoD: win.Engine.DoD, evaluate: () => plain(win.Engine.DoD.evaluate()) };
}

module.exports = { world };

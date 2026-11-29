'use strict';
/* Every place that shows or uses the verdict follows the saved level, whatever an older run state or certificate text says. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load(engine, sov, stubDod) {
  const files = {};
  const win = { console: { info() {}, log() {}, warn() {}, error() {} }, setTimeout, clearTimeout };
  win.window = win;
  win.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  win.Engine = {
    FS: { _data: files, isFile: (p) => p in files, exists: (p) => p in files, read: (p) => (p in files ? files[p] : null), write: (p, c) => { files[p] = String(c); }, remove() {} },
    Sovereign: { read: (p) => (p in sov ? sov[p] : null), write: (p, d) => { sov[p] = d; }, list: () => Object.keys(sov) }
  };
  vm.createContext(win);
  const run = (f) => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'dist', f), 'utf8'), win, { filename: f });
  run('engine.dod.js');
  if (stubDod) Object.assign(win.Engine.DoD, stubDod(sov));
  run(engine);
  return win.Engine;
}

const record = (level) => ({ generatedAt: 5, PASS: level !== 'failed', level, unproven: level === 'unproven' ? ['Visual layout was not checked.'] : [], criteria: { testsSucceed: level !== 'failed' } });
const stale = (level) => ({
  'definition-of-done.json': record(level),
  'release-certificate.md': '- **Status:** **SOVEREIGN VERIFIED**',
  'ultramode-run.json': { runId: 'r1', state: 'VERIFIED', result: 'VERIFIED' }
});

module.exports = async (t) => {
  const delivery = (level) => load('engine.delivery.js', stale(level)).Delivery.manifest().verdict;
  t.deepEqual('readers: delivery follows the record', ['verified', 'unproven', 'failed'].map(delivery), ['VERIFIED', 'UNPROVEN', 'NOT VERIFIED']);
  t.equal('readers: certificate text alone is not a verdict', load('engine.delivery.js', { 'release-certificate.md': '**SOVEREIGN VERIFIED**', 'ultramode-run.json': { result: 'VERIFIED' } }).Delivery.manifest().verdict, 'UNKNOWN');
  const lowered = stale('verified'); lowered['ultramode-run.json'] = { result: 'BLOCKED' };
  t.equal('readers: a run state can lower the verdict', load('engine.delivery.js', lowered).Delivery.manifest().verdict, 'BLOCKED');
  const noLevel = stale('verified'); delete noLevel['definition-of-done.json'].level;
  t.equal('readers: a record without a level is not verified', load('engine.delivery.js', noLevel).Delivery.manifest().verdict, 'UNPROVEN');

  const mid = load('engine.release.js', stale('unproven')).Release.notes();
  t.match('readers: release notes middle status', mid.releaseNotes, /\*\*Status:\*\* 🟨 CHECKS PASSED — NOT FULLY PROVEN/);
  t.doesNotMatch('readers: release notes never say SOVEREIGN VERIFIED when unproven', mid.releaseNotes + mid.changelog, /SOVEREIGN VERIFIED|criteria PASS/);
  t.match('readers: changelog says what is not proven', mid.changelog, /not fully proven.*Visual layout was not checked/);
  const full = load('engine.release.js', stale('verified')).Release.notes();
  t.match('readers: release notes verified', full.releaseNotes, /✅ SOVEREIGN VERIFIED/);

  const decision = (level) => load('engine.decisions.js', stale(level)).Decisions.harvest().find((a) => a.category === 'Release');
  const d = decision('unproven');
  t.match('readers: decision log says not fully proven', JSON.stringify(d), /not fully proven/i);
  t.doesNotMatch('readers: decision log does not claim it shipped verified', JSON.stringify(d), /SOVEREIGN VERIFIED/);
  t.match('readers: decision log verified', JSON.stringify(decision('verified')), /Shipped as SOVEREIGN VERIFIED/);
  t.equal('readers: decision log failed is only proposed', decision('failed').status, 'proposed');

  for (const [level, note, flag] of [['unproven', 'CHECKS PASSED — NOT FULLY PROVEN', false], ['verified', 'SOVEREIGN VERIFIED', true]]) {
    const sov = stale(level);
    // the agent's release step evaluates; the evaluation is replaced by the saved record so only the wording is under test
    const E = load('engine.agents.js', sov, (s) => ({ evaluate: () => s['definition-of-done.json'], certificate: () => s['release-certificate.md'] }));
    const step = await E.Agents.run('release');
    t.equal('readers: agent note ' + level, step.note, note);
    const rec = await E.Agents.pipeline();
    t.equal('readers: agent pipeline record ' + level, rec.sovereignVerified, flag);
  }

  const delivered = (level) => {
    const sov = stale(level);
    delete sov['ultramode-run.json'];
    return load('engine.audit.js', sov).Audit.run().dimensions.find((x) => /deliver/i.test(x.name));
  };
  t.deepEqual('readers: audit delivery measure', ['unproven', 'verified', 'failed'].map((l) => { const x = delivered(l); return [x.measured, x.pct]; }), [[true, 60], [true, 60], [false, 0]]);
};

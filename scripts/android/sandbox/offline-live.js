#!/usr/bin/env node
'use strict';
/* A14 live runs (each opens a Windows Sandbox window; the user has to have said yes to each one):
 *   node scripts/android/sandbox/offline-live.js prepare                      builds the APP-OWNED template in a Sandbox WITH network and keeps the validated dependency cache
 *   node scripts/android/sandbox/offline-live.js offline <project folder>     builds a project in a Sandbox with NO network, dependencies only from that cache
 * It uses the same lab folder, ledger and cache as the app (so the app's card shows the cache). Evidence goes to docs/plans/evidence without any path.
 * Nothing is installed and no Windows setting is changed. */
const fs = require('fs'), path = require('path');
const app = path.join(__dirname, '..', '..', '..');
const sbx = require(path.join(app, 'electron', 'lib', 'android-build', 'sandbox'));
const doctor = require(path.join(app, 'electron', 'lib', 'android-doctor'));
const mode = process.argv[2]; const proj = process.argv[3]; const repro = process.argv.includes('--repro'); const ei = process.argv.indexOf('--evidence'); const evName = ei > 0 ? process.argv[ei + 1] : null;   // --repro: A15 reproducibility experiment (PUBLIC debug test key); --evidence <file name>: where the result goes (never overwrite A14 evidence)
const evid = (n) => path.join(app, 'docs', 'plans', 'evidence', n);
if (mode !== 'prepare' && !(mode === 'offline' && proj && fs.existsSync(proj))) { console.log('usage: offline-live.js prepare | offline <project folder>'); process.exit(2); }
const printControls = (c) => { console.log('negative controls inside the Sandbox:'); for (const k of (c && c.checks) || []) console.log('  ' + (k.pass ? 'PASS ' : 'FAIL ') + k.name + (k.pass ? '' : '  ' + JSON.stringify(k.detail))); };
const ledgerOf = (b, runId) => { const f = b.ledgerFile; const lines = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.runId === runId) : []; for (const e of lines) { if (e.sandbox) e.sandbox.mapped = e.sandbox.mapped.map((m) => ({ sandbox: m.sandbox, mode: m.mode })); } return lines; };
(async () => {
  const b = sbx.createSandboxBuilder({ lab: doctor.sandboxLab(), toolchainRoot: doctor.fixedRoot() }); const t0 = Date.now();
  const onPhase = (p) => console.log('  phase:', p);
  console.log(mode === 'prepare' ? 'preparing the offline cache inside Windows Sandbox (network ON for this step; a VM window opens; several minutes)...' : 'building inside Windows Sandbox with NO network (a VM window opens; dependencies only from the offline cache)...');
  const r = mode === 'prepare' ? await b.prepareCache({ onPhase }) : await b.run({ projectDir: proj, offline: true, repro, onPhase });
  const seconds = Math.round((Date.now() - t0) / 1000);
  console.log('\nstatus:', r.status, r.reason || '', r.failedStage || '', '\n ', r.note || '');
  for (const s of r.stages) console.log(' ', String(s.id).padEnd(22), String(s.status).padEnd(8), s.ms != null ? Math.round(s.ms / 1000) + 's' : '', s.code || '', s.dependencies != null ? 'deps=' + s.dependencies : '', s.tests != null ? 'tests=' + s.tests : '');
  for (const s of r.stages) if (s.tail) console.log('  --- tail of ' + s.id + ':\n' + s.tail);
  const c = (r.report && r.report.controls) || { checks: [] }; printControls(c);
  const ho = (r.report && r.report.hostObserved) || {}; if (r.report && r.report.signing) console.log('signing:', JSON.stringify(r.report.signing));
  console.log('host-observed:', JSON.stringify(ho));
  const lv = sbx.ledgerVerify(b.ledgerFile); console.log('ledger:', lv.ok ? 'valid, ' + lv.entries + ' entries' : 'INVALID ' + JSON.stringify(lv));
  const out = { when: new Date().toISOString(), what: mode === 'prepare' ? 'offline dependency cache prepared inside Windows Sandbox from the app-owned template (network ON)' : 'a project built inside Windows Sandbox with NO network, dependencies from the offline cache', label: r.label, runId: r.runId, networking: r.networking, status: r.status, reason: r.reason, failedStage: r.failedStage, seconds,
    stages: r.stages.map((s) => ({ id: s.id, status: s.status, ms: s.ms, code: s.code, dependencies: s.dependencies, tests: s.tests })), controls: c, hostObserved: ho, unexpectedOutputs: (r.report && r.report.unexpectedOutputs) || [],
    cache: mode === 'prepare' ? (r.report && r.report.cache) : b.cacheSummary(), resolution: r.report && r.report.resolution && { count: r.report.resolution.count }, unitTests: r.report && r.report.unitTests, apk: r.report && r.report.apk && { bytes: r.report.apk.bytes, sha256: r.report.apk.sha256 }, signing: r.report && r.report.signing, repro, ledgerValid: lv.ok, ledgerEntries: ledgerOf(b, r.runId) };
  if (repro && !evName) { console.log('--repro needs --evidence <file name> so no earlier evidence is overwritten'); process.exit(2); }
  const file = evid(evName || (mode === 'prepare' ? 'a14-cache-prepare.json' : 'a14-offline-build.json')); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(out, null, 1));
  console.log(r.status === 'passed' ? '\nPASS (not "verified")' : '\nNOT PASSED'); console.log('evidence:', file);
  process.exit(r.status === 'passed' && lv.ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });

#!/usr/bin/env node
'use strict';
/* A11 live run: build a project INSIDE Windows Sandbox (a VM window opens; the user has to have said yes), read the results back, check the ledger.
 *   node scripts/android/sandbox/sandbox-build-live.js <generated project folder> [out.json]
 * Needs: the real toolchain folder provisioned, Windows Sandbox enabled. Nothing is installed; no Windows setting is changed. */
const fs = require('fs'), path = require('path');
const app = path.join(__dirname, '..', '..', '..');
const sbx = require(path.join(app, 'electron', 'lib', 'android-build', 'sandbox'));
const src = process.argv[2]; const outFile = process.argv[3] || path.join(app, 'docs', 'plans', 'evidence', 'a11-sandbox-build.json');
if (!src || !fs.existsSync(src)) { console.log('usage: node scripts/android/sandbox/sandbox-build-live.js <generated project folder> [out.json]'); process.exit(2); }
(async () => {
  const b = sbx.createSandboxBuilder({}); const t0 = Date.now();
  console.log('building inside Windows Sandbox (a VM window opens; a cold start plus a build with downloads takes several minutes)...');
  const r = await b.run({ projectDir: src, onPhase: (p) => console.log('  phase:', p) });
  const seconds = Math.round((Date.now() - t0) / 1000);
  console.log('\nstatus:', r.status, r.reason || '', r.failedStage || '', '\n ', r.note || '');
  for (const s of r.stages) console.log(' ', s.id.padEnd(22), s.status.padEnd(8), s.ms != null ? Math.round(s.ms / 1000) + 's' : '', s.code || '', s.dependencies != null ? 'deps=' + s.dependencies : '', s.tests != null ? 'tests=' + s.tests : '');
  const c = r.report.controls || { checks: [] }; console.log('negative controls inside the Sandbox:'); for (const k of c.checks) console.log('  ' + (k.pass ? 'PASS ' : 'FAIL ') + k.name);
  console.log('network on inside:', c.networkOn, '| unexpected outputs:', (r.report.unexpectedOutputs || []).length);
  const lv = sbx.ledgerVerify(b.ledgerFile); console.log('ledger:', lv.ok ? 'valid, ' + lv.entries + ' entries' : 'INVALID ' + JSON.stringify(lv));
  const lines = fs.existsSync(b.ledgerFile) ? fs.readFileSync(b.ledgerFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.runId === r.runId) : [];
  for (const e of lines) { if (e.sandbox) e.sandbox.mapped = e.sandbox.mapped.map((m) => ({ sandbox: m.sandbox, mode: m.mode })); }   // host paths stay in the local ledger, not in the evidence
  const out = { when: new Date().toISOString(), what: 'a project built inside Windows Sandbox', label: r.label, runId: r.runId, status: r.status, reason: r.reason, failedStage: r.failedStage, seconds, stages: r.stages.map((s) => ({ id: s.id, status: s.status, ms: s.ms, code: s.code, dependencies: s.dependencies, tests: s.tests })),
    resolution: r.report.resolution && { count: r.report.resolution.count }, unitTests: r.report.unitTests, apk: r.report.apk && { bytes: r.report.apk.bytes, sha256: r.report.apk.sha256 }, controls: c, unexpectedOutputs: r.report.unexpectedOutputs, ledgerValid: lv.ok, ledgerEntries: lines };
  fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
  console.log(r.status === 'passed' ? '\nPASS: built and unit-tested inside Windows Sandbox (not "verified"; the emulator step is separate)' : '\nNOT PASSED'); console.log('evidence:', outFile);
  process.exit(r.status === 'passed' && lv.ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });

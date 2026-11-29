#!/usr/bin/env node
'use strict';
/* A3 live acceptance (Windows, needs the toolchain from A0/A2 under %LOCALAPPDATA%\CodeSovereign\toolchains\android). Runs the REAL five-stage builder on a
 * scratch COPY of a generated project (never the original), with the real doctor, real java/Gradle started directly and Gradle's caches in the owned
 * folder. Nothing is installed and no licence is touched. Labelled "built / unit-tested, NOT isolated".
 *   node scripts/android/stages-live.js <project folder> [--offline] [<out.json>] */
const fs = require('fs'), os = require('os'), path = require('path');
const app = path.join(__dirname, '..', '..');
const { createBuilder } = require(path.join(app, 'electron', 'lib', 'android-build'));
const doctor = require(path.join(app, 'electron', 'lib', 'android-doctor'));
const args = process.argv.slice(2); const offline = args.includes('--offline'); const pos = args.filter((a) => a[0] !== '-');
const src = pos[0]; const outFile = pos[1] || null;
if (!src || !fs.existsSync(src)) { console.log('usage: node scripts/android/stages-live.js <generated project folder> [--offline] [out.json]'); process.exit(2); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a3-live-')); const proj = path.join(tmp, 'project');
const skip = new Set(['build', '.gradle', '.sovereign', '.idea', '.git']);
(function copy(a, b) { fs.mkdirSync(b, { recursive: true }); for (const e of fs.readdirSync(a, { withFileTypes: true })) { if (skip.has(e.name) || e.isSymbolicLink()) continue; const x = path.join(a, e.name), y = path.join(b, e.name); if (e.isDirectory()) copy(x, y); else if (e.name !== 'local.properties') fs.copyFileSync(x, y); } })(src, proj);
(async () => {
  const t0 = Date.now(); const d = doctor.diagnose({ env: process.env, projectDir: proj });
  console.log('doctor ready:', d.ready, d.blockers.join() || '');
  const r = await createBuilder().run({ projectDir: proj, offline, onStage: (s) => process.stdout.write('\r' + s.stages.map((x) => x.id + ':' + x.status).join('  ') + '   ') });
  console.log('\nstatus:', r.status, r.failedStage || '', r.reason || '', '\n', r.note || '');
  for (const s of r.stages) console.log(' ', s.id.padEnd(22), s.status.padEnd(8), s.ms != null ? Math.round(s.ms / 1000) + 's' : '', s.code || '', s.tests != null ? 'tests=' + s.tests : '', s.dependencies != null ? 'deps=' + s.dependencies : '');
  const out = { when: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), offline, label: r.label, status: r.status, failedStage: r.failedStage, reason: r.reason, stages: r.stages.map((s) => ({ id: s.id, status: s.status, ms: s.ms, code: s.code, tests: s.tests, dependencies: s.dependencies })),
    resolution: r.report.resolution && { count: r.report.resolution.count, sample: r.report.resolution.artifacts.slice(0, 8) }, sources: r.report.dependencySources && { repositories: r.report.dependencySources.repositories, violations: r.report.dependencySources.violations }, unitTests: r.report.unitTests, apk: r.report.apk,
    localPropertiesWritten: fs.existsSync(path.join(proj, 'local.properties')) };
  if (outFile) fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
  console.log(r.status === 'passed' ? 'PASS (5 stages, NOT isolated)' : 'NOT PASSED');
  process.exitCode = r.status === 'passed' && !out.localPropertiesWritten ? 0 : 1;
})().finally(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* */ } });

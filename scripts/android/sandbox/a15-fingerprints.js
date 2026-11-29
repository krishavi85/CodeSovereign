#!/usr/bin/env node
'use strict';
/* A15: pre- and post-launch fingerprints for the reproducibility experiment. Read-only; nothing is changed.
 *   node a15-fingerprints.js pre  <baseline.json> <out.json>   compares with Build 1's recorded values and exits 1 on ANY difference
 *   node a15-fingerprints.js post <pre.json>      <out.json>   recomputes the content fingerprints after the run and exits 1 on any difference
 * Whole-folder fingerprint: the app's own fingerprint() (path, type, size, mtime of every entry), expected to equal Build 1's ledger value in the SAME process context.
 * Content fingerprints: SHA-256 over sorted lines "relative path|D" and "relative path|F|size|SHA-256 of the file's bytes", for exactly these folders and no exclusions inside them:
 *   jdk-17, gradle-8.13, sdk/platform-tools, sdk/platforms/android-36, sdk/build-tools/35.0.0, sdk/cmdline-tools. Links are recorded as "L" and never followed. */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const app = path.join(__dirname, '..', '..', '..');
const sbx = require(path.join(app, 'electron', 'lib', 'android-build', 'sandbox'));
const doctor = require(path.join(app, 'electron', 'lib', 'android-doctor'));
const signing = require(path.join(app, 'electron', 'lib', 'android-build', 'signing'));
const cache = require(path.join(app, 'electron', 'lib', 'android-build', 'sandbox-cache'));
const [mode, a2, a3] = process.argv.slice(2);
if (!['pre', 'post'].includes(mode) || !a2 || !a3) { console.log('usage: a15-fingerprints.js pre <baseline.json> <out.json> | post <pre.json> <out.json>'); process.exit(2); }
const PROJECT = 'C:\\RecoveredProjects\\a5-project';
const ROOT = doctor.fixedRoot();
const PARTS = ['jdk-17', 'gradle-8.13', 'sdk/platform-tools', 'sdk/platforms/android-36', 'sdk/build-tools/35.0.0', 'sdk/cmdline-tools'];

function contentFingerprint(dir) {
  const lines = []; let files = 0, bytes = 0;
  (function walk(d) {
    let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { lines.push(path.relative(dir, d) + '|UNREADABLE'); return; }
    es.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of es) {
      const p = path.join(d, e.name); const rel = path.relative(dir, p).split(path.sep).join('/'); let st; try { st = fs.lstatSync(p); } catch (_) { lines.push(rel + '|UNREADABLE'); continue; }
      if (st.isSymbolicLink()) lines.push(rel + '|L'); else if (st.isDirectory()) { lines.push(rel + '|D'); walk(p); } else { lines.push(rel + '|F|' + st.size + '|' + crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')); files++; bytes += st.size; }
    }
  })(dir);
  return { sha256: crypto.createHash('sha256').update(lines.join('\n')).digest('hex'), entries: lines.length, files, bytes, unreadable: lines.filter((l) => /\|UNREADABLE$/.test(l)).length };
}
function projectFingerprint() {
  const files = [];
  (function w(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (['build', '.gradle', '.git', '.sovereign', 'node_modules'].includes(e.name)) continue; const p = path.join(d, e.name); if (e.isDirectory()) w(p); else files.push(path.relative(PROJECT, p).split(path.sep).join('/') + ':' + crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')); } })(PROJECT);
  files.sort(); return { name: 'a5-project', files: files.length, listSha256: crypto.createHash('sha256').update(files.join('\n')).digest('hex') };
}
function snapshot() {
  const fx = signing.loadFixture(); const lab = doctor.sandboxLab();
  const o = { when: new Date().toISOString(), context: { node: process.version, pid: process.pid, shell: process.env.PSModulePath ? 'PowerShell-family environment' : 'other', cwd: process.cwd() }, toolchainRoot: ROOT, wholeFolder: sbx.fingerprint(ROOT), project: projectFingerprint(), cache: cache.summary(lab),
    signingFixture: fx.ok ? { id: fx.id, keystoreSha256: fx.keystoreSha256, certSha256: fx.certSha256 } : { error: fx.reason },
    buildConfig: { networking: 'Disable', offline: true, repro: true, variant: 'debug', commands: ['dependencies --configuration debugRuntimeClasspath', 'assembleDebug', 'testDebugUnitTest'], gradleFlags: ['-q', '--console=plain', '--no-daemon', '--offline'], toolchain: doctor.diagnose({ root: ROOT, env: {}, projectDir: PROJECT }).matrix },
    contentFingerprints: { algorithm: 'SHA-256 over sorted lines: "rel|D" and "rel|F|size|sha256(bytes)"; links "rel|L" not followed; no exclusions inside the listed folders', parts: {} } };
  for (const p of PARTS) o.contentFingerprints.parts[p] = contentFingerprint(path.join(ROOT, p));
  return o;
}
const j = (x) => JSON.stringify(x);
const now = snapshot(); const failures = [];
if (mode === 'pre') {
  const b = JSON.parse(fs.readFileSync(a2, 'utf8')); const E = 'd6ae5a24f7747f208ba834957472ae2ac13081bb5b33e1f66e7ff86137d9f822:32410';
  if (now.wholeFolder !== E) failures.push('whole-toolchain fingerprint ' + now.wholeFolder + ' is not the Build 1 value ' + E);
  for (const k of ['project', 'cache', 'signingFixture', 'buildConfig']) if (j(now[k]) !== j(b[k])) failures.push(k + ' differs from the Build 1 record');
  for (const [p, v] of Object.entries(now.contentFingerprints.parts)) if (v.unreadable) failures.push(p + ': ' + v.unreadable + ' unreadable entries');
} else {
  const pre = JSON.parse(fs.readFileSync(a2, 'utf8'));
  if (now.wholeFolder !== pre.wholeFolder) failures.push('whole-toolchain fingerprint changed during the run (' + pre.wholeFolder + ' -> ' + now.wholeFolder + ')');
  for (const p of PARTS) if (j(now.contentFingerprints.parts[p]) !== j(pre.contentFingerprints.parts[p])) failures.push(p + ' content fingerprint changed during the run');
  for (const k of ['project', 'cache', 'signingFixture']) if (j(now[k]) !== j(pre[k])) failures.push(k + ' changed during the run');
}
now.mode = mode; now.failures = failures; fs.writeFileSync(a3, JSON.stringify(now, null, 1));
console.log(mode.toUpperCase() + ' whole-folder:', now.wholeFolder);
for (const [p, v] of Object.entries(now.contentFingerprints.parts)) console.log('  ' + p.padEnd(26), v.sha256.slice(0, 16), 'entries=' + v.entries, 'files=' + v.files, 'bytes=' + v.bytes);
console.log('  project', now.project.listSha256.slice(0, 16), 'cache', now.cache.treeSha256.slice(0, 16), 'fixture cert', (now.signingFixture.certSha256 || '').slice(0, 16));
console.log(failures.length ? 'CHECK FAILED:\n  ' + failures.join('\n  ') : mode.toUpperCase() + ' checks passed');
process.exit(failures.length ? 1 : 0);

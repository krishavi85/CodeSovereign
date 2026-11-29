#!/usr/bin/env node
'use strict';
/* A11: run the APK that was BUILT INSIDE the Sandbox on the host's emulator (the emulator stays outside the Sandbox). Only the hash recorded in the execution ledger is accepted:
 * the APK's SHA-256 must equal the "apkSha256" of the latest finished ledger entry with outcome ok, else nothing starts.
 *   node scripts/android/sandbox/sandbox-emulator-live.js <generated project folder (for the applicationId)> [out.json] */
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const app = path.join(__dirname, '..', '..', '..');
const { createEmulatorRunner } = require(path.join(app, 'electron', 'lib', 'android-build', 'emulator'));
const lab = process.env.A10_LAB || 'C:\\RecoveredProjects\\sandbox-lab';
const src = process.argv[2]; const outFile = process.argv[3] || path.join(app, 'docs', 'plans', 'evidence', 'a11-sandbox-apk-emulator.json');
(async () => {
  const lines = fs.readFileSync(path.join(lab, 'execution-ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const fin = lines.filter((e) => e.event === 'finished' && e.outcome === 'ok').pop();
  if (!fin) { console.log('no successful Sandbox build in the ledger'); process.exit(2); }
  const apk = path.join(lab, 'jobs', fin.runId, 'result', 'app-debug.apk');
  const sha = crypto.createHash('sha256').update(fs.readFileSync(apk)).digest('hex');
  console.log('ledger run', fin.runId, '| ledger APK sha256', fin.apkSha256.slice(0, 16) + '... | file sha256', sha.slice(0, 16) + '...', '| match:', sha === fin.apkSha256);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a11-')); const proj = path.join(tmp, 'project');
  (function copy(a, b) { fs.mkdirSync(b, { recursive: true }); for (const e of fs.readdirSync(a, { withFileTypes: true })) { if (['build', '.gradle', '.sovereign', '.idea', '.git'].includes(e.name) || e.isSymbolicLink() || e.name === 'local.properties') continue; const x = path.join(a, e.name), y = path.join(b, e.name); if (e.isDirectory()) copy(x, y); else fs.copyFileSync(x, y); } })(src, proj);
  let r;
  try { r = await createEmulatorRunner({}).run({ projectDir: proj, apkPath: apk, apkSha256: fin.apkSha256, onStep: (s) => process.stdout.write('\r' + s.steps.map((x) => x.id + ':' + x.status).join(' ') + '   ') }); }
  finally { try { const shots = path.join(proj, '.sovereign', 'mobile'); for (const n of fs.readdirSync(shots)) { if (/\.png$/.test(n)) fs.copyFileSync(path.join(shots, n), path.join(path.dirname(outFile), 'a11-' + n)); } } catch (_) { /* none */ } try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* temp cleaner */ } }
  console.log('\nemulator run:', r.status, r.reason || '', '\n ', r.note || '');
  const out = { when: new Date().toISOString(), what: 'the APK built inside Windows Sandbox, installed and run on the host emulator', label: r.label, runId: fin.runId, apkSha256: fin.apkSha256, matchesLedger: sha === fin.apkSha256, status: r.status, reason: r.reason, steps: r.steps.map((s) => ({ id: s.id, status: s.status, ms: s.ms, code: s.code })), ui: r.evidence.ui, processAlive: r.evidence.processAlive, crashed: r.evidence.crashed };
  fs.writeFileSync(outFile, JSON.stringify(out, null, 1)); console.log('evidence:', outFile); process.exit(r.status === 'passed' && out.matchesLedger ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });

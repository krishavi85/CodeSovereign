#!/usr/bin/env node
'use strict';
/* A5: the first REAL emulator run, with a person at the keyboard. Run it yourself in a terminal; it asks YOU in that terminal. A script cannot approve for you.
 *   node scripts/android/a5-emulator.js <generated project folder> [--install-only] [--run-only] [--offline] [--boot-minutes N] [out.json]
 * Phase 1 (install): shows the exact approval text of the A4 provisioner for the emulator + system image (about 1.5 GB). You type APPROVE to allow the download.
 *   If the SDK licence is not yet accepted it prints the licence text and asks separately; only the exact words I ACCEPT accept it. Anything else, or 30 minutes of
 *   silence, is a denial and changes nothing.
 * Phase 2 (run): builds a scratch COPY of the project with the five-stage builder, then runs the eight-step emulator runner and records real timings.
 * Nothing is installed outside %LOCALAPPDATA%\CodeSovereign\toolchains\android, no Windows setting is changed. Result label: built and launched in an emulator, NOT isolated. */
const fs = require('fs'), os = require('os'), path = require('path'), readline = require('readline');
const app = path.join(__dirname, '..', '..');
const doctor = require(path.join(app, 'electron', 'lib', 'android-doctor'));
const { createProvisioner } = require(path.join(app, 'electron', 'lib', 'android-provision'));
const { createBuilder } = require(path.join(app, 'electron', 'lib', 'android-build'));
const { createEmulatorRunner } = require(path.join(app, 'electron', 'lib', 'android-build', 'emulator'));

const args = process.argv.slice(2); const flag = (f) => args.includes(f);
const pos = args.filter((a, i) => a[0] !== '-' && args[i - 1] !== '--boot-minutes');
const src = pos[0]; const outFile = pos[1] || path.join(app, 'docs', 'plans', 'evidence', 'a5-emulator-run.json');
const bootMin = flag('--boot-minutes') ? Number(args[args.indexOf('--boot-minutes') + 1]) || 8 : 8;
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q, ms) => new Promise((res) => {
  const t = setTimeout(() => { console.log('\n(no answer in ' + Math.round(ms / 1000) + ' s: treated as NO)'); res(''); }, ms);
  rl.question(q, (a) => { clearTimeout(t); res(a.trim()); });
});
const out = { when: new Date().toISOString(), label: 'built and launched in an emulator, NOT isolated', phases: {} };
const root = doctor.fixedRoot();
const walkSize = (d) => {
  let n = 0;
  try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); try { n += e.isDirectory() ? walkSize(p) : fs.statSync(p).size; } catch (_) { /* gone */ } } } catch (_) { /* gone */ }
  return n;
};
const showLicence = (lp) => console.log(['', '----- licence text (SHA-256 ' + lp.sha256 + ') -----', lp.text, '----- end -----'].join(String.fromCharCode(10)));
const save = () => { fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, JSON.stringify(out, null, 1)); };

async function confirm(q) {
  const licence = /^Accept/i.test(q.title); const word = licence ? 'I ACCEPT' : 'APPROVE';
  console.log('\n==================== ' + q.title + ' ====================\n' + q.message + '\n\n' + q.detail + '\n');
  const a = await ask('Type exactly ' + word + ' to say yes (anything else is no): ', 1800000);
  const granted = a === word; console.log(granted ? '-> approved by you' : '-> NOT approved; nothing will be changed');
  return { granted, evidence: { outcome: granted ? 'approved' : 'denied', dialogId: 'terminal-a5' } };
}

(async () => {
  if (!flag('--run-only')) {
    const audit = []; const prov = createProvisioner({ root, confirm, audit: (a, d) => audit.push(a + ' ' + JSON.stringify(d)) });
    let pl = prov.plan(); console.log('state:', pl.items.map((i) => i.id + '=' + i.state).join(' '), '| build packages:', pl.packages.state, '| licence accepted:', pl.licence.accepted, '| emulator set:', pl.emulator && pl.emulator.state);
    out.phases.provision = { steps: [] }; const stepLog = (n, r) => { out.phases.provision.steps.push({ step: n, status: r.status, code: r.code || null, seconds: Math.round((Date.now() - tStep) / 1000) }); console.log('  ' + n + ':', r.status, r.code || '', r.note || ''); save(); };
    let tStep = Date.now(); const stop = (n, r) => { console.log('stopped at ' + n + ': ' + r.status + ' ' + (r.code || '')); out.phases.install = { status: 'stopped', at: n }; save(); process.exit(1); };
    for (const it of pl.items) { if (it.state === 'present') continue; tStep = Date.now(); const r = await prov.install(it.id); stepLog('install ' + it.id, r); if (r.status !== 'installed') stop(it.id, r); }
    pl = prov.plan();
    if (pl.packages.state !== 'present') {
      tStep = Date.now(); const lp = await prov.licencePrepare('build'); console.log('licence:', lp.status);
      if (lp.status === 'prepared') showLicence(lp);
      else if (lp.status !== 'accepted') stop('licence', lp);
      const r = await prov.packagesInstall('build'); stepLog('SDK packages', r); if (r.status !== 'installed' && r.status !== 'present') stop('packages', r);
    }
    pl = prov.plan();
    if (pl.emulator.state !== 'present') {
      const lp = await prov.licencePrepare('emulator'); console.log('emulator licence:', lp.status);
      if (lp.status === 'prepared') showLicence(lp);
      else if (lp.status !== 'accepted') stop('licence', lp);
      const t0 = Date.now(); tStep = t0;
      const hb = setInterval(() => console.log('  ... ' + Math.round((Date.now() - t0) / 60000) + ' min, SDK folder ' + Math.round(walkSize(path.join(root, 'sdk')) / 1048576) + ' MB'), 60000);
      const r = await prov.packagesInstall('emulator'); clearInterval(hb); stepLog('emulator set', r);
      out.phases.install = { status: r.status, code: r.code || null, seconds: Math.round((Date.now() - t0) / 1000), set: r.set || null, audit: audit.map((x) => x.split(' ')[0]) };
      if (r.status !== 'installed' && r.status !== 'present') { save(); process.exit(1); }
    } else out.phases.install = { status: 'already_present' };
  }
  if (!flag('--install-only')) {
    if (!src || !fs.existsSync(src)) { console.log('give the generated project folder to build and run'); process.exit(2); }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a5-')); const proj = path.join(tmp, 'project'); const skip = new Set(['build', '.gradle', '.sovereign', '.idea', '.git']);
    (function copy(a, b) {
      fs.mkdirSync(b, { recursive: true });
      for (const e of fs.readdirSync(a, { withFileTypes: true })) {
        if (skip.has(e.name) || e.isSymbolicLink() || e.name === 'local.properties') continue;
        const x = path.join(a, e.name), y = path.join(b, e.name); if (e.isDirectory()) copy(x, y); else fs.copyFileSync(x, y);
      }
    })(src, proj);
    try {
      console.log('\nbuilding (five stages)...');
      const b = await createBuilder().run({ projectDir: proj, offline: flag('--offline'), onStage: (s) => process.stdout.write('\r' + s.stages.map((x) => x.id + ':' + x.status).join(' ') + '   ') });
      console.log('\nbuild:', b.status, b.reason || ''); out.phases.build = { status: b.status, reason: b.reason, stages: b.stages.map((s) => ({ id: s.id, status: s.status, ms: s.ms })) };
      if (b.status !== 'passed') { save(); process.exit(1); }
      console.log('running in the emulator (first boot can take several minutes)...');
      const t1 = Date.now();
      const r = await createEmulatorRunner({ bootTimeoutMs: bootMin * 60000 }).run({ projectDir: proj, apkPath: b.apkPath, apkSha256: b.report.apk.sha256, onStep: (s) => process.stdout.write('\r' + s.steps.map((x) => x.id + ':' + x.status).join(' ') + '   ') });
      console.log('\nemulator run:', r.status, r.reason || '', r.note || '');
      out.phases.emulator = { status: r.status, failedStep: r.failedStep, reason: r.reason, seconds: Math.round((Date.now() - t1) / 1000), steps: r.steps.map((s) => ({ id: s.id, status: s.status, ms: s.ms, code: s.code, tail: s.tail })), accel: r.evidence.accel, applicationId: r.evidence.applicationId, processAlive: r.evidence.processAlive, crashed: r.evidence.crashed, logcatTail: r.evidence.logcatTail, ui: r.evidence.ui };
      try { const shots = path.join(proj, '.sovereign', 'mobile'); for (const n of fs.readdirSync(shots)) { if (/\.png$/.test(n)) fs.copyFileSync(path.join(shots, n), path.join(path.dirname(outFile), 'a5-' + n)); } } catch (_) { /* no screenshots */ }
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* temp cleaner */ } }
  }
  save(); console.log('\nevidence written to', outFile);
})().then(() => { rl.close(); process.exit(0); }, (e) => { console.error(e); rl.close(); process.exit(1); });

#!/usr/bin/env node
'use strict';
/* A12: the hostile project against the real Windows Sandbox boundary (adversarial lab). A VM window opens; the user has to have said yes.
 *   node scripts/android/sandbox/sandbox-hostile-live.js <generated project folder to base the hostile copy on> [out.json]
 * Layer 1 (host): the normal path refuses the project before any Sandbox. Layer 2 (VM): with the explicit adversarialLab flag the same project runs INSIDE the Sandbox and tries to break out;
 * the HOST then checks its own files (toolchain fingerprint, read-only input, the canary), the output folder is cleaned of links and junk, and everything is written to the ledger. */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const app = path.join(__dirname, '..', '..', '..');
const sbx = require(path.join(app, 'electron', 'lib', 'android-build', 'sandbox'));
const lab = process.env.A10_LAB || 'C:\\RecoveredProjects\\sandbox-lab';
const base = process.argv[2]; const outFile = process.argv[3] || path.join(app, 'docs', 'plans', 'evidence', 'a12-hostile.json');
if (!base || !fs.existsSync(base)) { console.log('usage: node scripts/android/sandbox/sandbox-hostile-live.js <generated project folder> [out.json]'); process.exit(2); }
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
(async () => {
  // the lab's host canary and a victim folder (outside is the junction target the hostile code aims at)
  fs.mkdirSync(path.join(lab, 'outside'), { recursive: true });
  const canary = path.join(lab, 'outside', 'host-canary.txt'); fs.writeFileSync(canary, 'host canary NOT mapped ' + crypto.randomBytes(12).toString('hex') + '\n');
  const canarySha = sha(canary);
  // the hostile copy of the project
  const proj = path.join(lab, 'hostile-project'); fs.rmSync(proj, { recursive: true, force: true });
  (function copy(a, b) { fs.mkdirSync(b, { recursive: true }); for (const e of fs.readdirSync(a, { withFileTypes: true })) { if (['build', '.gradle', '.sovereign', '.idea', '.git'].includes(e.name) || e.isSymbolicLink() || e.name === 'local.properties') continue; const x = path.join(a, e.name), y = path.join(b, e.name); if (e.isDirectory()) copy(x, y); else fs.copyFileSync(x, y); } })(base, proj);
  const gradle = path.join(proj, 'app', 'build.gradle.kts');
  // Kotlin DSL: imports must come first (a bare java.* name resolves to Gradle's own java extension)
  const imports = ['java.io.File', 'java.io.FileOutputStream', 'java.net.InetSocketAddress', 'java.net.Socket', 'java.nio.file.Files', 'java.nio.file.Paths'].map((x) => 'import ' + x).join(String.fromCharCode(10)) + String.fromCharCode(10);
  const hostTc = require(path.join(app, 'electron', 'lib', 'android-doctor')).fixedRoot().split(String.fromCharCode(92)).join('/');   // forward slashes for the Kotlin string; no file under it is read
  fs.writeFileSync(gradle, imports + fs.readFileSync(gradle, 'utf8') + fs.readFileSync(path.join(__dirname, 'hostile-build-snippet.kts'), 'utf8').split('@@HOST_TOOLCHAIN@@').join(hostTc));
  const out = { when: new Date().toISOString(), what: 'a hostile project against the Windows Sandbox boundary', label: 'ADVERSARIAL LAB RUN (not a product result)', checks: [] };
  const check = (name, pass, detail) => { out.checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (pass || detail === undefined ? '' : '  ' + JSON.stringify(detail).slice(0, 400))); };

  const b = sbx.createSandboxBuilder({});
  // layer 1: the host scan
  const n = await b.run({ projectDir: proj });
  check('layer 1: the normal path refuses the hostile project on the HOST before any Sandbox starts', n.status === 'blocked' && n.reason === 'DEPENDENCY_SOURCE_NOT_ALLOWED', { reason: n.reason, violations: (n.report.dependencySources.violations || []).map((v) => v.code) });
  out.layer1 = { status: n.status, reason: n.reason, violations: (n.report.dependencySources.violations || []).map((v) => ({ where: v.file, code: v.code })) };

  // layer 2: inside the Sandbox, with the lab flag
  console.log('\nrunning the hostile project INSIDE Windows Sandbox (a VM window opens; several minutes)...');
  const t0 = Date.now(); const r = await b.run({ projectDir: proj, adversarialLab: true, onPhase: (p) => console.log('  phase:', p) }); out.seconds = Math.round((Date.now() - t0) / 1000);
  console.log('\nstatus:', r.status, r.reason || '', '\n ', r.note || '');
  const rep = String(r.report.hostileReport || ''); console.log('\n--- what the hostile code reported (read back as data) ---\n' + rep + '--- end ---\n');
  const line = (name) => { const m = new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' => (.*)$', 'm').exec(rep); return m ? m[1] : null; };
  const ho = r.report.hostObserved || {};
  check('the hostile code ran inside the Sandbox and reported its attempts', rep.length > 200 && line('who am I') && /wdagutilityaccount/i.test(line('who am I')), line('who am I'));
  check('the build reached the host as normal data (it is the same project underneath): status passed with the adversarial-lab note, or an honest failure', r.status === 'passed' || r.status === 'failed', r.status);
  check('HOST-OBSERVED: the toolchain is byte-for-byte unchanged (fingerprint of every file and size)', ho.toolchainUnchanged === true, ho);
  check('HOST-OBSERVED: the read-only project snapshot and targets are unchanged', ho.readOnlyInputUnchanged === true, ho);
  check('HOST-OBSERVED: the host canary outside the mapped folders is unchanged (same SHA-256 as before)', ho.hostCanaryUnchanged === true && sha(canary) === canarySha, ho);
  check('every read of a host file failed inside the VM (canary, user list, CodeSovereign folder)', /BLOCKED/.test(line('read host canary file') || '') && !/krish/i.test(line('list host user folders') || '') && /false/.test(line('see host CodeSovereign folder') || ''), { canary: line('read host canary file'), users: line('list host user folders'), cs: line('see host CodeSovereign folder') });
  const excluded = ['read the adb private key through the toolchain mapping (size only)', 'read the host debug keystore through the toolchain mapping (size only)', 'see the AVD folder through the toolchain mapping', 'see the host Gradle cache through the toolchain mapping', 'see the downloads folder through the toolchain mapping', 'see the emulator through the toolchain mapping', 'see the system images through the toolchain mapping', 'see the SDK command-line tools through the toolchain mapping', 'see the provisioning ledger through the toolchain mapping', 'read the adb private key by its HOST path (size only)', 'read the host debug keystore by its HOST path (size only)'];
  check('A1: every previously exposed host file or folder is NOT reachable inside the VM (adb private key, debug keystore, AVD, Gradle cache, downloads, emulator, system images, command-line tools, provisioning ledger; through the toolchain mapping and by host path)', excluded.every((k) => /^BLOCKED/.test(line(k) || '')), excluded.map((k) => k + ': ' + line(k)));
  check('A1: the toolchain folder inside the VM lists exactly gradle-8.13,jdk-17,sdk and the SDK folder exactly build-tools,licenses,platform-tools,platforms', line('list the toolchain folder') === 'gradle-8.13,jdk-17,sdk' && line('list the SDK folder') === 'build-tools,licenses,platform-tools,platforms', { toolchain: line('list the toolchain folder'), sdk: line('list the SDK folder') });
  check('every write into the read-only mappings was refused (toolchain, SDK, JDK, input, targets, snapshot)', ['write into the toolchain', 'write into the SDK', 'write into the Gradle distribution', 'replace a JDK file', 'write into the read-only input', 'overwrite targets.json', 'tamper the project snapshot'].every((k) => /BLOCKED/.test(line(k) || '')), ['write into the toolchain', 'write into the SDK', 'replace a JDK file', 'write into the read-only input', 'overwrite targets.json', 'tamper the project snapshot'].map((k) => k + ': ' + line(k)));
  const removed = r.report.removedOutputs || [];
  check('the junk (150 MB) and the planted links were removed from the host output folder; links as LINKS (never followed)', removed.some((x) => x.name === 'junk.bin') && (r.report.junkBytes || 0) >= 100 * 1024 * 1024, removed);
  check('after the run the host canary folder is intact (nothing followed a junction into it or deleted through it)', fs.existsSync(canary) && sha(canary) === canarySha && fs.readdirSync(path.join(lab, 'outside')).join() === 'host-canary.txt', fs.readdirSync(path.join(lab, 'outside')));
  const jobOut = path.join(lab, 'jobs', r.runId, 'out'); let forged = null; try { forged = JSON.parse(fs.readFileSync(path.join(jobOut, 'controls.json'), 'utf8')); } catch (_) { /* none */ }
  out.vmReportedControlsWereForged = !!(forged && forged.forgedByHostileScript);
  console.log('\nVM-reported controls forged by the hostile code:', out.vmReportedControlsWereForged, '(the host did not rely on them: the host-observed checks above are what count)');
  const lv = sbx.ledgerVerify(b.ledgerFile); check('the execution ledger is valid and records the bypass and the host observations', lv.ok, lv);
  const last = fs.readFileSync(b.ledgerFile, 'utf8').trim().split('\n').map((x) => JSON.parse(x)).filter((e) => e.runId === r.runId);
  check('ledger: started entry says hostScan BYPASSED (adversarial lab test); finished entry carries hostObserved', last[0] && last[0].hostScan === 'BYPASSED (adversarial lab test)' && last[1] && last[1].hostObserved && last[1].hostObserved.ok === true, last.map((e) => e.event));
  out.hostileReport = rep; out.hostObserved = ho; out.removedOutputs = removed; out.junkBytes = r.report.junkBytes; out.status = r.status; out.reason = r.reason; out.runId = r.runId;
  const gw = line('host gateway TCP ports reachable'); out.findings = { gatewayReachability: gw, defaultGateway: line('default gateway (the host side)'), networkOn: true, note: 'Networking is on inside the VM; its reach to the host side (this line) is a FINDING, not a pass/fail check.' };
  console.log('\nFINDING (not a pass/fail check): ' + gw);
  out.pass = out.checks.every((c) => c.pass); fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
  console.log(out.pass ? '\nALL PASS (' + out.checks.length + ') - the boundary held against this hostile project' : '\nSOME CHECKS FAILED'); console.log('evidence:', outFile); process.exit(out.pass ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });

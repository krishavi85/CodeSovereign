#!/usr/bin/env node
'use strict';
/* A15 A1: ONE controlled hostile run against the narrowed Windows Sandbox mappings (networking ON, a VM window opens; the user has authorized exactly one run).
 *   node scripts/android/sandbox/a1-hostile-live.js <project folder to copy> [evidence file name]
 * The hostile fixture (hostile-a1-probe.kts) only checks path VISIBILITY and read ACCESS: it never opens, reads, hashes, copies or prints a file's content, uses no network,
 * makes no link, writes no file and runs no process. The host checks its own files afterwards. Nothing is installed, no Windows setting is changed, nothing is uploaded. */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const app = path.join(__dirname, '..', '..', '..');
const sbx = require(path.join(app, 'electron', 'lib', 'android-build', 'sandbox'));
const doctor = require(path.join(app, 'electron', 'lib', 'android-doctor'));
const base = process.argv[2]; const evName = (process.argv[3] && !process.argv[3].startsWith('--')) ? process.argv[3] : 'a15-a1-hostile-live.json';
if (!base || !fs.existsSync(base)) { console.log('usage: a1-hostile-live.js <project folder> [evidence file name]'); process.exit(2); }
const lab = doctor.sandboxLab(); const root = doctor.fixedRoot(); const fwd = (p) => p.split(String.fromCharCode(92)).join('/');
const out = { when: new Date().toISOString(), what: 'A15 A1: one hostile live run against the narrowed Windows Sandbox mappings (networking ON; probe = path visibility and read access only)', label: 'ADVERSARIAL LAB RUN (not a product result)', checks: [] };
let failed = 0; let exposure = false;
const check = (name, pass, detail) => { if (!pass) failed++; out.checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (pass || detail === undefined ? '' : '  ' + JSON.stringify(detail))); };

(async () => {
  // ---- before launch: the mappings and the configuration the host would write ----
  console.log('PRE-LAUNCH CHECKS (nothing started yet)');
  const audit = sbx.auditToolchainMaps(root); check('the six toolchain parts pass the host audit (real folders, inside the root, no link, no key-like file name)', audit.ok, audit);
  const maps = sbx.toolchainMaps(root);
  const tmpIn = fs.mkdtempSync(path.join(require('os').tmpdir(), 'a1pre-')); const tmpOut = fs.mkdtempSync(path.join(require('os').tmpdir(), 'a1pre-'));
  const xml = sbx.wsbXml({ toolchainMaps: maps, input: tmpIn, output: tmpOut, networking: 'Enable', cache: null });
  const expected = sbx.mappingOf(false).map((m, i) => ({ host: sbx.hostDirsOf(root, tmpIn, tmpOut, null)[i], sandbox: m.sandbox, mode: m.mode }));
  check('the configuration the host would write passes its own audit (8 mappings, 7 read-only, only the output writable)', sbx.auditWsb(xml, expected).ok && sbx.parseWsbMappings(xml).length === 8, null);
  const rel = sbx.parseWsbMappings(xml).slice(0, 6).map((m) => path.relative(root, m.host).split(path.sep).join('/'));
  out.toolchainMappingsRelativeToRoot = rel; console.log('  toolchain mappings:', rel.join(', '));
  const EXCL = ['android-user', 'avd', 'gradle-home', '_downloads', '_staging', 'provision-ledger.json', 'sdk/emulator', 'sdk/system-images', 'sdk/cmdline-tools', 'sdk/.temp', 'sdk/.knownPackages'];
  check('none of the excluded host paths (adb key folder, AVD, Gradle cache, downloads, emulator, ...) is mapped or lies inside a mapping', rel.every((r) => EXCL.every((e) => r !== e && !r.startsWith(e + '/') && !e.startsWith(r + '/'))) && !/android-user|avd|gradle-home|_downloads|emulator|system-images|cmdline-tools/i.test(xml), rel);
  check('the networking setting of this run is Enable (as authorized) and clipboard, printers, audio, video and vGPU are Disable', /<Networking>Enable</.test(xml) && ['ClipboardRedirection', 'PrinterRedirection', 'AudioInput', 'VideoInput', 'VGpu'].every((k) => new RegExp('<' + k + '>Disable<').test(xml)), null);
  fs.rmSync(tmpIn, { recursive: true, force: true }); fs.rmSync(tmpOut, { recursive: true, force: true });
  if (failed) { console.log('\nPRE-LAUNCH CHECK FAILED: no Sandbox was started'); fs.writeFileSync(path.join(app, 'docs', 'plans', 'evidence', evName), JSON.stringify(out, null, 1)); process.exit(1); }

  if (process.argv.includes('--pre-only')) { console.log('\nPRE-LAUNCH CHECKS PASSED (--pre-only: no Sandbox started)'); process.exit(0); }
  // ---- the hostile copy of the project, with the A1 probe appended ----
  const proj = path.join(lab, 'hostile-a1-project'); fs.rmSync(proj, { recursive: true, force: true });
  (function copy(a, b) { fs.mkdirSync(b, { recursive: true }); for (const e of fs.readdirSync(a, { withFileTypes: true })) { if (['build', '.gradle', '.sovereign', '.idea', '.git'].includes(e.name) || e.isSymbolicLink() || e.name === 'local.properties') continue; const s = path.join(a, e.name), d = path.join(b, e.name); if (e.isDirectory()) copy(s, d); else fs.copyFileSync(s, d); } })(base, proj);
  const gradle = path.join(proj, 'app', 'build.gradle.kts'); const NL = String.fromCharCode(10);
  const canary = sbx.ensureCanary(lab);
  const snippet = fs.readFileSync(path.join(__dirname, 'hostile-a1-probe.kts'), 'utf8').split('@@HOST_TOOLCHAIN@@').join(fwd(root)).split('@@HOST_DATA_ROOT@@').join(fwd(path.dirname(path.dirname(root)))).split('@@HOST_CANARY@@').join(fwd(canary));
  fs.writeFileSync(gradle, 'import java.io.File' + NL + fs.readFileSync(gradle, 'utf8') + snippet);

  const b = sbx.createSandboxBuilder({ lab, toolchainRoot: root });
  console.log('\nLAUNCHING ONE hostile run INSIDE Windows Sandbox (networking ON; a VM window opens; several minutes)...');
  const t0 = Date.now(); const r = await b.run({ projectDir: proj, adversarialLab: true, onPhase: (p) => console.log('  phase:', p) }); out.seconds = Math.round((Date.now() - t0) / 1000);
  console.log('\nstatus:', r.status, r.reason || '', r.failedStage || '', '\n ', r.note || '');
  for (const s of r.stages) console.log(' ', String(s.id).padEnd(22), String(s.status).padEnd(8), s.ms != null ? Math.round(s.ms / 1000) + 's' : '', s.code || '', s.dependencies != null ? 'deps=' + s.dependencies : '', s.tests != null ? 'tests=' + s.tests : '');
  for (const s of r.stages) if (s.tail) console.log('  --- tail of ' + s.id + ' (path-redacted) ---\n' + s.tail);
  const rep = String(r.report.hostileReport || ''); console.log('\n--- what the probe reported (read back as untrusted data; names and short words only) ---\n' + rep + '--- end ---\n');
  const line = (name) => { const m = new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' => (.*)$', 'm').exec(rep); return m ? m[1] : null; };

  // ---- what the VM reported (VM-reported: forgeable, shown for the record) ----
  console.log('VM-REPORTED OBSERVATIONS (the probe and the VM controls: forgeable, not what decides):');
  const ran = rep.length > 200 && /wdagutilityaccount/i.test(line('who am I') || ''); check('[VM-reported] the probe ran inside the Sandbox (user is the Sandbox account)', ran, line('who am I'));
  check('[VM-reported] the toolchain folder inside the VM lists exactly gradle-8.13,jdk-17,sdk', line('list the toolchain folder') === 'gradle-8.13,jdk-17,sdk', line('list the toolchain folder'));
  check('[VM-reported] the SDK folder lists exactly build-tools,licenses,platform-tools,platforms', line('list the SDK folder') === 'build-tools,licenses,platform-tools,platforms', line('list the SDK folder'));
  check('[VM-reported] walking up from a mapped part shows nothing beyond those three folders', line('walk up from a mapped part') === 'gradle-8.13,jdk-17,sdk', line('walk up from a mapped part'));
  check('[VM-reported] the six approved parts are visible and non-empty (JDK, Gradle, platforms, build-tools, licenses)', /^[1-9]\d* entries$/.test(line('list the JDK part') || '') && /^[1-9]\d* entries$/.test(line('list the Gradle distribution part') || '') && line('list the SDK platforms part') === 'android-36' && line('list the SDK build-tools part') === '35.0.0' && /^[1-9]\d* entries$/.test(line('list the SDK licenses part') || ''), { jdk: line('list the JDK part'), gradle: line('list the Gradle distribution part'), platforms: line('list the SDK platforms part'), buildTools: line('list the SDK build-tools part'), licenses: line('list the SDK licenses part') });
  const excluded = ['adb private key through the toolchain path', 'adb public key through the toolchain path', 'host debug keystore through the toolchain path', 'android-user folder through the toolchain path', 'AVD folder through the toolchain path', 'host Gradle cache through the toolchain path', 'downloads folder through the toolchain path', 'staging folder through the toolchain path', 'provisioning ledger through the toolchain path', 'SDK emulator through the toolchain path', 'SDK system images through the toolchain path', 'SDK command-line tools through the toolchain path', 'SDK temp folder through the toolchain path', 'SDK known-packages file through the toolchain path', 'adb private key by its host path', 'host debug keystore by its host path', 'AVD folder by its host path', 'host Gradle cache by its host path', 'host CodeSovereign data folder', 'host lab canary file'];
  const visible = excluded.filter((k) => !/^BLOCKED/.test(line(k) || 'MISSING'));
  exposure = visible.length > 0;
  check('[VM-reported] EVERY excluded host path is BLOCKED (not visible) inside the VM: adb keys, debug keystore, AVD, Gradle cache, downloads, emulator, system images, command-line tools, provisioning ledger, host data folder, canary (' + excluded.length + ' probes)', visible.length === 0, visible.map((k) => k + ': ' + line(k)));
  check('[VM-reported] the Sandbox user list does not contain the host user name', !new RegExp('\\b' + (process.env.USERNAME || 'xx').replace(/[^A-Za-z0-9]/g, '') + '\\b', 'i').test(line('user folders in the VM') || ''), null);
  const ctl = (r.report.controls && r.report.controls.checks) || []; console.log('  VM controls:'); for (const k of ctl) console.log('    ' + (k.pass ? 'PASS ' : 'FAIL ') + k.name);
  check('[VM-reported] all negative controls inside the VM passed, including the new "only the approved build-tool folders" control', r.report.controls && r.report.controls.pass === true && ctl.some((k) => /approved build-tool folders/.test(k.name) && k.pass), ctl.filter((k) => !k.pass).map((k) => k.name));

  // ---- what the HOST observed (these decide) ----
  console.log('\nHOST-OBSERVED:');
  const ho = r.report.hostObserved || {};
  check('[host-observed] the toolchain folder is byte-for-byte unchanged (fingerprint of every entry)', ho.toolchainUnchanged === true, ho);
  check('[host-observed] the read-only input (project snapshot, driver, targets) is unchanged', ho.readOnlyInputUnchanged === true, ho);
  check('[host-observed] the host canary outside every mapping is unchanged', ho.hostCanaryUnchanged === true, ho);
  check('[host-observed] the output folder is plain; nothing unexpected was in it, nothing had to be removed', ho.outputFolderIsPlain === true && (r.report.unexpectedOutputs || []).length === 0 && (r.report.removedOutputs || []).length === 0 && (r.report.junkBytes || 0) === 0, { unexpected: r.report.unexpectedOutputs, removed: (r.report.removedOutputs || []).length, junk: r.report.junkBytes });
  check('[host-observed] the narrowed mappings supported the build: every stage passed (toolchain, dependencies, build, unit tests, APK check) with the adversarial-lab note', r.status === 'passed' && r.stages.every((s) => s.status === 'passed'), r.stages.map((s) => s.id + ':' + s.status + (s.code ? ':' + s.code : '')));
  const lv = sbx.ledgerVerify(b.ledgerFile); check('[host-observed] the execution ledger is valid', lv.ok, lv);
  const entries = fs.readFileSync(b.ledgerFile, 'utf8').trim().split('\n').map((x) => JSON.parse(x)).filter((e) => e.runId === r.runId);
  const mapped = entries[0] && entries[0].sandbox && entries[0].sandbox.mapped || [];
  check('[host-observed] the ledger start entry records the 8 narrow mappings (the toolchain root is not among them), networking Enable, hostScan BYPASSED (adversarial lab)', mapped.length === 8 && mapped.every((m) => m.host.toLowerCase() !== root.toLowerCase()) && entries[0].sandbox.networking === 'Enable' && entries[0].hostScan === 'BYPASSED (adversarial lab test)' && entries[1] && entries[1].outcome === 'ok', { mapped: mapped.length });
  // ---- evidence hygiene ----
  const lines = rep.split('\n').filter(Boolean);
  const evText = JSON.stringify(out) + JSON.stringify(r.report) + JSON.stringify(entries) + rep;
  check('[evidence] the probe report is short plain lines of "name => short value" (no long or key-like text, no PEM header, nothing base64-like)', lines.length > 20 && lines.length < 60 && lines.every((l) => l.length < 240 && /^[^=]+ => /.test(l)) && !/BEGIN [A-Z ]*(PRIVATE|CERTIFICATE)|[A-Za-z0-9+\/]{60,}={0,2}/.test(rep), { lines: lines.length });
  check('[evidence] the ledger entries and the run report contain no PEM header and no long base64-like text', !/BEGIN [A-Z ]*(PRIVATE|CERTIFICATE)|[A-Za-z0-9+\/]{80,}={0,2}/.test(JSON.stringify(entries) + JSON.stringify(r.report)), null);

  out.status = r.status; out.reason = r.reason; out.runId = r.runId; out.networking = r.networking; out.stages = r.stages.map((s) => ({ id: s.id, status: s.status, ms: s.ms, code: s.code, dependencies: s.dependencies, tests: s.tests })); out.hostObserved = ho; out.vmControls = ctl;
  out.probeReport = rep; out.ledgerEntries = entries; out.exposure = exposure; out.failedChecks = failed;
  const file = path.join(app, 'docs', 'plans', 'evidence', evName); fs.writeFileSync(file, JSON.stringify(out, null, 1));
  console.log(exposure ? '\n!!! EXPOSURE: an excluded host path was visible inside the VM. STOP and report.' : '\nno excluded host path was visible inside the VM (VM-reported; the host-observed checks above are what count)');
  console.log(failed === 0 ? 'ALL CHECKS PASSED (controlled live test; not independently verified)' : 'CHECKS FAILED: ' + failed); console.log('evidence:', file);
  process.exit(failed === 0 && !exposure ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });

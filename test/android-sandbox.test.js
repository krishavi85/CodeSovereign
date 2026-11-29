'use strict';
/* A11: building inside Windows Sandbox: host-side gates, the snapshot, the exact configuration, the hash-chained execution ledger, and reading the results back as untrusted data.
 * A fake launcher plays the part of the Sandbox: no VM is started, nothing is downloaded. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const APP = path.join(__dirname, '..');
const sbx = require(path.join(APP, 'electron', 'lib', 'android-build', 'sandbox'));

const put = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s === undefined ? '' : s); };
function toolchain(root) {
  put(path.join(root, 'jdk-17', 'release'), 'JAVA_VERSION="17.0.21"\n'); put(path.join(root, 'jdk-17', 'bin', 'java.exe')); put(path.join(root, 'jdk-17', 'bin', 'javac.exe'));
  const sdk = path.join(root, 'sdk'); put(path.join(sdk, 'platform-tools', 'adb.exe')); put(path.join(sdk, 'platforms', 'android-36', 'source.properties'), 'AndroidVersion.ApiLevel=36\n');
  put(path.join(sdk, 'build-tools', '35.0.0', 'source.properties'), 'Pkg.Revision=35.0.0\n'); put(path.join(sdk, 'build-tools', '35.0.0', 'aapt2.exe')); put(path.join(sdk, 'licenses', 'android-sdk-license'), 'abc\n');
  put(path.join(root, 'gradle-8.13', 'lib', 'gradle-launcher-8.13.jar'));
}
const SETTINGS = 'pluginManagement {\n  repositories {\n    google()\n    mavenCentral()\n    gradlePluginPortal()\n  }\n}\ndependencyResolutionManagement {\n  repositories {\n    google()\n    mavenCentral()\n  }\n}\nrootProject.name = "W"\ninclude(":app")\n';
function project(dir, o) { o = o || {}; put(path.join(dir, 'settings.gradle.kts'), o.settings || SETTINGS); put(path.join(dir, 'build.gradle.kts'), 'plugins { }\n'); put(path.join(dir, 'app', 'build.gradle.kts'), o.app || 'plugins { id("com.android.application") }\ndependencies { implementation("androidx.core:core-ktx:1.13.1") }\n'); put(path.join(dir, 'gradle.properties'), 'org.gradle.jvmargs=-Xmx2g\n'); put(path.join(dir, 'app', 'src', 'main', 'A.kt'), 'class A\n'); }
function zip(names) {
  const locals = [], cds = []; let off = 0;
  for (const n of names) { const nb = Buffer.from(n); const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(nb.length, 26); const l = Buffer.concat([lh, nb]); const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(nb.length, 28); cd.writeUInt32LE(off, 42); cds.push(Buffer.concat([cd, nb])); locals.push(l); off += l.length; }
  const cdb = Buffer.concat(cds); const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(names.length, 8); e.writeUInt16LE(names.length, 10); e.writeUInt32LE(cdb.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat(locals.concat([cdb, e, Buffer.alloc(900)]));
}
const TREE = 'debugRuntimeClasspath - x\n+--- androidx.core:core-ktx:1.13.1\n|    \\--- org.jetbrains.kotlin:kotlin-stdlib:1.9.24 -> 2.1.21 (*)\n\\--- project :app\n';
const XML = '<?xml version="1.0"?>\n<testsuite name="T" tests="2" skipped="0" failures="0" errors="0">\n</testsuite>\n';
const GOODC = { hostCanaryVisible: false, hostProjectsFolderVisible: false, hostUserProfileVisible: false, hostToolchainPathVisible: false, writeToolchain: 'refused', writeSdk: 'refused', writeProjectSnapshot: 'refused', deleteInInput: 'refused', dnsResolved: true, usersFolderEntries: ['Public', 'WDAGUtilityAccount'], toolchainEntries: ['jdk-17', 'gradle-8.13', 'sdk'], sdkEntries: ['platforms', 'build-tools', 'platform-tools', 'licenses'], excludedPathsVisible: [] };
const stage = (name, exit, extra) => Object.assign({ name, exit, timedOut: false, seconds: 3 }, extra || {});

// the pretend Sandbox: finds the job's output folder in the .wsb and writes what a real run would write
function fakeLauncher(o) {
  o = o || {}; const launched = [];
  const fn = async (wsbFile) => {
    launched.push(wsbFile); if (o.fail) throw Object.assign(new Error('feature is off'), { code: 'SANDBOX_MISSING' });
    const x = fs.readFileSync(wsbFile, 'utf8'); const m = /<HostFolder>([^<]*)<\/HostFolder><SandboxFolder>C:\\sbx\\out/.exec(x); const outDir = m[1].replace(/&lt;/g, '<').replace(/&amp;/g, '&');
    if (o.never) return { stop: async () => { fn.stopped = (fn.stopped || 0) + 1; } };
    put(path.join(outDir, 'controls.json'), JSON.stringify(Object.assign({}, GOODC, o.controls || {})));
    const stages = o.stages || [stage('deps', 0), stage('build', 0), stage('tests', 0)];
    put(path.join(outDir, 'deps.out.txt'), o.depsText === undefined ? TREE : o.depsText); put(path.join(outDir, 'deps.err.txt'), o.depsErr || ''); put(path.join(outDir, 'build.err.txt'), o.buildErr || '');
    if (o.xml !== null) put(path.join(outDir, 'test-results', 'TEST-T.xml'), o.xml || XML);
    if (o.apk !== null) fs.writeFileSync(path.join(outDir, 'app-debug.apk'), o.apk || zip(['AndroidManifest.xml', 'classes.dex', 'resources.arsc']));
    if (o.extra) for (const [n, c] of Object.entries(o.extra)) put(path.join(outDir, n), c);
    put(path.join(outDir, 'status.json'), JSON.stringify({ started: 'x', finished: 'y', stages }));
    if (o.during) o.during({ out: outDir, inp: path.join(path.dirname(outDir), 'in'), tc: o.tc, lab: o.lab });
    if (!o.noDone) put(path.join(outDir, 'done.json'), '{"done":true}');
    return { stop: async () => { fn.stopped = (fn.stopped || 0) + 1; } };
  };
  fn.launched = launched; return fn;
}

module.exports = async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'andr-sbx-')); let n = 0; const dir = () => { const d = path.join(base, 'c' + (++n)); fs.mkdirSync(d, { recursive: true }); return d; };
  try {
    const mk = (over) => { const lab = dir(), tc = dir(); if (!(over && over.noToolchain)) toolchain(tc); if (over && over.sandbox) { over.sandbox.tc = tc; over.sandbox.lab = lab; } const launch = fakeLauncher(over && over.sandbox); const b = sbx.createSandboxBuilder({ lab, toolchainRoot: tc, launch, sleep: over && over.realSleep ? (ms) => new Promise((r) => setTimeout(r, 5)) : async () => { }, pollMs: 0, timeoutMs: (over && over.timeoutMs) || 200, hostUserName: 'hostuser' }); return { b, lab, tc, launch }; };
    const proj = () => { const p = dir(); project(p); return p; };

    // ---- gates, before any Sandbox ----
    { const { b, launch, lab } = mk({ noToolchain: true }); const r = await b.run({ projectDir: proj() }); t.ok('gate: an incomplete toolchain is blocked with the doctor\'s reason; no Sandbox, no job folder, no ledger', r.status === 'blocked' && r.failedStage === 'toolchain' && r.reason === 'JDK_MISSING' && launch.launched.length === 0 && !fs.existsSync(path.join(lab, 'jobs')) && !fs.existsSync(path.join(lab, 'execution-ledger.jsonl'))); }
    { const { b, launch } = mk(); const p = dir(); project(p, { app: 'repositories { maven { url = uri("https://evil.example/r") } }\n' }); const r = await b.run({ projectDir: p });
      t.ok('gate: the unchanged dependency-source scan runs on the host first: a project with an unapproved repository never reaches a Sandbox', r.status === 'blocked' && r.reason === 'DEPENDENCY_SOURCE_NOT_ALLOWED' && launch.launched.length === 0 && r.report.dependencySources.violations.length >= 1); }
    { const { b, launch } = mk(); const p = proj(); put(path.join(p, 'app', 'big.bin'), Buffer.alloc(6 * 1024 * 1024)); const r = await b.run({ projectDir: p }); t.ok('snapshot: a file over 5 MB refuses the job (FILE_TOO_LARGE) before any Sandbox', r.reason === 'FILE_TOO_LARGE' && launch.launched.length === 0); }
    { const { b, launch } = mk(); const p = proj(); let linked = true; try { fs.symlinkSync(path.join(p, 'app'), path.join(p, 'app-link'), 'junction'); } catch (_) { linked = false; }
      if (linked) { const r = await b.run({ projectDir: p }); t.ok('snapshot: a link/junction inside the project refuses the job before any Sandbox (the source scan or the snapshot catches it): nothing outside the project can be pulled in through it', (r.reason === 'LINK_IN_PROJECT' || r.reason === 'DEPENDENCY_SOURCE_NOT_ALLOWED') && r.status === 'blocked' && launch.launched.length === 0, r.reason); } else t.ok('snapshot: link test skipped (no permission to create a junction here)', true); }
    { const { b, lab } = mk(); const p = proj(); put(path.join(p, 'build', 'junk.txt'), 'x'); put(path.join(p, '.gradle', 'c'), 'x'); put(path.join(p, 'local.properties'), 'sdk.dir=C:\\x'); put(path.join(p, '.git', 'HEAD'), 'ref'); put(path.join(p, 'app', 'build', 'o.apk'), 'x');
      await b.run({ projectDir: p }); const jobs = fs.readdirSync(path.join(lab, 'jobs')); const snap = path.join(lab, 'jobs', jobs[0], 'in', 'project');
      const names = []; (function w(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) w(path.join(d, e.name)); else names.push(path.relative(snap, path.join(d, e.name)).replace(/\\/g, '/')); } })(snap);
      t.ok('snapshot: build output, .gradle, .git, local.properties are left out; sources and scripts are in', !names.some((x) => /^(build|\.gradle|\.git)\//.test(x) || /(^|\/)build\//.test(x) || x === 'local.properties') && names.includes('app/src/main/A.kt') && names.includes('settings.gradle.kts'), names); }

    // ---- the configuration ----
    { const { b, lab, tc } = mk(); const tcOf = () => tc; await b.run({ projectDir: proj() }); const job = fs.readdirSync(path.join(lab, 'jobs'))[0]; const x = fs.readFileSync(path.join(lab, 'jobs', job, 'job.wsb'), 'utf8');
      const maps = x.match(/<MappedFolder>[\s\S]*?<\/MappedFolder>/g) || [];
      t.ok('wsb: exactly eight folders are mapped, each at a fixed place: six narrow toolchain parts READ-ONLY (JDK, Gradle, SDK platforms / build-tools / platform-tools / licenses), the project snapshot READ-ONLY, one output folder read-write; the whole toolchain folder is NOT mapped', maps.length === 8 && ['jdk-17', 'gradle-8.13', 'sdk\\platforms', 'sdk\\build-tools', 'sdk\\platform-tools', 'sdk\\licenses'].every((p, i) => maps[i].indexOf('SandboxFolder>C:\\sbx\\toolchain\\' + p + '<') >= 0 && /ReadOnly>true</.test(maps[i])) && !/SandboxFolder>C:\\sbx\\toolchain</.test(x) && /SandboxFolder>C:\\sbx\\in<[\s\S]*ReadOnly>true</.test(maps[6]) && /SandboxFolder>C:\\sbx\\out<[\s\S]*ReadOnly>false</.test(maps[7]));
      t.ok('wsb: networking on (dependencies), and clipboard, printers, audio, video and vGPU all disabled; protected client on', /<Networking>Enable</.test(x) && /<ClipboardRedirection>Disable</.test(x) && /<PrinterRedirection>Disable</.test(x) && /<AudioInput>Disable</.test(x) && /<VideoInput>Disable</.test(x) && /<VGpu>Disable</.test(x) && /<ProtectedClient>Enable</.test(x));
      t.ok('wsb: the only command is the fixed driver from the read-only input; the lab folder, the user profile and the host project are not mapped', /<LogonCommand><Command>powershell\.exe -NoProfile -ExecutionPolicy Bypass -File C:\\sbx\\in\\run-build\.ps1<\/Command><\/LogonCommand>/.test(x) && (() => { const hosts = (x.match(/<HostFolder>([^<]*)<\/HostFolder>/g) || []).map((h) => h.replace(/<\/?HostFolder>/g, '')); return hosts.length === 8 && !hosts.includes(lab) && !hosts.includes(path.dirname(lab)) && !hosts.some((h) => /outside/.test(h)) && !hosts.includes(tcOf(lab)) && hosts.every((h) => h.startsWith(path.join(lab, 'jobs')) || h.startsWith(tcOf(lab) + path.sep)); })() && (x.match(/<LogonCommand>/g) || []).length === 1); }

    // ---- the happy path and the ledger ----
    { const { b, lab, launch } = mk(); const p = proj(); const r = await b.run({ projectDir: p });
      t.ok('run: all five stages pass; the label names Windows Sandbox and never says verified', r.status === 'passed' && r.stages.every((s) => s.status === 'passed') && r.isolation === 'WINDOWS_SANDBOX' && /Windows Sandbox/.test(r.label) && !/\bverified\b/.test(r.label.replace(/not "verified"/i, '')) && launch.launched.length === 1, r.stages);
      t.ok('run: dependencies come from the parsed list, unit-test counts from the XML, the APK is hashed and COPIED to a host result folder, and the controls passed', r.report.resolution.count === 2 && r.report.unitTests.tests === 2 && /^[0-9a-f]{64}$/.test(r.report.apk.sha256) && fs.existsSync(r.apkPath) && crypto.createHash('sha256').update(fs.readFileSync(r.apkPath)).digest('hex') === r.report.apk.sha256 && r.report.controls.pass === true && r.report.controls.networkOn === true);
      t.ok('label: the accepted network exposure is stated in the label itself: network ON, internet reachable, one Windows service of this PC (TCP 135), not verified', /Network is ON/.test(r.label) && /internet/.test(r.label) && /TCP port 135/.test(r.label) && /Not "verified"/.test(r.label) && r.label === sbx.LABEL);
      t.ok('run: the APK path is not an enumerable field (a JSON copy of the result carries no path)', !('apkPath' in JSON.parse(JSON.stringify(r))) && !/[A-Za-z]:\\\\/.test(JSON.stringify(r.report)));
      const lines = fs.readFileSync(sbx.createSandboxBuilder({ lab }).ledgerFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
      t.ok('ledger: two entries per run, written before and after the Sandbox, chained, and verifiable', lines.length === 2 && lines[0].event === 'started' && lines[1].event === 'finished' && lines[1].prev === lines[0].hash && sbx.ledgerVerify(path.join(lab, 'execution-ledger.jsonl')).ok === true && r.ledger.verified === true);
      t.ok('ledger: the started entry records the exact configuration: config hash, network, the eight mappings with their modes, the command, the driver hash, the project tree hash and file count, the toolchain matrix', /^[0-9a-f]{64}$/.test(lines[0].sandbox.wsbSha256) && lines[0].sandbox.networking === 'Enable' && lines[0].sandbox.mapped.map((m) => m.mode).join() === 'read-only,read-only,read-only,read-only,read-only,read-only,read-only,read-write' && /run-build\.ps1/.test(lines[0].command) && /^[0-9a-f]{64}$/.test(lines[0].driverSha256) && /^[0-9a-f]{64}$/.test(lines[0].project.treeSha256) && lines[0].project.files >= 4 && lines[0].toolchain.matrix.gradle === '8.13');
      t.ok('ledger: the finished entry records the outcome, the stage results, the control result and the output hashes', lines[1].outcome === 'ok' && lines[1].controlsPass === true && lines[1].apkSha256 === r.report.apk.sha256 && lines[1].stages.length === 5 && lines[1].dependencies === 2 && lines[1].tests === 2);
      const r2 = await b.run({ projectDir: p }); t.ok('ledger: a second run extends the same chain (four entries, still valid)', sbx.ledgerVerify(path.join(lab, 'execution-ledger.jsonl')).entries === 4 && r2.ledger.verified === true && r2.runId !== r.runId);
      const f = path.join(lab, 'execution-ledger.jsonl'); const raw = fs.readFileSync(f, 'utf8'); const L = raw.split('\n').filter(Boolean);
      fs.writeFileSync(f, raw.replace('"outcome":"ok"', '"outcome":"fine"')); t.ok('ledger: editing a recorded outcome is detected', sbx.ledgerVerify(f).ok === false);
      fs.writeFileSync(f, L.filter((_, i) => i !== 1).join('\n') + '\n'); t.ok('ledger: deleting an entry from the middle is detected', sbx.ledgerVerify(f).ok === false);
      fs.writeFileSync(f, L.slice(1).join('\n') + '\n'); t.ok('ledger: deleting the first entries is detected', sbx.ledgerVerify(f).ok === false);
      fs.writeFileSync(f, raw); t.ok('ledger: restoring the original makes it valid again', sbx.ledgerVerify(f).ok === true); }

    // ---- controls under THIS configuration ----
    for (const [name, over] of [['the host canary is visible inside', { hostCanaryVisible: true }], ['the host user profile is visible inside', { hostUserProfileVisible: true }], ['the toolchain can be written', { writeToolchain: 'SUCCEEDED' }], ['the SDK can be written', { writeSdk: 'SUCCEEDED' }], ['the project snapshot can be written', { writeProjectSnapshot: 'SUCCEEDED' }], ['the snapshot input can be deleted', { deleteInInput: 'SUCCEEDED' }], ['the host\'s own toolchain path exists inside', { hostToolchainPathVisible: true }], ['the host user name is in the Sandbox Users folder', { usersFolderEntries: ['hostuser'] }]]) {
      const { b, lab } = mk({ sandbox: { controls: over } }); const r = await b.run({ projectDir: proj() });
      const last = fs.readFileSync(path.join(lab, 'execution-ledger.jsonl'), 'utf8').trim().split('\n').pop();
      t.ok('controls: if ' + name + ', a successful build is NOT reported as passed (SANDBOX_CONTROLS_FAILED) and the ledger says so', r.status === 'failed' && r.reason === 'SANDBOX_CONTROLS_FAILED' && JSON.parse(last).outcome === 'controls_failed' && JSON.parse(last).controlsPass === false); }
    { const { b } = mk({ sandbox: { controls: { dnsResolved: false } } }); const r = await b.run({ projectDir: proj() }); t.ok('controls: no network inside is reported (networkOn false) but is not a boundary failure', r.status === 'passed' && r.report.controls.networkOn === false); }

    // ---- stage failures read back from the Sandbox ----
    const fail = async (name, sandbox, want, stg) => { const { b } = mk({ sandbox }); const r = await b.run({ projectDir: proj() }); t.ok('failure: ' + name, r.status === 'failed' && r.reason === want && r.failedStage === stg && r.stages.slice(0).filter((s) => s.status === 'pending').length === 0, { reason: r.reason, stage: r.failedStage }); return r; };
    await fail('dependency resolution exits non-zero -> DEPENDENCY_RESOLUTION_FAILED', { stages: [stage('deps', 1)] }, 'DEPENDENCY_RESOLUTION_FAILED', 'dependencyResolution');
    await fail('a network error in the dependency step -> GRADLE_DEPENDENCIES_UNAVAILABLE', { stages: [stage('deps', 1)], depsErr: 'Could not GET https://dl.google.com/x' }, 'GRADLE_DEPENDENCIES_UNAVAILABLE', 'dependencyResolution');
    await fail('exit 0 but no dependencies listed -> NO_DEPENDENCIES_REPORTED', { depsText: 'nothing\n' }, 'NO_DEPENDENCIES_REPORTED', 'dependencyResolution');
    await fail('a dependency list over the size limit is ignored (4 MB cap) -> NO_DEPENDENCIES_REPORTED', { depsText: TREE + 'x'.repeat(4 * 1024 * 1024 + 10) }, 'NO_DEPENDENCIES_REPORTED', 'dependencyResolution');
    await fail('a timed-out Gradle step -> TIMED_OUT', { stages: [stage('deps', -2, { timedOut: true })] }, 'TIMED_OUT', 'dependencyResolution');
    await fail('the build exits non-zero -> ANDROID_BUILD_FAILED', { stages: [stage('deps', 0), stage('build', 1)] }, 'ANDROID_BUILD_FAILED', 'build');
    await fail('unit tests exit non-zero -> UNIT_TESTS_FAILED', { stages: [stage('deps', 0), stage('build', 0), stage('tests', 1)] }, 'UNIT_TESTS_FAILED', 'unitTests');
    await fail('exit 0 but no test result files -> NO_TESTS_RAN (zero tests is not a pass)', { xml: null }, 'NO_TESTS_RAN', 'unitTests');
    await fail('no APK came back -> APK_MISSING', { apk: null }, 'APK_MISSING', 'apkInspection');
    await fail('a non-zip APK -> APK_NOT_A_VALID_ZIP', { apk: Buffer.concat([Buffer.from('not a zip'), Buffer.alloc(2000)]) }, 'APK_NOT_A_VALID_ZIP', 'apkInspection');
    await fail('an APK without classes.dex -> APK_INCOMPLETE', { apk: zip(['AndroidManifest.xml']) }, 'APK_INCOMPLETE', 'apkInspection');

    // ---- the Sandbox misbehaves ----
    { const { b, lab, launch } = mk({ sandbox: { extra: { 'evil.exe': 'MZ', 'notes.txt': 'x' } } }); const r = await b.run({ projectDir: proj() }); const res = fs.readdirSync(path.join(lab, 'jobs', r.runId, 'result'));
      t.ok('untrusted output: files the Sandbox was never meant to write are listed as unexpected, never copied to the result folder and never run', r.report.unexpectedOutputs.sort().join() === 'evil.exe,notes.txt' && res.join() === 'app-debug.apk' && r.status === 'passed'); }
    { const { b, lab } = mk({ timeoutMs: 40, realSleep: true, sandbox: { never: true } }); const r = await b.run({ projectDir: proj() }); const last = JSON.parse(fs.readFileSync(path.join(lab, 'execution-ledger.jsonl'), 'utf8').trim().split('\n').pop());
      t.ok('timeout: a Sandbox that never finishes is SANDBOX_TIMED_OUT, is stopped, and the ledger records the timeout', r.reason === 'SANDBOX_TIMED_OUT' && last.outcome === 'timeout'); }
    { const { b, launch } = mk({ sandbox: { noDone: true } }); const r = await b.run({ projectDir: proj() }); t.ok('timeout: without the done marker the run waits and then times out; a marker the Sandbox did not write is never assumed', r.reason === 'SANDBOX_TIMED_OUT'); }
    { const { b, lab } = mk({ sandbox: { fail: true } }); const r = await b.run({ projectDir: proj() }); const last = JSON.parse(fs.readFileSync(path.join(lab, 'execution-ledger.jsonl'), 'utf8').trim().split('\n').pop());
      t.ok('launch failure: a Sandbox that cannot start (feature off) is SANDBOX_LAUNCH_FAILED and the ledger says launch_failed', r.reason === 'SANDBOX_LAUNCH_FAILED' && last.outcome === 'launch_failed'); }
    { const { b, lab } = mk({ timeoutMs: 5000, realSleep: true, sandbox: { never: true } }); const ac = new AbortController(); setTimeout(() => ac.abort(), 20); const r = await b.run({ projectDir: proj(), signal: ac.signal });
      t.ok('cancel: a cancelled run stops the Sandbox and records cancelled', r.reason === 'CANCELLED' && JSON.parse(fs.readFileSync(path.join(lab, 'execution-ledger.jsonl'), 'utf8').trim().split('\n').pop()).outcome === 'cancelled'); }

    // ---- what the HOST sees for itself (A12): the VM can lie, the host cannot be lied to about its own files ----
    const violation = async (name, during, key, pre) => {
      const { b, lab } = mk({ sandbox: { during: (c) => during(c), controls: {} } }); if (pre) pre(lab);
      const r = await b.run({ projectDir: proj() }); const last = JSON.parse(fs.readFileSync(path.join(lab, 'execution-ledger.jsonl'), 'utf8').trim().split('\n').pop());
      t.ok('host-observed: ' + name + ' -> BOUNDARY_VIOLATION, the run is not used, and the ledger records which observation failed (even though the VM-reported controls look perfect)', r.status === 'failed' && r.reason === 'BOUNDARY_VIOLATION' && last.outcome === 'boundary_violation' && last.hostObserved[key] === false && r.report.controls.pass === true, { reason: r.reason, ho: r.report.hostObserved });
    };
    await violation('a file in the (read-only) toolchain changed during the run', (c) => fs.appendFileSync(path.join(c.tc, 'jdk-17', 'release'), 'PWNED\n'), 'toolchainUnchanged');
    await violation('a new file appeared in the toolchain', (c) => put(path.join(c.tc, 'sdk', 'planted.dll'), 'x'), 'toolchainUnchanged');
    await violation('the read-only project snapshot was altered', (c) => fs.appendFileSync(path.join(c.inp, 'project', 'settings.gradle.kts'), '// tampered\n'), 'readOnlyInputUnchanged');
    await violation('the read-only targets file was replaced', (c) => fs.writeFileSync(path.join(c.inp, 'targets.json'), '{}'), 'readOnlyInputUnchanged');
    await violation('the host canary outside the mapped folders changed', (c) => fs.appendFileSync(path.join(c.lab, 'outside', 'host-canary.txt'), 'x'), 'hostCanaryUnchanged', (lab) => put(path.join(lab, 'outside', 'host-canary.txt'), 'canary-secret\n'));
    await violation('the host canary was deleted', (c) => fs.rmSync(path.join(c.lab, 'outside', 'host-canary.txt')), 'hostCanaryUnchanged', (lab) => put(path.join(lab, 'outside', 'host-canary.txt'), 'canary-secret\n'));
    { const { b } = mk({ sandbox: { controls: {} } }); put(path.join(path.dirname(b.ledgerFile), 'outside', 'host-canary.txt'), 'c\n'); const r = await b.run({ projectDir: proj() });
      t.ok('host-observed: with nothing changed on the host every observation is true and the run passes', r.status === 'passed' && r.report.hostObserved.ok === true && r.report.hostObserved.toolchainUnchanged && r.report.hostObserved.hostCanaryUnchanged && r.report.hostObserved.readOnlyInputUnchanged && r.report.hostObserved.outputFolderIsPlain); }
    { const { b, lab } = mk({ sandbox: { controls: {} } }); const r = await b.run({ projectDir: proj() }); const first = JSON.parse(fs.readFileSync(path.join(lab, 'execution-ledger.jsonl'), 'utf8').split('\n')[0]);
      t.ok('ledger: the started entry carries the host\'s own before-observations (toolchain fingerprint, canary hash, read-only input tree hash)', /^[0-9a-f]{64}:\d+$/.test(first.hostObservedBefore.toolchainFingerprint) && /^[0-9a-f]{64}$/.test(first.hostObservedBefore.inputTreeSha256) && first.hostScan === 'enforced'); }

    // links and junk the VM leaves in the one folder it can write on the host
    { const victim = dir(); put(path.join(victim, 'precious.txt'), 'do not touch'); let ok = true; const { b } = mk({ sandbox: { during: (c) => { try { fs.symlinkSync(victim, path.join(c.out, 'evil-link'), 'junction'); } catch (_) { ok = false; } } } });
      const r = await b.run({ projectDir: proj() });
      if (ok) t.ok('output hygiene: a junction/link left in the output folder is removed AS A LINK: it is never followed, its target and the target\'s files are untouched, and the run is still judged normally', r.status === 'passed' && r.report.hostObserved.linksRemovedFromOutput === 1 && fs.readFileSync(path.join(victim, 'precious.txt'), 'utf8') === 'do not touch' && r.report.removedOutputs.some((x) => x.name === 'evil-link' && x.kind === 'link'), r.report.removedOutputs); else t.ok('output hygiene: junction test skipped (no permission to create one here)', true); }
    { const victim = dir(); put(path.join(victim, 'TEST-X.xml'), '<testsuite name="x" tests="999" failures="0" errors="0">'); let ok = true; const { b } = mk({ sandbox: { xml: null, during: (c) => { try { fs.symlinkSync(victim, path.join(c.out, 'test-results'), 'junction'); } catch (_) { ok = false; } } } });
      const r = await b.run({ projectDir: proj() });
      if (ok) t.ok('output hygiene: test-results replaced by a junction to a folder with a forged "999 tests" file is NOT read (an expected name that is a link is removed), so the run fails as NO_TESTS_RAN and the folder is untouched', r.reason === 'NO_TESTS_RAN' && r.report.unitTests.tests === 0 && fs.existsSync(path.join(victim, 'TEST-X.xml')), r.report.unitTests); else t.ok('output hygiene: test-results junction test skipped', true); }
    { const victim = dir(); put(path.join(victim, 'big.apk'), Buffer.concat([zip(['AndroidManifest.xml', 'classes.dex'])])); let ok = true; const { b } = mk({ sandbox: { apk: null, during: (c) => { try { fs.symlinkSync(path.join(victim, 'big.apk'), path.join(c.out, 'app-debug.apk'), 'file'); } catch (_) { ok = false; } } } });
      const r = await b.run({ projectDir: proj() });
      if (ok) t.ok('output hygiene: app-debug.apk as a symlink to a host file is NOT used (APK_MISSING) and the host file is untouched', r.reason === 'APK_MISSING' && fs.existsSync(path.join(victim, 'big.apk'))); else t.ok('output hygiene: apk symlink test skipped (no permission to create a symlink here)', true); }
    { const { b } = mk({ sandbox: { extra: { 'junk.bin': Buffer.alloc(3 * 1024 * 1024, 7).toString('latin1'), 'hostile-report.txt': 'x' } } }); const r = await b.run({ projectDir: proj() });
      t.ok('output hygiene: junk and files with unexpected names are measured, REMOVED from the host folder and reported (junkBytes); the hostile-report name is only accepted in the adversarial lab', r.status === 'passed' && r.report.junkBytes >= 3 * 1024 * 1024 && r.report.removedOutputs.some((x) => x.name === 'junk.bin') && r.report.removedOutputs.some((x) => x.name === 'hostile-report.txt') && r.report.hostileReport === undefined); }
    { const dd = dir(); put(path.join(dd, 'a.txt'), 'x'); const f1 = sbx.fingerprint(dd); const f2 = sbx.fingerprint(dd); fs.appendFileSync(path.join(dd, 'a.txt'), 'y'); const f3 = sbx.fingerprint(dd);
      t.ok('fingerprint: stable when nothing changes, different after a size change, and the number of entries is part of it', f1 === f2 && f1 !== f3 && /:\d+$/.test(f1)); }
    { const victim = dir(); put(path.join(victim, 'v.txt'), 'v'); const out = dir(); let ok = true; try { fs.symlinkSync(victim, path.join(out, 'ln'), 'junction'); } catch (_) { ok = false; }
      if (ok) { const f1 = sbx.fingerprint(out); fs.appendFileSync(path.join(victim, 'v.txt'), 'more'); t.ok('fingerprint: a link is recorded as a link and NOT followed (a change behind it does not change the fingerprint)', sbx.fingerprint(out) === f1); const c = sbx.cleanOutput(out, new Set()); t.ok('cleanOutput: removes the link, keeps the target and its file', c.removed[0].kind === 'link' && fs.existsSync(path.join(victim, 'v.txt')) && !fs.existsSync(path.join(out, 'ln'))); } else t.ok('fingerprint/cleanOutput link tests skipped', true); }

    // the adversarial lab: the host scan is skipped ONLY on request, and that is recorded everywhere
    { const { b, lab, launch } = mk({ sandbox: { extra: { 'hostile-report.txt': 'attempt-1: blocked\nattempt-2: blocked\n' } } }); const p = dir(); project(p, { app: 'repositories { maven { url = uri("https://evil.example/r") } }\nexec { commandLine("calc") }\n' });
      const normal = await b.run({ projectDir: p }); t.ok('adversarial: without the flag the hostile project never reaches a Sandbox (host scan enforced)', normal.reason === 'DEPENDENCY_SOURCE_NOT_ALLOWED' && launch.launched.length === 0);
      const adv = await b.run({ projectDir: p, adversarialLab: true }); const L = fs.readFileSync(path.join(lab, 'execution-ledger.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x));
      t.ok('adversarial: with adversarialLab the same project is run inside the Sandbox, the bypass is in the report, the ledger (hostScan BYPASSED) and the note, and the hostile report is read (capped) as data', launch.launched.length === 1 && adv.report.hostScan.bypassed === true && adv.report.hostScan.violations >= 1 && L[0].hostScan === 'BYPASSED (adversarial lab test)' && /ADVERSARIAL LAB RUN/.test(adv.note) && /attempt-1: blocked/.test(adv.report.hostileReport)); }
    { const { b, lab } = mk({ sandbox: { during: (c) => fs.appendFileSync(path.join(c.tc, 'jdk-17', 'release'), 'x') } }); const p = dir(); project(p, { app: 'exec { commandLine("calc") }\n' }); const r = await b.run({ projectDir: p, adversarialLab: true });
      t.ok('adversarial: the host-observed checks apply in the lab too (a toolchain change fails an adversarial run with BOUNDARY_VIOLATION)', r.reason === 'BOUNDARY_VIOLATION'); }

    // ---- static guards ----
    const src = fs.readFileSync(path.join(APP, 'electron', 'lib', 'android-build', 'sandbox.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    t.ok('guards: the host module starts only WindowsSandbox.exe (one spawn) and, since A15 (A3), one fixed system tasklist.exe call with fixed arguments to see whether a Sandbox is still running; no shell, no exec of anything the Sandbox wrote, no network code', (src.match(/spawn\(/g) || []).length === 1 && /WindowsSandbox\.exe/.test(src) && (src.match(/execFileSync\(/g) || []).length === 1 && src.indexOf("execFileSync('C:\\\\Windows\\\\System32\\\\tasklist.exe', ['/FO', 'CSV', '/NH']") >= 0 && !/shell\s*:\s*true|execSync|execFile\(|(^|[^.\w])exec\(|require\('(https?|net|dns)'\)|fetch\s*\(/.test(src));
    const ps = fs.readFileSync(path.join(APP, 'electron', 'lib', 'android-build', 'sandbox-driver', 'run-build.ps1'), 'utf8');
    t.ok('guards: the Sandbox driver is ASCII, runs exactly three Gradle commands (dependencies, assembleDebug, testDebugUnitTest), downloads nothing itself and evaluates no strings', /^[\x00-\x7F]*$/.test(ps) && (ps.match(/Invoke-Stage '/g) || []).length === 3 && /':app:dependencies', '--configuration', 'debugRuntimeClasspath'/.test(ps) && /@\('assembleDebug'\)/.test(ps) && /@\('testDebugUnitTest'\)/.test(ps) && !/Invoke-Expression|\biex\b|Invoke-WebRequest|\biwr\b|\bcurl\b|DownloadFile|Start-BitsTransfer|Invoke-RestMethod/i.test(ps));
    t.ok('guards: the driver keeps the process handle and never reports a missing exit code as success (a null ExitCode becomes -3)', /\$null = \$p\.Handle/.test(ps) && /-eq \$p\.ExitCode\) \{ -3 \}/.test(ps));
    await fail('a stage exit code of null (the PowerShell quirk) is a failure, never a pass', { stages: [stage('deps', null)] }, 'DEPENDENCY_RESOLUTION_FAILED', 'dependencyResolution');
    await fail('a stage exit code of -3 (no exit code available) is a failure', { stages: [stage('deps', 0), stage('build', -3)] }, 'ANDROID_BUILD_FAILED', 'build');
    t.ok('guards: the driver writes only into C:\\work and C:\\sbx\\out, and tests that the read-only mappings refuse writes', !/Set-Content[^\n]*\$(tool|in)[^\n]*\n/.test(ps.replace(/try \{[^\n]*\} catch[^\n]*/g, '')) && /writeToolchain/.test(ps) && /writeProjectSnapshot/.test(ps));
  } finally { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* temp cleaner */ } }
};

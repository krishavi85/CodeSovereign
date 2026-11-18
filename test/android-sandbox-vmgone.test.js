'use strict';
/* A15 review A3/A4: the host does not read or use anything the VM wrote while a Sandbox may still be running, and VM-written files are read through one handle that must match what was checked.
 * A fake launcher plays the Sandbox: no VM is started. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const APP = path.join(__dirname, '..');
const sbx = require(path.join(APP, 'electron', 'lib', 'android-build', 'sandbox'));
const cache = require(path.join(APP, 'electron', 'lib', 'android-build', 'sandbox-cache'));

const put = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s === undefined ? '' : s); };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
function toolchain(root) {
  put(path.join(root, 'jdk-17', 'release'), 'JAVA_VERSION="17.0.21"\n'); put(path.join(root, 'jdk-17', 'bin', 'java.exe')); put(path.join(root, 'jdk-17', 'bin', 'javac.exe'));
  const sdk = path.join(root, 'sdk'); put(path.join(sdk, 'platform-tools', 'adb.exe')); put(path.join(sdk, 'platforms', 'android-36', 'source.properties'), 'AndroidVersion.ApiLevel=36\n');
  put(path.join(sdk, 'build-tools', '35.0.0', 'source.properties'), 'Pkg.Revision=35.0.0\n'); put(path.join(sdk, 'build-tools', '35.0.0', 'aapt2.exe')); put(path.join(sdk, 'licenses', 'android-sdk-license'), 'abc\n');
  put(path.join(root, 'gradle-8.13', 'lib', 'gradle-launcher-8.13.jar'));
}
const SETTINGS = 'dependencyResolutionManagement {\n  repositories {\n    google()\n    mavenCentral()\n  }\n}\nrootProject.name = "W"\ninclude(":app")\n';
function project(dir) { put(path.join(dir, 'settings.gradle.kts'), SETTINGS); put(path.join(dir, 'build.gradle.kts'), 'plugins { }\n'); put(path.join(dir, 'app', 'build.gradle.kts'), 'plugins { id("com.android.application") }\ndependencies { implementation("androidx.core:core-ktx:1.12.0") }\n'); put(path.join(dir, 'gradle.properties'), 'org.gradle.jvmargs=-Xmx2g\n'); put(path.join(dir, 'app', 'src', 'main', 'A.kt'), 'class A\n'); }
function zip(names, tag) {
  const locals = [], cds = []; let off = 0;
  for (const n of names) { const nb = Buffer.from(n); const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(nb.length, 26); const l = Buffer.concat([lh, nb]); const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(nb.length, 28); cd.writeUInt32LE(off, 42); cds.push(Buffer.concat([cd, nb])); locals.push(l); off += l.length; }
  const cdb = Buffer.concat(cds); const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(names.length, 8); e.writeUInt16LE(names.length, 10); e.writeUInt32LE(cdb.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat(locals.concat([cdb, e, Buffer.alloc(900), Buffer.from(tag || '')]));
}
const TREE = 'debugRuntimeClasspath - x\n+--- androidx.core:core-ktx:1.12.0\n\\--- project :app\n';
const XML = '<?xml version="1.0"?>\n<testsuite name="T" tests="2" skipped="0" failures="0" errors="0">\n</testsuite>\n';
const OK = { hostCanaryVisible: false, hostProjectsFolderVisible: false, hostUserProfileVisible: false, hostToolchainPathVisible: false, writeToolchain: 'refused', writeSdk: 'refused', writeProjectSnapshot: 'refused', deleteInInput: 'refused', dnsResolved: true, tcpConnected: true, gatewayTcp135: true, usersFolderEntries: ['Public', 'WDAGUtilityAccount'], toolchainEntries: ['jdk-17', 'gradle-8.13', 'sdk'], sdkEntries: ['platforms', 'build-tools', 'platform-tools', 'licenses'], excludedPathsVisible: [] };
function mkModules(root) { const body = Buffer.from('x'); put(path.join(root, 'files-2.1', 'a', 'b', '1', crypto.createHash('sha1').update(body).digest('hex'), 'f.jar'), body); put(path.join(root, 'metadata-2.106', 'm.bin'), 'm'); return root; }

/* the fake VM writes everything, then done.json; `after(outDir)` runs when the host polls "is the VM still there" (the VM keeps writing) */
function fakeLauncher(o) {
  o = o || {}; const st = { out: null };
  const fn = async (wsbFile) => {
    const x = fs.readFileSync(wsbFile, 'utf8'); const outDir = /<HostFolder>([^<]*)<\/HostFolder><SandboxFolder>C:\\sbx\\out/.exec(x)[1].replace(/&lt;/g, '<').replace(/&amp;/g, '&'); st.out = outDir;
    put(path.join(outDir, 'controls.json'), JSON.stringify(OK)); put(path.join(outDir, 'deps.out.txt'), TREE); put(path.join(outDir, 'deps.err.txt'), ''); put(path.join(outDir, 'build.err.txt'), '');
    put(path.join(outDir, 'test-results', 'TEST-T.xml'), XML); fs.writeFileSync(path.join(outDir, 'app-debug.apk'), zip(['AndroidManifest.xml', 'classes.dex'], 'first'));
    if (o.modules) o.modules(path.join(outDir, 'modules-2'));
    put(path.join(outDir, 'status.json'), JSON.stringify({ started: 'x', finished: 'y', stages: [{ name: 'deps', exit: 0, timedOut: false, seconds: 3 }, { name: 'build', exit: 0, timedOut: false, seconds: 3 }, { name: 'tests', exit: 0, timedOut: false, seconds: 3 }] }));
    put(path.join(outDir, 'done.json'), '{"done":true}'); return { stop: async () => { } };
  };
  fn.state = st; return fn;
}

module.exports = async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'andr-vmgone-')); let n = 0; const dir = () => { const d = path.join(base, 'c' + (++n)); fs.mkdirSync(d, { recursive: true }); return d; };
  try {
    const mk = (o, extra) => { const lab = dir(), tc = dir(); toolchain(tc); const launch = fakeLauncher(o); const b = sbx.createSandboxBuilder(Object.assign({ lab, toolchainRoot: tc, launch, sleep: async () => { }, pollMs: 0, timeoutMs: 200, hostUserName: 'hostuser', provenance: { kind: 'test' }, vmExitTimeoutMs: 2000 }, extra || {})); return { b, lab, launch }; };
    const proj = () => { const p = dir(); project(p); return p; };
    const ledger = (lab) => fs.readFileSync(path.join(lab, 'execution-ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

    // ---------------- A3: the host waits for the VM to be gone, and refuses to use output while it is not ----------------
    { let polls = 0; const { b, lab, launch } = mk({}, { vmAlive: () => { polls++; return true; } }); const r = await b.run({ projectDir: proj(), offline: false }); const L = ledger(lab);
      t.ok('A3: a Sandbox that is still running after done.json is SANDBOX_STILL_RUNNING: the run is not used, no APK is kept, nothing it wrote is reported', r.status === 'failed' && r.reason === 'SANDBOX_STILL_RUNNING' && !r.report.apk && polls >= 3 && fs.readdirSync(path.join(lab, 'jobs', r.runId, 'result')).length === 0);
      t.ok('A3: the ledger records vm_still_running (and the chain is valid); no "finished ok" entry exists for the run', L[L.length - 1].outcome === 'vm_still_running' && L[L.length - 1].runId === r.runId && sbx.ledgerVerify(path.join(lab, 'execution-ledger.jsonl')).ok);
      t.ok('A3: the host did not touch the output folder while the VM was alive (nothing cleaned, no results parsed)', fs.existsSync(path.join(launch.state.out, 'app-debug.apk')) && r.report.controls === undefined && r.report.hostObserved === undefined); }
    { let polls = 0; let rewrites = 0; const out = { dir: null };
      const { b, launch } = mk({}, { vmAlive: () => { polls++; if (launch.state.out && polls <= 3) { fs.writeFileSync(path.join(launch.state.out, 'app-debug.apk'), zip(['AndroidManifest.xml', 'classes.dex'], 'FINAL-' + polls)); rewrites++; } return polls <= 3; } });
      const r = await b.run({ projectDir: proj(), offline: false }); const apk = fs.readFileSync(path.join(path.dirname(launch.state.out), 'result', 'app-debug.apk'));
      t.ok('A3: a VM that keeps writing after done.json for a few seconds and then exits: the host waits, and the result is what the VM LEFT (the final bytes), not what was there at done.json', r.status === 'passed' && rewrites === 3 && apk.toString('latin1').endsWith('FINAL-3') && r.report.apk.sha256 === sha256(apk)); }
    { const { b, lab } = mk({}, { vmAlive: () => false }); const r = await b.run({ projectDir: proj(), offline: false }); t.ok('A3: with no Sandbox left the run proceeds as before (passed)', r.status === 'passed' && ledger(lab)[1].outcome === 'ok'); }
    { const { b, lab } = mk({ modules: (d) => mkModules(d) }, { vmAlive: () => true }); const r = await b.prepareCache({});
      t.ok('A3: cache preparation with a Sandbox still running keeps NOTHING (SANDBOX_STILL_RUNNING) and records vm_still_running', r.status === 'failed' && r.reason === 'SANDBOX_STILL_RUNNING' && cache.summary(lab).present === false && ledger(lab).some((e) => e.event === 'cache_prepare_finished' && e.outcome === 'vm_still_running')); }
    { const lab = dir(), tc = dir(); toolchain(tc); const launch = fakeLauncher({}); const b = sbx.createSandboxBuilder({ lab, toolchainRoot: tc, launch, sleep: async () => { }, pollMs: 0, timeoutMs: 200, provenance: { kind: 'test' } }); const r = await b.run({ projectDir: proj(), offline: false });
      t.ok('A3: with a custom launcher and no explicit check the default is "no Sandbox", so tests and tools that inject a launcher are unaffected', r.status === 'passed'); }
    t.ok('A3: the process-name filter keeps WindowsSandbox*, WindowsSandboxRemoteSession and vmmemWindowsSandbox and ignores everything else, including look-alikes and junk lines', sbx.sandboxProcessNames('"WindowsSandbox.exe","1","Console","1","1 K"\n"WindowsSandboxRemoteSession.exe","2"\n"vmmemWindowsSandbox","3"\n"explorer.exe","4"\n"notWindowsSandbox.exe","5"\n"WindowsSandboxFake.txt","6"\ngarbage\n\n').join() === 'WindowsSandbox.exe,WindowsSandboxRemoteSession.exe,vmmemWindowsSandbox');

    // ---------------- A4: one handle, identity must match ----------------
    { const f = path.join(dir(), 'a.txt'); fs.writeFileSync(f, 'hello world'); t.ok('A4: a regular file within the cap is read through one handle', sbx.safeReadFile(f, 100).toString() === 'hello world'); t.ok('A4: a file over the cap is refused without reading it', sbx.safeReadFile(f, 5) === null);
      t.ok('A4: a missing file and a folder are refused', sbx.safeReadFile(path.join(dir(), 'nope'), 100) === null && sbx.safeReadFile(dir(), 100) === null); }
    { const d = dir(); const f = path.join(d, 'a.bin'); fs.writeFileSync(f, 'original'); const other = path.join(d, 'other.bin'); fs.writeFileSync(other, 'a different file with other content');
      const r = sbx.safeReadFile(f, 100, { afterCheck: () => { fs.rmSync(f, { force: true }); fs.renameSync(other, f); } });
      t.ok('A4: a file swapped for another file between the check and the open (different identity) is refused, not read', r === null); }
    { const d = dir(); const f = path.join(d, 'a.bin'); fs.writeFileSync(f, 'original'); const r = sbx.safeReadFile(f, 100, { afterCheck: () => { fs.writeFileSync(f, 'appended-more'); } });
      t.ok('A4: a file that grows between the check and the open (size differs) is refused', r === null); }
    { const d = dir(); const f = path.join(d, 'l.bin'); const target = path.join(d, 't.bin'); fs.writeFileSync(target, 'secret host data'); let linked = true; try { fs.symlinkSync(target, f, 'file'); } catch (_) { linked = false; }
      if (linked) t.ok('A4: a symbolic link is refused (never followed)', sbx.safeReadFile(f, 100) === null); else t.ok('A4: link creation is not permitted here (skipped)', true); }
    // the APK read itself: swapped between check and open -> not accepted
    { let outDir = null; const lab = dir(), tc = dir(); toolchain(tc); const launch = fakeLauncher({}); const wrapped = async (w) => { const h = await launch(w); outDir = launch.state.out; return h; };
      const b = sbx.createSandboxBuilder({ lab, toolchainRoot: tc, launch: wrapped, sleep: async () => { }, pollMs: 0, timeoutMs: 200, provenance: { kind: 'test' }, vmAlive: () => false, readHooks: { afterCheck: () => { const apk = path.join(outDir, 'app-debug.apk'); const other = path.join(outDir, 'swap.tmp'); fs.writeFileSync(other, zip(['AndroidManifest.xml', 'classes.dex'], 'SWAPPED-AFTER-THE-CHECK')); fs.rmSync(apk, { force: true }); fs.renameSync(other, apk); } } });
      const r = await b.run({ projectDir: proj(), offline: false });
      t.ok('A4: an APK swapped for another file between the check and the read is NOT accepted (apk stage fails, no result file is kept)', r.status === 'failed' && r.failedStage === 'apkInspection' && !r.report.apk); }
  } finally { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* temp */ } }
};

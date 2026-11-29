'use strict';
/* A15 review A5, second part: a saved "last result" that claims a Windows Sandbox run is shown only when the host-owned execution ledger backs it. A real ledger is produced by a real
 * builder with a fake launcher (no VM); records are then forged in several valid-looking ways. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const APP = path.join(__dirname, '..');
const sbx = require(path.join(APP, 'electron', 'lib', 'android-build', 'sandbox'));
const { createBuildSession } = require(path.join(APP, 'electron', 'lib', 'android-build', 'session'));

const put = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s === undefined ? '' : s); };
function toolchain(root) {
  put(path.join(root, 'jdk-17', 'release'), 'JAVA_VERSION="17.0.21"\n'); put(path.join(root, 'jdk-17', 'bin', 'java.exe')); put(path.join(root, 'jdk-17', 'bin', 'javac.exe'));
  const sdk = path.join(root, 'sdk'); put(path.join(sdk, 'platform-tools', 'adb.exe')); put(path.join(sdk, 'platforms', 'android-36', 'source.properties'), 'AndroidVersion.ApiLevel=36\n');
  put(path.join(sdk, 'build-tools', '35.0.0', 'source.properties'), 'Pkg.Revision=35.0.0\n'); put(path.join(sdk, 'build-tools', '35.0.0', 'aapt2.exe')); put(path.join(sdk, 'licenses', 'android-sdk-license'), 'abc\n');
  put(path.join(root, 'gradle-8.13', 'lib', 'gradle-launcher-8.13.jar'));
}
const SETTINGS = 'dependencyResolutionManagement {\n  repositories {\n    google()\n    mavenCentral()\n  }\n}\nrootProject.name = "W"\ninclude(":app")\n';
function project(dir) { put(path.join(dir, 'settings.gradle.kts'), SETTINGS); put(path.join(dir, 'build.gradle.kts'), 'plugins { }\n'); put(path.join(dir, 'app', 'build.gradle.kts'), 'plugins { id("com.android.application") }\ndependencies { implementation("androidx.core:core-ktx:1.12.0") }\n'); put(path.join(dir, 'gradle.properties'), 'org.gradle.jvmargs=-Xmx2g\n'); put(path.join(dir, 'app', 'src', 'main', 'A.kt'), 'class A\n'); }
function zip(names) {
  const locals = [], cds = []; let off = 0;
  for (const n of names) { const nb = Buffer.from(n); const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(nb.length, 26); const l = Buffer.concat([lh, nb]); const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(nb.length, 28); cd.writeUInt32LE(off, 42); cds.push(Buffer.concat([cd, nb])); locals.push(l); off += l.length; }
  const cdb = Buffer.concat(cds); const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(names.length, 8); e.writeUInt16LE(names.length, 10); e.writeUInt32LE(cdb.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat(locals.concat([cdb, e, Buffer.alloc(900)]));
}
const TREE = 'debugRuntimeClasspath - x\n+--- androidx.core:core-ktx:1.12.0\n\\--- project :app\n';
const XML = '<?xml version="1.0"?>\n<testsuite name="T" tests="2" skipped="0" failures="0" errors="0">\n</testsuite>\n';
const OK = { hostCanaryVisible: false, hostProjectsFolderVisible: false, hostUserProfileVisible: false, hostToolchainPathVisible: false, writeToolchain: 'refused', writeSdk: 'refused', writeProjectSnapshot: 'refused', deleteInInput: 'refused', dnsResolved: true, tcpConnected: true, gatewayTcp135: true, usersFolderEntries: ['Public', 'WDAGUtilityAccount'], toolchainEntries: ['jdk-17', 'gradle-8.13', 'sdk'], sdkEntries: ['platforms', 'build-tools', 'platform-tools', 'licenses'], excludedPathsVisible: [] };
function fakeLauncher(o) {
  o = o || {};
  return async (wsbFile) => {
    const x = fs.readFileSync(wsbFile, 'utf8'); const outDir = /<HostFolder>([^<]*)<\/HostFolder><SandboxFolder>C:\\sbx\\out/.exec(x)[1].replace(/&lt;/g, '<').replace(/&amp;/g, '&');
    put(path.join(outDir, 'controls.json'), JSON.stringify(OK)); put(path.join(outDir, 'deps.out.txt'), TREE); put(path.join(outDir, 'deps.err.txt'), ''); put(path.join(outDir, 'build.err.txt'), '');
    put(path.join(outDir, 'test-results', 'TEST-T.xml'), XML); fs.writeFileSync(path.join(outDir, 'app-debug.apk'), zip(['AndroidManifest.xml', 'classes.dex']));
    put(path.join(outDir, 'status.json'), JSON.stringify({ started: 'x', finished: 'y', stages: [{ name: 'deps', exit: 0, timedOut: false, seconds: 3 }, { name: 'build', exit: o.buildFails ? 1 : 0, timedOut: false, seconds: 3 }, { name: 'tests', exit: 0, timedOut: false, seconds: 3 }] }));
    put(path.join(outDir, 'done.json'), '{"done":true}'); return { stop: async () => { } };
  };
}

module.exports = async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'andr-rec-')); let n = 0; const dir = () => { const d = path.join(base, 'c' + (++n)); fs.mkdirSync(d, { recursive: true }); return d; };
  try {
    // a real ledger from real runs: run 1 passed (network on), run 2 failed (build exit 1)
    const lab = dir(), tc = dir(); toolchain(tc); const lf = path.join(lab, 'execution-ledger.jsonl'); const mkb = (o) => sbx.createSandboxBuilder({ lab, toolchainRoot: tc, launch: fakeLauncher(o), sleep: async () => { }, pollMs: 0, timeoutMs: 200, hostUserName: 'hostuser', provenance: { kind: 'test' } });
    const pj = dir(); project(pj);
    const r1 = await mkb({}).run({ projectDir: pj, offline: false }); const r2 = await mkb({ buildFails: true }).run({ projectDir: pj, offline: false });
    // the record a session would have saved for run 1 (same facts the session keeps)
    const rec = (r, over) => Object.assign({ state: 'finished', runId: 'run_1', kind: 'build', project: path.basename(pj), isolation: 'windows-sandbox', network: r.networking, result: { status: r.status }, summary: { apk: r.report.apk ? { sha256: r.report.apk.sha256, bytes: r.report.apk.bytes } : null, sandbox: { ledger: { startedSeq: r.ledger.startedSeq, finishedSeq: r.ledger.finishedSeq, verified: true } } } }, over || {});
    const good = rec(r1);
    t.ok('setup: the real ledger has the two runs and verifies', r1.status === 'passed' && r2.status === 'failed' && sbx.ledgerVerify(lf).ok);
    t.ok('ledger confirm: a record that matches the ledger (entries, outcome, network, APK hash) is confirmed', sbx.confirmSandboxRecord(lf, good) === true);
    t.ok('ledger confirm: a genuine failed run is confirmed as failed', sbx.confirmSandboxRecord(lf, rec(r2)) === true);
    const clone = (o) => JSON.parse(JSON.stringify(o));
    const cases = [
      ['fabricated: the sequence numbers point at nothing', (g) => { g.summary.sandbox.ledger = { startedSeq: 900, finishedSeq: 901, verified: true }; }],
      ['fabricated: a "passed" claim over a run the ledger says failed', (g) => { g.summary.sandbox.ledger = { startedSeq: r2.ledger.startedSeq, finishedSeq: r2.ledger.finishedSeq, verified: true }; }],
      ['fabricated: a "failed" claim over a run the ledger says passed', (g) => { g.result.status = 'failed'; }],
      ['fabricated: the start and finish of two different runs mixed', (g) => { g.summary.sandbox.ledger = { startedSeq: r1.ledger.startedSeq, finishedSeq: r2.ledger.finishedSeq, verified: true }; }],
      ['fabricated: finish before start', (g) => { g.summary.sandbox.ledger = { startedSeq: r1.ledger.finishedSeq, finishedSeq: r1.ledger.startedSeq, verified: true }; }],
      ['fabricated: the network claim ("off") against a run the ledger says had the network on', (g) => { g.network = 'off'; }],
      ['fabricated: an APK hash that is not the ledger\'s', (g) => { g.summary.apk.sha256 = 'a'.repeat(64); }],
      ['fabricated: a passed build with no APK hash at all', (g) => { g.summary.apk = null; }],
      ['fabricated: no ledger numbers at all (only a claim)', (g) => { g.summary.sandbox = { networkOff: true }; }],
      ['fabricated: ledger numbers that are not integers', (g) => { g.summary.sandbox.ledger = { startedSeq: '0', finishedSeq: '1', verified: true }; }],
      ['fabricated: a record for ANOTHER project built from the ledger entries of another project', (g) => { g.project = 'SomeOtherProject'; }],
      ['fabricated: a cache-preparation claim over a build run', (g) => { g.kind = 'cache-prepare'; }]
    ];
    for (const [name, fn] of cases) { const g = clone(good); fn(g); t.ok('ledger confirm: ' + name + ' is refused', sbx.confirmSandboxRecord(lf, g) === false); }
    t.ok('ledger confirm: a missing ledger file refuses the record', sbx.confirmSandboxRecord(path.join(lab, 'nope.jsonl'), good) === false);
    { const bad = path.join(dir(), 'l.jsonl'); fs.copyFileSync(lf, bad); const lines = fs.readFileSync(bad, 'utf8').split('\n'); const e = JSON.parse(lines[1]); e.outcome = 'boundary_violation'; lines[1] = JSON.stringify(e); fs.writeFileSync(bad, lines.join('\n'));
      t.ok('ledger confirm: a ledger whose hash chain is broken confirms nothing (even a record that matches it)', sbx.confirmSandboxRecord(bad, good) === false); }

    // through the session: the card shows only confirmed Sandbox records
    const store = dir(); const root = dir(); project(root);
    const key = crypto.createHash('sha256').update(path.resolve(root).toLowerCase()).digest('hex').slice(0, 32);
    const session = (over) => createBuildSession(Object.assign({ lastStoreDir: store, getRoot: () => root, ledgerFile: lf, sandboxBuilder: () => ({}), builder: () => ({}) }, over || {}));
    const save = (o) => put(path.join(store, key + '.json'), JSON.stringify(Object.assign({}, o, { projectKey: key })));
    save(good); { const st = session().status(); t.ok('session: a Sandbox record backed by the ledger is shown (marked previous, saved by this computer)', st.state === 'finished' && st.previous === true && st.savedByThisComputer === true && st.result.status === 'passed'); }
    { const g = clone(good); g.summary.apk.sha256 = 'b'.repeat(64); save(g); t.ok('session: the same record with an APK hash the ledger does not have is NOT shown (the card stays idle)', session().status().state === 'idle'); }
    { const g = clone(good); g.summary.sandbox.ledger = { startedSeq: 70, finishedSeq: 71, verified: true }; save(g); t.ok('session: a fully plausible record (stages, host-observed ok, network off) whose ledger numbers match nothing is NOT shown', session().status().state === 'idle'); }
    { save(Object.assign(clone(good), { isolation: 'none', network: null, summary: { apk: { sha256: 'c'.repeat(64) } } })); t.ok('session: a LOCAL (non-Sandbox) record makes no Sandbox claim and is not subject to the ledger check (it keeps the NOT-isolated label)', session().status().state === 'finished'); }
    { save(good); const s2 = createBuildSession({ lastStoreDir: store, getRoot: () => root, ledgerFile: path.join(lab, 'gone.jsonl'), sandboxBuilder: () => ({}), builder: () => ({}) }); t.ok('session: with no ledger on disk a Sandbox record is not shown', s2.status().state === 'idle'); }
  } finally { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* temp */ } }
};

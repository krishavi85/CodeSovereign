'use strict';
/* A15: ledger provenance (which CodeSovereign process started the Sandbox, with what configuration) and the signing-fixture rejections the A15 tests did not yet cover.
 * A fake launcher plays the Sandbox: no VM is started. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const APP = path.join(__dirname, '..');
const LIB = path.join(APP, 'electron', 'lib', 'android-build');
const sbx = require(path.join(LIB, 'sandbox'));
const cache = require(path.join(LIB, 'sandbox-cache'));
const prov = require(path.join(LIB, 'provenance'));
const signing = require(path.join(LIB, 'signing'));

const put = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s === undefined ? '' : s); };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');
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
function mkModules(root) {
  const body = Buffer.from('core-ktx jar bytes'); put(path.join(root, 'files-2.1', 'androidx.core', 'core-ktx', '1.12.0', sha1(body), 'core-ktx-1.12.0.aar'), body);
  put(path.join(root, 'metadata-2.106', 'module-metadata.bin'), 'meta'); return root;
}
const TREE = 'debugRuntimeClasspath - x\n+--- androidx.core:core-ktx:1.12.0\n\\--- project :app\n';
const XML = '<?xml version="1.0"?>\n<testsuite name="T" tests="2" skipped="0" failures="0" errors="0">\n</testsuite>\n';
const ON = { hostCanaryVisible: false, hostProjectsFolderVisible: false, hostUserProfileVisible: false, hostToolchainPathVisible: false, writeToolchain: 'refused', writeSdk: 'refused', writeProjectSnapshot: 'refused', deleteInInput: 'refused', dnsResolved: true, tcpConnected: true, gatewayTcp135: true, usersFolderEntries: ['Public', 'WDAGUtilityAccount'], toolchainEntries: ['jdk-17', 'gradle-8.13', 'sdk'], sdkEntries: ['platforms', 'build-tools', 'platform-tools', 'licenses'], excludedPathsVisible: [] };
const OFF = Object.assign({}, ON, { dnsResolved: false, tcpConnected: false, gatewayTcp135: false, writeCache: 'refused', hostCachePathVisible: false, offline: true });
function fakeLauncher(o) {
  o = o || {};
  return async (wsbFile) => {
    const x = fs.readFileSync(wsbFile, 'utf8'); const outDir = /<HostFolder>([^<]*)<\/HostFolder><SandboxFolder>C:\\sbx\\out/.exec(x)[1].replace(/&lt;/g, '<').replace(/&amp;/g, '&');
    put(path.join(outDir, 'controls.json'), JSON.stringify(o.offline ? OFF : ON)); put(path.join(outDir, 'deps.out.txt'), TREE); put(path.join(outDir, 'deps.err.txt'), ''); put(path.join(outDir, 'build.err.txt'), '');
    put(path.join(outDir, 'test-results', 'TEST-T.xml'), XML); fs.writeFileSync(path.join(outDir, 'app-debug.apk'), zip(['AndroidManifest.xml', 'classes.dex']));
    if (o.modules) o.modules(path.join(outDir, 'modules-2'));
    put(path.join(outDir, 'status.json'), JSON.stringify({ started: 'x', finished: 'y', stages: [{ name: 'deps', exit: 0, timedOut: false, seconds: 3 }, { name: 'build', exit: 0, timedOut: false, seconds: 3 }, { name: 'tests', exit: 0, timedOut: false, seconds: 3 }] }));
    put(path.join(outDir, 'done.json'), '{"done":true}'); return { stop: async () => { } };
  };
}

module.exports = async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'andr-prov-')); let n = 0; const dir = () => { const d = path.join(base, 'c' + (++n)); fs.mkdirSync(d, { recursive: true }); return d; };
  try {
    const mk = (o, extra) => { const lab = dir(), tc = dir(); toolchain(tc); const b = sbx.createSandboxBuilder(Object.assign({ lab, toolchainRoot: tc, launch: fakeLauncher(o), sleep: async () => { }, pollMs: 0, timeoutMs: 200, hostUserName: 'hostuser' }, extra || {})); return { b, lab }; };
    const proj = () => { const p = dir(); project(p); return p; };
    const ledger = (lab) => fs.readFileSync(path.join(lab, 'execution-ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

    // ---------------- the provenance module ----------------
    const exe = path.join(dir(), 'CodeSovereign.exe'); fs.writeFileSync(exe, 'pretend executable bytes');
    const res = dir(); fs.writeFileSync(path.join(res, 'app.asar'), 'pretend archive bytes');
    const cli = prov.collect({ process: { versions: { node: '24.0.0' }, execPath: exe, platform: 'win32', arch: 'x64', argv: [exe, path.join(APP, 'scripts', 'android', 'sandbox', 'offline-live.js')] } });
    t.ok('provenance: a plain node process is "cli-node", carries the executable hash, the entry script (relative, hashed), the app version and the source commit', cli.kind === 'cli-node' && cli.executable.sha256 === sha256('pretend executable bytes') && cli.entryScript && cli.entryScript.name === 'scripts/android/sandbox/offline-live.js' && /^[0-9a-f]{64}$/.test(cli.entryScript.sha256) && cli.appVersion === JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).version && (cli.source === null || /^[0-9a-f]{40}$/.test(cli.source.commit)) && cli.electronVersion === null);
    const dev = prov.collect({ process: { versions: { node: '24.0.0', electron: '43.6.0' }, defaultApp: true, execPath: exe, platform: 'win32', arch: 'x64', argv: [exe, '.'] } });
    t.ok('provenance: `electron .` is "electron-dev" (an unpacked source checkout), not the packaged app', dev.kind === 'electron-dev' && dev.electronVersion === '43.6.0' && dev.asar === undefined);
    const pk = prov.collect({ process: { versions: { node: '24.0.0', electron: '43.6.0' }, execPath: exe, resourcesPath: res, platform: 'win32', arch: 'x64', argv: [exe] } });
    t.ok('provenance: an Electron process without defaultApp is "packaged-electron": executable hash plus the app.asar hash, no git source', pk.kind === 'packaged-electron' && pk.executable.sha256 === sha256('pretend executable bytes') && pk.asar.sha256 === sha256('pretend archive bytes') && pk.source === null);
    t.ok('provenance: the three kinds are different from one another', new Set([cli.kind, dev.kind, pk.kind]).size === 3);
    t.ok('provenance: no absolute path, user name or temp folder appears in what is recorded', !JSON.stringify([cli, dev, pk]).includes(base) && !/[A-Za-z]:\\/.test(JSON.stringify([cli, dev, pk])));
    t.ok('provenance: a missing executable or a bad process object never throws (safeCollect): the entry says error or has null hashes', (() => { const a = prov.safeCollect({ process: { versions: {}, execPath: path.join(base, 'nope.exe'), argv: [] } }); const b = prov.safeCollect({ process: null, appRoot: 5 }); return a.executable.sha256 === null && (b.error !== undefined || b.kind !== undefined); })());
    { const g = dir(); const gd = path.join(g, 'main', '.git'); put(path.join(gd, 'HEAD'), 'ref: refs/heads/feat/x\n'); put(path.join(gd, 'refs', 'heads', 'feat', 'x'), 'a'.repeat(40) + '\n');
      const w = path.join(g, 'wt'); fs.mkdirSync(w); const wd = path.join(gd, 'worktrees', 'wt'); put(path.join(wd, 'HEAD'), 'ref: refs/heads/feat/y\n'); put(path.join(wd, 'commondir'), '../..\n'); put(path.join(gd, 'refs', 'heads', 'feat', 'y'), 'b'.repeat(40) + '\n'); put(path.join(w, '.git'), 'gitdir: ' + wd + '\n');
      const d = dir(); put(path.join(d, '.git', 'HEAD'), 'c'.repeat(40) + '\n'); const p2 = dir(); put(path.join(p2, '.git', 'HEAD'), 'ref: refs/heads/main\n'); put(path.join(p2, '.git', 'packed-refs'), '# pack\n' + 'd'.repeat(40) + ' refs/heads/main\n');
      t.ok('git revision: a normal checkout, a linked worktree (the .git file + commondir), a detached HEAD and a packed ref are all read without running git', prov.gitRevision(path.join(g, 'main')).commit === 'a'.repeat(40) && prov.gitRevision(w).commit === 'b'.repeat(40) && prov.gitRevision(w).branch === 'feat/y' && prov.gitRevision(d).commit === 'c'.repeat(40) && prov.gitRevision(p2).commit === 'd'.repeat(40));
      t.ok('git revision: no repository, an unreadable HEAD or a ref that points nowhere give null (never a made-up value)', prov.gitRevision(dir()) === null && (() => { const q = dir(); put(path.join(q, '.git', 'HEAD'), 'garbage'); const r = dir(); put(path.join(r, '.git', 'HEAD'), 'ref: refs/heads/none\n'); return prov.gitRevision(q) === null && prov.gitRevision(r) === null; })()); }

    // ---------------- the ledger ----------------
    const P1 = { kind: 'cli-node', appVersion: '9.9.9', executable: { name: 'node.exe', sha256: 'e'.repeat(64) }, source: { commit: 'f'.repeat(40), branch: 'x' } };
    const P2 = { kind: 'packaged-electron', appVersion: '9.9.9', executable: { name: 'CodeSovereign.exe', sha256: '1'.repeat(64) }, asar: { sha256: '2'.repeat(64) }, source: null };
    { const { b, lab } = mk({}, { provenance: P1 }); const r = await b.run({ projectDir: proj(), offline: false }); const L = ledger(lab);
      t.ok('ledger (online build): the start entry records the provenance and a build configuration with network Enable, no --offline, debug only, no reproducibility mode', r.status === 'passed' && L[0].provenance.kind === 'cli-node' && L[0].provenance.executable.sha256 === 'e'.repeat(64) && L[0].buildConfig.networking === 'Enable' && L[0].buildConfig.offline === false && L[0].buildConfig.reproducibilityMode === false && L[0].buildConfig.variant === 'debug' && L[0].buildConfig.gradleFlags.indexOf('--offline') < 0 && L[0].buildConfig.gradleCommands.length === 3);
      t.ok('ledger: the entry still carries the toolchain manifest, the driver hash, the project record and the toolchain fingerprint next to the provenance', L[0].toolchain.matrix && /^[0-9a-f]{64}$/.test(L[0].driverSha256) && L[0].project.treeSha256 && /:\d+$/.test(L[0].hostObservedBefore.toolchainFingerprint)); }
    { const { b, lab } = mk({ offline: true }, { provenance: P2 }); cache.commit(lab, mkModules(path.join(dir(), 'm')), { templateSha256: 'tpl' }); const r = await b.run({ projectDir: proj(), offline: true, repro: true }); const L = ledger(lab); const cs = cache.summary(lab);
      t.ok('ledger (offline, reproducibility mode, packaged executor): provenance is "packaged-electron" with the archive hash; network Disable, --offline, reproducibilityMode true; the dependency-cache fingerprint and the signing fixture are recorded beside it',
        r.status === 'failed' || r.status === 'passed' ? L[0].provenance.kind === 'packaged-electron' && L[0].provenance.asar.sha256 === '2'.repeat(64) && L[0].buildConfig.networking === 'Disable' && L[0].buildConfig.offline === true && L[0].buildConfig.reproducibilityMode === true && L[0].buildConfig.gradleFlags.indexOf('--offline') >= 0 && L[0].offlineCache.treeSha256 === cs.treeSha256 && L[0].signingFixture && L[0].signingFixture.id === signing.loadFixture().id : false); }
    { const { b, lab } = mk({ modules: (d) => mkModules(d) }, { provenance: P1 }); await b.prepareCache({}); const L = ledger(lab);
      t.ok('ledger (cache preparation): the start entry has the provenance and a build configuration that says network Enable', L[0].event === 'cache_prepare_started' && L[0].provenance.kind === 'cli-node' && L[0].buildConfig.networking === 'Enable' && L[0].buildConfig.reproducibilityMode === false); }
    { let calls = 0; const { b, lab } = mk({}, { provenance: () => { calls++; return P1; } }); await b.run({ projectDir: proj(), offline: false }); await b.run({ projectDir: proj(), offline: false });
      t.ok('ledger: provenance is collected once per builder (the executable is hashed once), and both runs record the same value', calls === 1 && ledger(lab).filter((e) => e.event === 'started').every((e) => e.provenance.kind === 'cli-node')); }
    { const { b, lab } = mk({}, { provenance: () => { throw new Error('boom'); } }); const r = await b.run({ projectDir: proj(), offline: false }); const L = ledger(lab);
      t.ok('ledger: if provenance cannot be collected the build still runs and the entry says so (provenance.error), the chain stays valid', r.status === 'passed' && L[0].provenance.error && sbx.ledgerVerify(path.join(lab, 'execution-ledger.jsonl')).ok); }
    { const { b, lab } = mk({}, { provenance: P1 }); await b.run({ projectDir: proj(), offline: false }); const f = path.join(lab, 'execution-ledger.jsonl'); const lines = fs.readFileSync(f, 'utf8').split('\n'); const e = JSON.parse(lines[0]); e.provenance.executable.sha256 = '0'.repeat(64); lines[0] = JSON.stringify(e); fs.writeFileSync(f, lines.join('\n'));
      t.ok('ledger tampering: changing the recorded executable hash (or provenance kind) in the start entry breaks the hash chain', sbx.ledgerVerify(f).ok === false); }
    { const { b, lab } = mk({}, { provenance: P1 }); await b.run({ projectDir: proj(), offline: false }); const f = path.join(lab, 'execution-ledger.jsonl'); const lines = fs.readFileSync(f, 'utf8').split('\n'); const e = JSON.parse(lines[0]); e.buildConfig.networking = 'Disable'; lines[0] = JSON.stringify(e); fs.writeFileSync(f, lines.join('\n'));
      t.ok('ledger tampering: rewriting the recorded network setting of the build configuration also breaks the chain', sbx.ledgerVerify(f).ok === false); }
    { const real = (() => { const { b, lab } = mk({}); return { b, lab }; })(); await real.b.run({ projectDir: proj(), offline: false }); const e = ledger(real.lab)[0];
      t.ok('ledger (default provenance): a real run records this process, its executable SHA-256 and the app version', e.provenance.kind === 'cli-node' && /^[0-9a-f]{64}$/.test(e.provenance.executable.sha256) && e.provenance.appVersion === JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).version); }

    // ---------------- signing fixture: rejections not covered before ----------------
    const copyFx = () => { const d = dir(); for (const f of fs.readdirSync(signing.FIXTURE_DIR)) fs.copyFileSync(path.join(signing.FIXTURE_DIR, f), path.join(d, f)); return d; };
    { const d = copyFx(); const cer = fs.readFileSync(path.join(__dirname, 'fixtures', 'expired-test.cer')); fs.writeFileSync(path.join(d, 'repro-debug.cer'), cer); const m = JSON.parse(fs.readFileSync(path.join(d, 'fixture.json'), 'utf8')); m.certSha256 = sha256(cer); fs.writeFileSync(path.join(d, 'fixture.json'), JSON.stringify(m));
      t.ok('fixture: a certificate that is internally consistent but EXPIRED is refused (SIGNING_FIXTURE_EXPIRED)', signing.loadFixture(d).reason === 'SIGNING_FIXTURE_EXPIRED'); }
    { const d = copyFx(); fs.writeFileSync(path.join(d, 'repro-debug.cer'), 'not a certificate'); const m = JSON.parse(fs.readFileSync(path.join(d, 'fixture.json'), 'utf8')); m.certSha256 = sha256('not a certificate'); fs.writeFileSync(path.join(d, 'fixture.json'), JSON.stringify(m));
      t.ok('fixture: a "certificate" that does not parse is refused (SIGNING_FIXTURE_INVALID)', signing.loadFixture(d).reason === 'SIGNING_FIXTURE_INVALID'); }
    { const d = copyFx(); const m = JSON.parse(fs.readFileSync(path.join(d, 'fixture.json'), 'utf8')); m.keystoreFile = '..\\evil.keystore'; fs.writeFileSync(path.join(d, 'fixture.json'), JSON.stringify(m));
      t.ok('fixture: a keystore file name with a path in it (traversal) is refused', signing.loadFixture(d).reason === 'SIGNING_FIXTURE_INVALID'); }
    { const d = copyFx(); fs.rmSync(path.join(d, 'repro-debug.keystore')); fs.mkdirSync(path.join(d, 'repro-debug.keystore'));
      t.ok('fixture: a folder where the keystore file should be is refused', signing.loadFixture(d).ok === false); }
    { const d = copyFx(); const m = JSON.parse(fs.readFileSync(path.join(d, 'fixture.json'), 'utf8')); delete m.neverForRelease; fs.writeFileSync(path.join(d, 'fixture.json'), JSON.stringify(m));
      t.ok('fixture: a manifest without neverForRelease is refused', signing.loadFixture(d).reason === 'SIGNING_FIXTURE_INVALID'); }
    { const { b, launch } = (() => { const lab = dir(), tc = dir(); toolchain(tc); let launched = 0; const lb = sbx.createSandboxBuilder({ lab, toolchainRoot: tc, launch: async () => { launched++; throw new Error('must not start'); }, sleep: async () => { }, pollMs: 0, timeoutMs: 200 }); return { b: lb, launch: () => launched }; })();
      const d = copyFx(); const m = JSON.parse(fs.readFileSync(path.join(d, 'fixture.json'), 'utf8')); m.debugOnly = false; fs.writeFileSync(path.join(d, 'fixture.json'), JSON.stringify(m));
      const r = await b.run({ projectDir: proj(), repro: true, signingFixtureDir: d }); t.ok('fixture: a fixture that says it is not debug-only never reaches a Sandbox launch (blocked, nothing started)', r.status === 'blocked' && launch() === 0); }
  } finally { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* temp */ } }
};

'use strict';
/* A14: the offline dependency cache and the networking-disabled Sandbox build. A fake launcher plays the Sandbox: no VM is started, nothing is downloaded. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const APP = path.join(__dirname, '..');
const sbx = require(path.join(APP, 'electron', 'lib', 'android-build', 'sandbox'));
const cache = require(path.join(APP, 'electron', 'lib', 'android-build', 'sandbox-cache'));
const policy = require(path.join(APP, 'electron', 'lib', 'android-build', 'policy'));

const put = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s === undefined ? '' : s); };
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
const TREE = 'debugRuntimeClasspath - x\n+--- androidx.core:core-ktx:1.12.0\n\\--- project :app\n';
const XML = '<?xml version="1.0"?>\n<testsuite name="T" tests="2" skipped="0" failures="0" errors="0">\n</testsuite>\n';
const ONLINE_C = { hostCanaryVisible: false, hostProjectsFolderVisible: false, hostUserProfileVisible: false, hostToolchainPathVisible: false, writeToolchain: 'refused', writeSdk: 'refused', writeProjectSnapshot: 'refused', deleteInInput: 'refused', dnsResolved: true, tcpConnected: true, gatewayTcp135: true, usersFolderEntries: ['Public', 'WDAGUtilityAccount'], toolchainEntries: ['jdk-17', 'gradle-8.13', 'sdk'], sdkEntries: ['platforms', 'build-tools', 'platform-tools', 'licenses'], excludedPathsVisible: [] };
const OFFLINE_C = Object.assign({}, ONLINE_C, { dnsResolved: false, tcpConnected: false, gatewayTcp135: false, writeCache: 'refused', hostCachePathVisible: false, offline: true });
const stage = (name, exit) => ({ name, exit, timedOut: false, seconds: 3 });

/* a valid modules-2 tree: files-2.1/<group>/<artifact>/<version>/<sha1 of the file>/<file>, plus a metadata folder */
function mkModules(root, extra) {
  const body = Buffer.from('core-ktx jar bytes ' + (extra || ''));
  put(path.join(root, 'files-2.1', 'androidx.core', 'core-ktx', '1.12.0', sha1(body), 'core-ktx-1.12.0.aar'), body);
  const b2 = Buffer.from('kotlin stdlib'); put(path.join(root, 'files-2.1', 'org.jetbrains.kotlin', 'kotlin-stdlib', '2.1.21', sha1(b2), 'kotlin-stdlib-2.1.21.jar'), b2);
  put(path.join(root, 'metadata-2.106', 'module-metadata.bin'), 'meta');
  return root;
}

function fakeLauncher(o) {
  o = o || {}; const launched = [];
  const fn = async (wsbFile) => {
    launched.push(wsbFile); const x = fs.readFileSync(wsbFile, 'utf8');
    const outDir = /<HostFolder>([^<]*)<\/HostFolder><SandboxFolder>C:\\sbx\\out/.exec(x)[1].replace(/&lt;/g, '<').replace(/&amp;/g, '&');
    fn.wsbText = x; fn.targets = JSON.parse(fs.readFileSync(path.join(path.dirname(outDir), 'in', 'targets.json'), 'utf8'));
    put(path.join(outDir, 'controls.json'), JSON.stringify(Object.assign({}, o.offline ? OFFLINE_C : ONLINE_C, o.controls || {})));
    put(path.join(outDir, 'deps.out.txt'), o.depsOut || TREE); put(path.join(outDir, 'deps.err.txt'), o.depsErr || ''); put(path.join(outDir, 'build.err.txt'), o.buildErr || '');
    put(path.join(outDir, 'test-results', 'TEST-T.xml'), XML); fs.writeFileSync(path.join(outDir, 'app-debug.apk'), zip(['AndroidManifest.xml', 'classes.dex']));
    if (o.modules) o.modules(path.join(outDir, 'modules-2'));
    put(path.join(outDir, 'status.json'), JSON.stringify({ started: 'x', finished: 'y', stages: o.stages || [stage('deps', 0), stage('build', 0), stage('tests', 0)] }));
    if (o.during) o.during();
    put(path.join(outDir, 'done.json'), '{"done":true}');
    return { stop: async () => { } };
  };
  fn.launched = launched; return fn;
}

module.exports = async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'andr-offline-')); let n = 0; const dir = () => { const d = path.join(base, 'c' + (++n)); fs.mkdirSync(d, { recursive: true }); return d; };
  try {
    const mk = (o) => { const lab = dir(), tc = dir(); toolchain(tc); const launch = fakeLauncher(o); const b = sbx.createSandboxBuilder({ lab, toolchainRoot: tc, launch, sleep: async () => { }, pollMs: 0, timeoutMs: 200, hostUserName: 'hostuser' }); return { b, lab, tc, launch }; };
    const proj = () => { const p = dir(); project(p); return p; };
    const withCache = (lab, extra) => { const src = mkModules(path.join(dir(), 'm'), extra); const r = cache.commit(lab, src, { templateSha256: 'tpl' }); return r; };
    const ledger = (lab) => fs.readFileSync(path.join(lab, 'execution-ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

    // ---------------- the cache module ----------------
    { const root = mkModules(path.join(dir(), 'm')); const a = cache.validateTree(root), b = cache.validateTree(root);
      t.ok('cache: a well-formed modules-2 validates, with a file count, a byte count and a stable SHA-256 of the whole tree', a.ok && a.files === 3 && a.bytes > 0 && /^[0-9a-f]{64}$/.test(a.treeSha256) && a.treeSha256 === b.treeSha256); }
    { const root = mkModules(path.join(dir(), 'm')); const f = path.join(root, 'files-2.1', 'androidx.core', 'core-ktx', '1.12.0'); const sub = fs.readdirSync(f)[0]; fs.writeFileSync(path.join(f, sub, 'core-ktx-1.12.0.aar'), 'tampered');
      const v = cache.validateTree(root); t.ok('cache: a file whose SHA-1 is not its folder name is refused (CACHE_HASH_MISMATCH): tampering and corruption are caught', !v.ok && v.reason === 'CACHE_HASH_MISMATCH'); }
    { const root = mkModules(path.join(dir(), 'm')); put(path.join(root, 'files-2.1', 'x', 'y', '1', 'not-a-sha1', 'f.jar'), 'z'); t.ok('cache: a folder in the SHA-1 position that is not a SHA-1 is refused', cache.validateTree(root).reason === 'CACHE_BAD_HASH_FOLDER'); }
    { let body, h; for (let i = 0; ; i++) { body = Buffer.from('lead-zero ' + i); h = sha1(body); if (h[0] === '0') break; }
      const mk = (name, data) => { const root = mkModules(path.join(dir(), 'm')); put(path.join(root, 'files-2.1', 'a.b', 'c', '1', name, 'c-1.jar'), data); return cache.validateTree(root); };
      t.ok('cache: Gradle drops leading zeros in the SHA-1 folder name; that name is accepted when the file really has that SHA-1', mk(h.replace(/^0+/, ''), body).ok === true);
      t.ok('cache: the dropped-zeros name does not weaken the check: different content under it is still CACHE_HASH_MISMATCH', mk(h.replace(/^0+/, ''), Buffer.from('other')).reason === 'CACHE_HASH_MISMATCH'); }
    { const root = mkModules(path.join(dir(), 'm')); put(path.join(root, 'files-2.1', 'stray.jar'), 'z'); t.ok('cache: a file at the wrong depth is refused', cache.validateTree(root).reason === 'CACHE_FILE_AT_WRONG_DEPTH'); }
    { const root = mkModules(path.join(dir(), 'm')); put(path.join(root, 'extra-folder', 'a'), 'z'); t.ok('cache: an unexpected top-level entry (anything but files-2.1 and metadata-2.*) is refused (CACHE_LAYOUT)', cache.validateTree(root).reason === 'CACHE_LAYOUT'); }
    { const root = mkModules(path.join(dir(), 'm')); put(path.join(root, 'files-2.1', 'bad name', 'a'), 'z'); t.ok('cache: a name outside the plain character set is refused', cache.validateTree(root).reason === 'CACHE_BAD_NAME'); }
    { const root = path.join(dir(), 'm'); fs.mkdirSync(path.join(root, 'files-2.1'), { recursive: true }); t.ok('cache: an empty cache is refused (CACHE_EMPTY)', cache.validateTree(root).reason === 'CACHE_EMPTY'); }
    { const root = mkModules(path.join(dir(), 'm')); t.ok('cache: the file-count cap is enforced (CACHE_TOO_LARGE)', cache.validateTree(root, { files: 2 }).reason === 'CACHE_TOO_LARGE'); }
    { const root = mkModules(path.join(dir(), 'm')); let linked = true; try { fs.symlinkSync(os.tmpdir(), path.join(root, 'files-2.1', 'lnk'), 'junction'); } catch (_) { linked = false; }
      if (linked) t.ok('cache: a link or junction inside the cache is refused and never followed (LINK_IN_CACHE)', cache.validateTree(root).reason === 'LINK_IN_CACHE'); else t.ok('cache: link test skipped (no permission to create a junction here)', true); }
    { const lab = dir(); const r = withCache(lab); const s = cache.summary(lab); const v = cache.verify(lab);
      t.ok('cache: commit copies, re-validates the COPY, writes a manifest and swaps it in; summary and verify then agree and the summary carries no path', r.ok && s.present === true && s.files === 3 && v.ok && v.treeSha256 === r.treeSha256 && !/[A-Za-z]:\\|AppData/.test(JSON.stringify(s))); }
    { const lab = dir(); withCache(lab); const before = cache.summary(lab).treeSha256; const bad = mkModules(path.join(dir(), 'm'), 'v2'); const f = path.join(bad, 'files-2.1', 'org.jetbrains.kotlin', 'kotlin-stdlib', '2.1.21'); fs.writeFileSync(path.join(f, fs.readdirSync(f)[0], 'kotlin-stdlib-2.1.21.jar'), 'broken');
      const r = cache.commit(lab, bad, {}); t.ok('cache: a rejected replacement leaves the existing cache exactly as it was', !r.ok && cache.summary(lab).treeSha256 === before && cache.verify(lab).ok); }
    { const lab = dir(); t.ok('cache: with no manifest verify says OFFLINE_CACHE_MISSING', cache.verify(lab).reason === 'OFFLINE_CACHE_MISSING' && cache.summary(lab).present === false); }
    { const lab = dir(); withCache(lab); const mod = cache.paths(lab).modules; const f = path.join(mod, 'files-2.1', 'androidx.core', 'core-ktx', '1.12.0'); fs.writeFileSync(path.join(f, fs.readdirSync(f)[0], 'core-ktx-1.12.0.aar'), 'changed after preparation');
      t.ok('cache: a file changed after preparation is OFFLINE_CACHE_INVALID', cache.verify(lab).reason === 'OFFLINE_CACHE_INVALID'); }
    { const lab = dir(); withCache(lab); const mf = cache.paths(lab).manifest; const m = JSON.parse(fs.readFileSync(mf, 'utf8')); m.treeSha256 = 'f'.repeat(64); fs.writeFileSync(mf, JSON.stringify(m));
      t.ok('cache: a cache that validates but differs from its recorded fingerprint is OFFLINE_CACHE_CHANGED', cache.verify(lab).reason === 'OFFLINE_CACHE_CHANGED'); }
    { const files = cache.templateFiles(); const pol = policy.checkProject(cache.TEMPLATE_DIR);
      t.ok('template: the app-owned template is the generated project (11 files), passes the dependency-source scan, and carries the pinned dependency set', files.length === 11 && pol.ok && /core-ktx:1.12.0/.test(fs.readFileSync(path.join(cache.TEMPLATE_DIR, 'app', 'build.gradle.kts'), 'utf8')) && /^[0-9a-f]{64}$/.test(cache.templateSha256())); }

    // ---------------- packaging and the generator ----------------
    { const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')); const drv = path.join(APP, 'electron', 'lib', 'android-build', 'sandbox-driver', 'run-build.ps1');
      t.ok('packaging: the Sandbox driver lives under electron/ (covered by the packaged "files" glob electron/**/*), is listed in asarUnpack so it stays a real file, and the old scripts/ location no longer holds a copy (a packaged app has no scripts/ folder: it would have failed with DRIVER_MISSING)', fs.existsSync(drv) && pkg.build.files.indexOf('electron/**/*') >= 0 && pkg.build.asarUnpack.indexOf('electron/lib/android-build/sandbox-driver/**/*') >= 0 && !fs.existsSync(path.join(APP, 'scripts', 'android', 'sandbox', 'run-build.ps1')));
      t.ok('packaging: the app-owned cache template is covered by "files" and unpacked too', pkg.build.asarUnpack.indexOf('electron/lib/android-build/cache-template/**/*') >= 0 && fs.existsSync(path.join(cache.TEMPLATE_DIR, 'settings.gradle.kts')));
      t.ok('driver: the default driver path of the builder resolves to that file (the builder reports no DRIVER_MISSING with the toolchain present)', await (async () => { const lab = dir(), tc = dir(); toolchain(tc); const launch = fakeLauncher({}); const b = sbx.createSandboxBuilder({ lab, toolchainRoot: tc, launch, sleep: async () => { }, pollMs: 0, timeoutMs: 200 }); const r = await b.run({ projectDir: proj() }); return r.reason !== 'DRIVER_MISSING' && launch.launched.length === 1; })());
      const ps = fs.readFileSync(drv, 'utf8');
      t.ok('driver: offline mode sets Gradle\'s read-only dependency cache and --offline, and the controls measure DNS, a TCP connect and gateway TCP 135; it stays ASCII-only', /GRADLE_RO_DEP_CACHE = 'C:\\sbx\\cache'/.test(ps) && /--offline/.test(ps) && /tcpConnected/.test(ps) && /gatewayTcp135/.test(ps) && !/[^\x00-\x7F]/.test(ps)); }
    { const gen = fs.readFileSync(path.join(APP, 'dist', 'engine.mobile.js'), 'utf8'); const deps = (s) => (s.match(/(?:testImplementation|implementation|classpath)\("[^"]+"\)/g) || []).sort();
      const tpl = deps(fs.readFileSync(path.join(cache.TEMPLATE_DIR, 'app', 'build.gradle.kts'), 'utf8') + fs.readFileSync(path.join(cache.TEMPLATE_DIR, 'build.gradle.kts'), 'utf8'));
      t.ok('template: its dependency and plugin set equals what the project generator (dist/engine.mobile.js) emits, so a generator change cannot silently leave the cache stale (change one, change the other)', tpl.length === 7 && JSON.stringify(deps(gen)) === JSON.stringify(tpl), deps(gen)); }

    // ---------------- the offline build ----------------
    { const { b, launch, lab } = mk({ offline: true }); const r = await b.run({ projectDir: proj(), offline: true });
      t.ok('offline: with no prepared cache the build is blocked (OFFLINE_CACHE_MISSING) before anything: no Sandbox, no job folder, no ledger line', r.status === 'blocked' && r.reason === 'OFFLINE_CACHE_MISSING' && /prepare it first/.test(r.note) && launch.launched.length === 0 && !fs.existsSync(path.join(lab, 'jobs')) && !fs.existsSync(path.join(lab, 'execution-ledger.jsonl'))); }
    { const { b, launch, lab } = mk({ offline: true }); withCache(lab); const mod = cache.paths(lab).modules; const f = path.join(mod, 'files-2.1', 'androidx.core', 'core-ktx', '1.12.0'); fs.writeFileSync(path.join(f, fs.readdirSync(f)[0], 'core-ktx-1.12.0.aar'), 'x');
      const r = await b.run({ projectDir: proj(), offline: true }); t.ok('offline: a cache that fails the host check is refused before any Sandbox (OFFLINE_CACHE_INVALID)', r.status === 'blocked' && r.reason === 'OFFLINE_CACHE_INVALID' && launch.launched.length === 0); }
    { const { b, launch, lab } = mk({ offline: true }); withCache(lab); const r = await b.run({ projectDir: proj(), offline: true }); const L = ledger(lab); const s0 = L[0], s1 = L[1];
      t.ok('offline: the .wsb switches networking OFF and maps the cache READ-ONLY at C:\\sbx\\cache (nine mappings: six narrow toolchain parts RO, input RO, cache RO, output the only RW)', /<Networking>Disable<\/Networking>/.test(launch.wsbText) && /SandboxFolder>C:\\sbx\\cache<\/SandboxFolder><ReadOnly>true/.test(launch.wsbText) && (launch.wsbText.match(/<ReadOnly>false<\/ReadOnly>/g) || []).length === 1 && (launch.wsbText.match(/<MappedFolder>/g) || []).length === 9);
      t.ok('offline: targets.json tells the driver offline=true and names the cache path it must not see', launch.targets.offline === true && typeof launch.targets.hostCachePath === 'string');
      t.ok('offline: the run passes with the Sandbox controls (no DNS, no TCP, no gateway 135, cache write refused) and carries the OFFLINE label and networking:off; "verified" is not claimed', r.status === 'passed' && r.networking === 'off' && r.label === sbx.LABEL_OFFLINE && /NO network/.test(r.label) && !/\bverified\b/i.test(r.label.replace(/Not "verified"/, '')) && r.report.controls.pass === true && r.report.hostObserved.offlineCacheUnchanged === true);
      t.ok('offline: the ledger records networking Disable, the cache fingerprint, the nine mappings, and the finish entry says networking off; the chain is valid', s0.sandbox.networking === 'Disable' && s0.offlineCache && /^[0-9a-f]{64}$/.test(s0.offlineCache.treeSha256) && s0.sandbox.mapped.length === 9 && s1.networking === 'off' && s1.outcome === 'ok' && r.ledger.verified === true); }
    { const { b, lab } = mk({ offline: true, controls: { dnsResolved: true } }); withCache(lab); const r = await b.run({ projectDir: proj(), offline: true });
      t.ok('offline: if the VM can still resolve DNS the run is SANDBOX_CONTROLS_FAILED: network-off is a checked claim, not an assumption', r.status === 'failed' && r.reason === 'SANDBOX_CONTROLS_FAILED' && r.report.controls.checks.some((c) => /network is OFF/.test(c.name) && !c.pass)); }
    { const { b, lab } = mk({ offline: true, controls: { gatewayTcp135: true } }); withCache(lab); const r = await b.run({ projectDir: proj(), offline: true });
      t.ok('offline: reaching TCP 135 on a gateway also fails the run', r.reason === 'SANDBOX_CONTROLS_FAILED'); }
    { const { b, lab } = mk({ offline: true, controls: { writeCache: 'SUCCEEDED' } }); withCache(lab); const r = await b.run({ projectDir: proj(), offline: true }); t.ok('offline: a successful write into the cache mapping fails the run', r.reason === 'SANDBOX_CONTROLS_FAILED'); }
    { let labRef; const o = { offline: true, during: () => { const mod = cache.paths(labRef).modules; put(path.join(mod, 'files-2.1', 'evil', 'x', '1', 'a'.repeat(40), 'f.jar'), 'planted'); } }; const { b, lab } = mk(o); labRef = lab; withCache(lab);
      const r = await b.run({ projectDir: proj(), offline: true }); const L = ledger(lab); const fin = L[L.length - 1];
      t.ok('offline: if the cache on the HOST changed while the VM ran, the run is BOUNDARY_VIOLATION and not used, and the ledger says the cache observation failed', r.status === 'failed' && r.reason === 'BOUNDARY_VIOLATION' && r.report.hostObserved.offlineCacheUnchanged === false && fin.outcome === 'boundary_violation' && fin.hostObserved.offlineCacheUnchanged === false); }
    { const { b, lab } = mk({ offline: true, stages: [stage('deps', 1)], depsErr: 'Could not resolve androidx.foo:foo:9.9.9. No cached version available for offline mode' }); withCache(lab); const r = await b.run({ projectDir: proj(), offline: true });
      t.ok('offline: a dependency that is not in the cache fails as DEPENDENCY_NOT_IN_OFFLINE_CACHE at the dependency stage (nothing was fetched)', r.status === 'failed' && r.reason === 'DEPENDENCY_NOT_IN_OFFLINE_CACHE' && r.failedStage === 'dependencyResolution'); }
    { const { b, lab } = mk({ offline: true, depsOut: TREE + '+--- com.squareup.okhttp3:okhttp:4.12.0 FAILED\n' }); withCache(lab); const r = await b.run({ projectDir: proj(), offline: true });
      t.ok('offline: a dependency the report lists as FAILED (exit 0) is DEPENDENCY_NOT_IN_OFFLINE_CACHE with a plain note, and the build is skipped', r.reason === 'DEPENDENCY_NOT_IN_OFFLINE_CACHE' && r.failedStage === 'dependencyResolution' && /not in the offline cache/.test(r.note) && r.stages.find((x) => x.id === 'build').status === 'skipped'); }
    { const { b, lab } = mk({ offline: true, stages: [stage('deps', 0), stage('build', 1)], buildErr: 'Could not download kotlin-stdlib: no cached version in offline mode' }); withCache(lab); const r = await b.run({ projectDir: proj(), offline: true });
      t.ok('offline: a build stage that needs something outside the cache is also DEPENDENCY_NOT_IN_OFFLINE_CACHE', r.reason === 'DEPENDENCY_NOT_IN_OFFLINE_CACHE' && r.failedStage === 'build'); }
    { const { b, launch } = mk({}); const r = await b.run({ projectDir: proj() });
      t.ok('online: the existing networked build is unchanged: networking Enable, eight mappings (six narrow toolchain parts, input, output), no cache, ONLINE label, networking:on', r.status === 'passed' && /<Networking>Enable<\/Networking>/.test(launch.wsbText) && (launch.wsbText.match(/<MappedFolder>/g) || []).length === 8 && r.networking === 'on' && r.label === sbx.LABEL && launch.targets.offline === undefined); }

    // ---------------- preparing the cache ----------------
    { const { b, launch, lab } = mk({ modules: (d) => mkModules(d) }); const r = await b.prepareCache({}); const L = ledger(lab);
      t.ok('prepare: the app-owned template is built in a Sandbox WITH network (eight mappings, the only RW folder is the output) and the validated cache is kept', r.status === 'passed' && r.kind === 'cache-prepare' && /<Networking>Enable<\/Networking>/.test(launch.wsbText) && (launch.wsbText.match(/<MappedFolder>/g) || []).length === 8 && launch.targets.mode === 'prepare' && cache.summary(lab).present === true && cache.verify(lab).ok);
      t.ok('prepare: the ledger has a started and a finished entry (cache_prepare_*), with the template hash and the cache fingerprint; the chain is valid; the label does not say "verified"', L[0].event === 'cache_prepare_started' && L[0].templateSha256 === cache.templateSha256() && L[1].event === 'cache_prepare_finished' && L[1].outcome === 'cache_prepared' && L[1].cacheTreeSha256 === cache.summary(lab).treeSha256 && r.ledger.verified === true && /Not "verified"/.test(r.label)); }
    { const { b, lab } = mk({ modules: (d) => mkModules(d) }); await b.prepareCache({}); const keep = cache.summary(lab).treeSha256;
      const m2 = mk({ modules: (d) => { mkModules(d, 'v2'); const f = path.join(d, 'files-2.1', 'org.jetbrains.kotlin', 'kotlin-stdlib', '2.1.21'); fs.writeFileSync(path.join(f, fs.readdirSync(f)[0], 'kotlin-stdlib-2.1.21.jar'), 'poisoned'); } });
      cache.commit(m2.lab, mkModules(path.join(dir(), 'm'), 'seed'), {}); const before = cache.summary(m2.lab).treeSha256; const r = await m2.b.prepareCache({});
      t.ok('prepare: a returned cache with a file that does not match its SHA-1 name is rejected (CACHE_HASH_MISMATCH) and the cache already on disk is left untouched', r.status === 'failed' && r.reason === 'CACHE_HASH_MISMATCH' && cache.summary(m2.lab).treeSha256 === before && keep); }
    { const { b, lab } = mk({ modules: (d) => mkModules(d), stages: [stage('deps', 0), stage('build', 1)] }); const r = await b.prepareCache({}); t.ok('prepare: if the template does not build, nothing is kept (TEMPLATE_BUILD_FAILED)', r.status === 'failed' && r.reason === 'TEMPLATE_BUILD_FAILED' && cache.summary(lab).present === false); }
    { const { b, lab } = mk({ modules: (d) => mkModules(d), controls: { writeToolchain: 'SUCCEEDED' } }); const r = await b.prepareCache({}); t.ok('prepare: a failed negative control inside the VM keeps nothing', r.status === 'failed' && r.reason === 'SANDBOX_CONTROLS_FAILED' && cache.summary(lab).present === false); }
    { let labRef, tcRef; const o = { modules: (d) => mkModules(d), during: () => { put(path.join(tcRef, 'jdk-17', 'planted.txt'), 'x'); } }; const { b, lab, tc } = mk(o); labRef = lab; tcRef = tc; const r = await b.prepareCache({});
      t.ok('prepare: if the toolchain on the host changed during the run it is BOUNDARY_VIOLATION and nothing is kept', r.reason === 'BOUNDARY_VIOLATION' && cache.summary(labRef).present === false); }
    { const { b, lab } = mk({}); const r = await b.prepareCache({}); t.ok('prepare: a VM that returns no cache folder keeps nothing (CACHE_MISSING)', r.reason === 'CACHE_MISSING' && cache.summary(lab).present === false); }
    { const { b, launch } = mk({ modules: (d) => mkModules(d) }); const tc2 = dir(); const lab2 = dir(); const b2 = sbx.createSandboxBuilder({ lab: lab2, toolchainRoot: tc2, launch, sleep: async () => { }, pollMs: 0, timeoutMs: 200 }); const r = await b2.prepareCache({});
      t.ok('prepare: an incomplete toolchain is blocked before any Sandbox', r.status === 'blocked' && r.failedStage === 'toolchain' && launch.launched.length === 0 && b); }
  } finally { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* cleanup only */ } }
};

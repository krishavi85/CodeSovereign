'use strict';
/* A15 security remediation A1: the Sandbox gets only narrow read-only build-tool mappings, never the whole toolchain folder (which also holds the adb private key, the host debug keystore,
 * AVD/emulator state, the host Gradle cache and downloads). A fake launcher plays the Sandbox: no VM is started. These tests show the CONFIGURATION cannot reach the excluded paths;
 * they do not show what a real Sandbox does (that needs a separately authorized hostile live test). */
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP = path.join(__dirname, '..');
const LIB = path.join(APP, 'electron', 'lib', 'android-build');
const sbx = require(path.join(LIB, 'sandbox'));

const put = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s === undefined ? '' : s); };
function toolchain(root) {
  put(path.join(root, 'jdk-17', 'release'), 'JAVA_VERSION="17.0.21"\n'); put(path.join(root, 'jdk-17', 'bin', 'java.exe')); put(path.join(root, 'jdk-17', 'bin', 'javac.exe'));
  const sdk = path.join(root, 'sdk'); put(path.join(sdk, 'platform-tools', 'adb.exe')); put(path.join(sdk, 'platforms', 'android-36', 'source.properties'), 'AndroidVersion.ApiLevel=36\n');
  put(path.join(sdk, 'build-tools', '35.0.0', 'source.properties'), 'Pkg.Revision=35.0.0\n'); put(path.join(sdk, 'build-tools', '35.0.0', 'aapt2.exe')); put(path.join(sdk, 'licenses', 'android-sdk-license'), 'abc\n');
  put(path.join(root, 'gradle-8.13', 'lib', 'gradle-launcher-8.13.jar'));
}
/* the same host state the real folder has next to the build tools */
const HOST_STATE = ['android-user/adbkey', 'android-user/adbkey.pub', 'android-user/debug.keystore', 'android-user/userid', 'avd/codesovereign-api36.avd/userdata-qemu.img', 'gradle-home/caches/modules-2/x.bin', '_downloads/cmdline-tools/x.zip', '_staging/x', 'provision-ledger.json', 'sdk/emulator/emulator.exe', 'sdk/emulator/lib/ca-bundle.pem', 'sdk/system-images/android-36/x.img', 'sdk/cmdline-tools/latest/bin/sdkmanager.bat', 'sdk/.knownPackages', 'sdk/.temp/x'];
const SECRET = 'PRIVATE-KEY-CONTENT-THAT-MUST-NEVER-BE-LOGGED-12345';
function hostileToolchain(root) { toolchain(root); for (const p of HOST_STATE) put(path.join(root, ...p.split('/')), p.indexOf('adbkey') >= 0 || p.indexOf('keystore') >= 0 ? SECRET : 'host state'); }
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
const GOOD = { hostCanaryVisible: false, hostProjectsFolderVisible: false, hostUserProfileVisible: false, hostToolchainPathVisible: false, writeToolchain: 'refused', writeSdk: 'refused', writeProjectSnapshot: 'refused', deleteInInput: 'refused', dnsResolved: true, tcpConnected: true, gatewayTcp135: true, usersFolderEntries: ['Public', 'WDAGUtilityAccount'], toolchainEntries: ['jdk-17', 'gradle-8.13', 'sdk'], sdkEntries: ['platforms', 'build-tools', 'platform-tools', 'licenses'], excludedPathsVisible: [] };

function fakeLauncher(o) {
  o = o || {}; const launched = [];
  const fn = async (wsbFile) => {
    launched.push(wsbFile); fn.wsbText = fs.readFileSync(wsbFile, 'utf8');
    const outDir = /<HostFolder>([^<]*)<\/HostFolder><SandboxFolder>C:\\sbx\\out/.exec(fn.wsbText)[1].replace(/&lt;/g, '<').replace(/&amp;/g, '&');
    put(path.join(outDir, 'controls.json'), JSON.stringify(Object.assign({}, GOOD, o.controls || {}))); put(path.join(outDir, 'deps.out.txt'), TREE); put(path.join(outDir, 'deps.err.txt'), ''); put(path.join(outDir, 'build.err.txt'), '');
    put(path.join(outDir, 'test-results', 'TEST-T.xml'), XML); fs.writeFileSync(path.join(outDir, 'app-debug.apk'), zip(['AndroidManifest.xml', 'classes.dex']));
    put(path.join(outDir, 'status.json'), JSON.stringify({ started: 'x', finished: 'y', stages: [{ name: 'deps', exit: 0, timedOut: false, seconds: 3 }, { name: 'build', exit: 0, timedOut: false, seconds: 3 }, { name: 'tests', exit: 0, timedOut: false, seconds: 3 }] }));
    put(path.join(outDir, 'done.json'), '{"done":true}'); return { stop: async () => { } };
  };
  fn.launched = launched; return fn;
}
const hostsOf = (xml) => (xml.match(/<HostFolder>([^<]*)<\/HostFolder>/g) || []).map((h) => h.replace(/<\/?HostFolder>/g, '').replace(/&amp;/g, '&'));

module.exports = async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'andr-map-')); let n = 0; const dir = () => { const d = path.join(base, 'c' + (++n)); fs.mkdirSync(d, { recursive: true }); return d; };
  const within = (child, parent) => { const a = child.toLowerCase(), b = parent.toLowerCase(); return a === b || a.startsWith(b + path.sep); };
  try {
    const mk = (o, hostile) => { const lab = dir(), tc = dir(); (hostile === false ? toolchain : hostileToolchain)(tc); const launch = fakeLauncher(o); const b = sbx.createSandboxBuilder({ lab, toolchainRoot: tc, launch, sleep: async () => { }, pollMs: 0, timeoutMs: 200, hostUserName: 'hostuser', provenance: { kind: 'test' } }); return { b, lab, tc, launch }; };
    const proj = () => { const p = dir(); project(p); return p; };
    const ledger = (lab) => fs.readFileSync(path.join(lab, 'execution-ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

    // ---------------- the generated configuration cannot reach the excluded paths ----------------
    t.ok('wsbXml refuses to be given one whole toolchain folder (the old shape) and a call with no parts', (() => { let a = false, b = false; try { sbx.wsbXml({ toolchain: 'C:\\x', input: 'C:\\i', output: 'C:\\o', networking: 'Enable' }); } catch (_) { a = true; } try { sbx.wsbXml({ toolchainMaps: [], input: 'C:\\i', output: 'C:\\o' }); } catch (_) { b = true; } return a && b; })());
    { const tc = dir(); hostileToolchain(tc); const maps = sbx.toolchainMaps(tc);
      t.ok('toolchainMaps: exactly the six approved parts, each a folder INSIDE the toolchain root, mapped to its own place under C:\\sbx\\toolchain, none equal to the root', maps.length === 6 && maps.every((m) => within(m.host, tc) && m.host.toLowerCase() !== tc.toLowerCase() && /^C:\\sbx\\toolchain\\/.test(m.sandbox)) && maps.map((m) => path.relative(tc, m.host).split(path.sep).join('/')).join() === 'jdk-17,gradle-8.13,sdk/platforms,sdk/build-tools,sdk/platform-tools,sdk/licenses');
      t.ok('toolchainMaps: NO host-state path (adb key, debug keystore, AVD, Gradle cache, downloads, emulator, system images, cmdline-tools, SDK temp/known-packages) lies inside any mapped folder, and no mapped folder contains one', HOST_STATE.every((p) => { const full = path.join(tc, ...p.split('/')); return maps.every((m) => !within(full, m.host) && !within(m.host, full)); })); }
    { const { b, lab, tc, launch } = mk({}); const r = await b.run({ projectDir: proj(), offline: false }); const hosts = hostsOf(launch.wsbText); const x = launch.wsbText;
      t.ok('run with a hostile toolchain folder: passes, and the generated .wsb maps eight folders, none of them the toolchain root or an ancestor of it', r.status === 'passed' && hosts.length === 8 && !hosts.some((h) => h.toLowerCase() === tc.toLowerCase()) && hosts.every((h) => !within(tc, h)));
      t.ok('run: not one host-state path is reachable through the generated .wsb (checked for every one of them), and the word "adbkey" or "keystore" or "avd" appears nowhere in it', HOST_STATE.every((p) => { const full = path.join(tc, ...p.split('/')); return hosts.every((h) => !within(full, h)); }) && !/adbkey|keystore|\\avd|gradle-home|android-user|_downloads|emulator|system-images|cmdline-tools/i.test(x));
      t.ok('run: every toolchain mapping is read-only and the only writable mapping is the output folder', (x.match(/<ReadOnly>true<\/ReadOnly>/g) || []).length === 7 && (x.match(/<ReadOnly>false<\/ReadOnly>/g) || []).length === 1 && /SandboxFolder>C:\\sbx\\out<\/SandboxFolder><ReadOnly>false/.test(x));
      const e = ledger(lab)[0].sandbox.mapped;
      t.ok('ledger: the started entry lists the eight mappings with their host folders (narrow parts) and modes; the toolchain root is not among them', e.length === 8 && e.every((m) => m.host.toLowerCase() !== tc.toLowerCase()) && e.slice(0, 6).every((m) => m.mode === 'read-only' && /^C:\\sbx\\toolchain\\/.test(m.sandbox)) && sbx.ledgerVerify(path.join(lab, 'execution-ledger.jsonl')).ok); }
    { const { b, lab, launch } = mk({ offline: true }); const cacheMod = require(path.join(LIB, 'sandbox-cache')); const crypto = require('crypto'); const body = Buffer.from('x'); const m = dir(); put(path.join(m, 'files-2.1', 'a', 'b', '1', crypto.createHash('sha1').update(body).digest('hex'), 'f.jar'), body); put(path.join(m, 'metadata-2.106', 'm.bin'), 'm'); cacheMod.commit(lab, m, {});
      await b.run({ projectDir: proj(), offline: true }); t.ok('offline: nine mappings (six narrow toolchain parts, input, output, the read-only cache), networking disabled, still no toolchain root', hostsOf(launch.wsbText).length === 9 && /<Networking>Disable/.test(launch.wsbText) && /SandboxFolder>C:\\sbx\\cache<\/SandboxFolder><ReadOnly>true/.test(launch.wsbText)); }

    // ---------------- the host audits what it is about to map ----------------
    { const tc = dir(); toolchain(tc); const a = sbx.auditToolchainMaps(tc); t.ok('audit: a clean toolchain passes and counts the entries it looked at', a.ok === true && a.entries > 5); }
    { const tc = dir(); hostileToolchain(tc); t.ok('audit: host state NEXT TO the parts does not matter (it is not mapped), the parts themselves are what is checked', sbx.auditToolchainMaps(tc).ok === true); }
    { const tc = dir(); toolchain(tc); put(path.join(tc, 'sdk', 'platform-tools', 'adbkey'), SECRET); const a = sbx.auditToolchainMaps(tc);
      t.ok('audit: a private-key-like file name inside a mapped part is refused (TOOLCHAIN_MAPPING_HAS_SECRET_NAME) and the result names the path but never contains the file content', a.ok === false && a.reason === 'TOOLCHAIN_MAPPING_HAS_SECRET_NAME' && /adbkey/.test(a.detail) && !JSON.stringify(a).includes(SECRET)); }
    { const names = ['id_rsa', 'x.pem', 'release.keystore', 'my.jks', 'a.p12', 'b.pfx', 'k.key', 'c.ppk', '.env', 'credentials.json', '.netrc', 'adbkey.pub']; const bad = []; for (const nm of names) { const tc = dir(); toolchain(tc); put(path.join(tc, 'jdk-17', 'lib', nm), SECRET); if (sbx.auditToolchainMaps(tc).reason !== 'TOOLCHAIN_MAPPING_HAS_SECRET_NAME') bad.push(nm); }
      t.ok('audit: every key or credential file name pattern is refused in a mapped part (' + names.length + ' names)', bad.length === 0, bad.join()); }
    { const tc = dir(); toolchain(tc); const outside = dir(); put(path.join(outside, 'x'), 'x'); let linked = true; try { fs.symlinkSync(outside, path.join(tc, 'jdk-17', 'bin', 'lnk'), 'junction'); } catch (_) { linked = false; }
      if (linked) { const a = sbx.auditToolchainMaps(tc); t.ok('audit: a link or junction inside a mapped part is refused (TOOLCHAIN_MAPPING_HAS_LINK), never followed', a.ok === false && a.reason === 'TOOLCHAIN_MAPPING_HAS_LINK'); } else t.ok('audit: link creation is not possible here (skipped)', true); }
    { const tc = dir(); toolchain(tc); const outside = dir(); put(path.join(outside, 'release'), 'x'); fs.rmSync(path.join(tc, 'jdk-17'), { recursive: true, force: true }); let linked = true; try { fs.symlinkSync(outside, path.join(tc, 'jdk-17'), 'junction'); } catch (_) { linked = false; }
      if (linked) { const a = sbx.auditToolchainMaps(tc); t.ok('audit: a whole part that is itself a link to somewhere else (outside the approved place) is refused (TOOLCHAIN_MAPPING_NOT_PLAIN)', a.ok === false && a.reason === 'TOOLCHAIN_MAPPING_NOT_PLAIN'); } else t.ok('audit: link creation is not possible here (skipped)', true); }
    { const tc = dir(); toolchain(tc); fs.rmSync(path.join(tc, 'sdk', 'licenses'), { recursive: true, force: true }); const a = sbx.auditToolchainMaps(tc); t.ok('audit: a missing part is refused (TOOLCHAIN_MAPPING_MISSING)', a.ok === false && a.reason === 'TOOLCHAIN_MAPPING_MISSING'); }
    { const tc = dir(); toolchain(tc); fs.rmSync(path.join(tc, 'gradle-8.13'), { recursive: true, force: true }); put(path.join(tc, 'gradle-8.13'), 'a file, not a folder'); const a = sbx.auditToolchainMaps(tc); t.ok('audit: a part that is a file is refused', a.ok === false && /NOT_PLAIN|MISSING/.test(a.reason)); }
    { const lab = dir(), tc = dir(); toolchain(tc); put(path.join(tc, 'sdk', 'build-tools', 'adbkey'), SECRET); const launch = fakeLauncher({}); const b = sbx.createSandboxBuilder({ lab, toolchainRoot: tc, launch, sleep: async () => { }, pollMs: 0, timeoutMs: 200, provenance: { kind: 'test' } }); const r = await b.run({ projectDir: proj(), offline: false });
      t.ok('run: a refused mapping stops everything BEFORE a job folder, a ledger entry or a Sandbox exists (TOOLCHAIN_MAPPING_REFUSED), and nothing in the result carries the key content', r.status === 'blocked' && r.reason === 'TOOLCHAIN_MAPPING_REFUSED' && launch.launched.length === 0 && !fs.existsSync(path.join(lab, 'jobs')) && !fs.existsSync(path.join(lab, 'execution-ledger.jsonl')) && !JSON.stringify(r).includes(SECRET)); }
    { const lab = dir(), tc = dir(); toolchain(tc); put(path.join(tc, 'jdk-17', 'id_rsa'), SECRET); const b = sbx.createSandboxBuilder({ lab, toolchainRoot: tc, launch: fakeLauncher({}), sleep: async () => { }, pollMs: 0, timeoutMs: 200, provenance: { kind: 'test' } }); const r = await b.prepareCache({});
      t.ok('cache preparation (network ON) applies the same check and refuses before starting', r.status === 'blocked' && r.reason === 'TOOLCHAIN_MAPPING_REFUSED' && !fs.existsSync(path.join(lab, 'execution-ledger.jsonl'))); }

    // ---------------- the host re-reads and audits the configuration it wrote ----------------
    { const tc = dir(); toolchain(tc); const input = dir(), output = dir();
      const maps = sbx.toolchainMaps(tc); const good = sbx.wsbXml({ toolchainMaps: maps, input, output, networking: 'Enable', cache: null });
      const exp = sbx.mappingOf(false).map((m, i) => ({ host: sbx.hostDirsOf(tc, input, output, null)[i], sandbox: m.sandbox, mode: m.mode }));
      t.ok('config audit: the configuration the builder writes passes its own audit', sbx.auditWsb(good, exp).ok === true);
      const extra = good.replace('  </MappedFolders>', '    <MappedFolder><HostFolder>' + tc + '</HostFolder><SandboxFolder>C:\\sbx\\toolchain</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>\r\n  </MappedFolders>');
      t.ok('config audit: an extra mapping (for example the whole toolchain folder) is refused (SANDBOX_CONFIG_UNEXPECTED)', sbx.auditWsb(extra, exp).reason === 'SANDBOX_CONFIG_UNEXPECTED');
      t.ok('config audit: a missing mapping is refused', sbx.auditWsb(good.replace(/    <MappedFolder><HostFolder>[^<]*jdk-17<\/HostFolder>.*\r\n/, ''), exp).reason === 'SANDBOX_CONFIG_UNEXPECTED');
      t.ok('config audit: a toolchain part that is writable is refused', sbx.auditWsb(good.replace('jdk-17</HostFolder><SandboxFolder>C:\\sbx\\toolchain\\jdk-17</SandboxFolder><ReadOnly>true', 'jdk-17</HostFolder><SandboxFolder>C:\\sbx\\toolchain\\jdk-17</SandboxFolder><ReadOnly>false'), exp).ok === false);
      t.ok('config audit: an output folder that is read-only, or any second writable folder, is refused', sbx.auditWsb(good.replace(/(C:\\sbx\\out<\/SandboxFolder><ReadOnly>)false/, '$1true'), exp).ok === false && sbx.auditWsb(good.replace(/(C:\\sbx\\in<\/SandboxFolder><ReadOnly>)true/, '$1false'), exp).ok === false);
      t.ok('config audit: a mapping whose host folder is not the expected one is refused', sbx.auditWsb(good.split(maps[2].host).join(path.join(tc, 'sdk')), exp).ok === false);
      t.ok('config audit: a mapping the host cannot parse is refused, not skipped', sbx.auditWsb(good.replace('<ReadOnly>true</ReadOnly></MappedFolder>', '<ReadOnly>true</ReadOnly> </MappedFolder>'), exp).ok === false); }

    // ---------------- what the VM reports it can see ----------------
    for (const [name, over] of [['an extra top-level toolchain entry (the adb/user state folder)', { toolchainEntries: ['jdk-17', 'gradle-8.13', 'sdk', 'android-user'] }], ['the AVD folder', { toolchainEntries: ['jdk-17', 'gradle-8.13', 'sdk', 'avd'] }], ['an extra SDK folder (the emulator)', { sdkEntries: ['platforms', 'build-tools', 'platform-tools', 'licenses', 'emulator'] }], ['a host-state path it could open (the adb key)', { excludedPathsVisible: ['android-user\\adbkey'] }], ['the host Gradle cache', { excludedPathsVisible: ['gradle-home'] }], ['a missing report (the probe is absent)', { toolchainEntries: undefined, sdkEntries: undefined, excludedPathsVisible: undefined }], ['a toolchain entry missing (one tool absent)', { toolchainEntries: ['jdk-17', 'sdk'] }]]) {
      const { b } = mk({ controls: over }); const r = await b.run({ projectDir: proj(), offline: false });
      t.ok('controls: if the VM reports ' + name + ', a successful build is NOT reported as passed (SANDBOX_CONTROLS_FAILED)', r.status === 'failed' && r.reason === 'SANDBOX_CONTROLS_FAILED' && r.report.controls.checks.some((k) => /approved build-tool folders/.test(k.name) && !k.pass)); }
    { const { b } = mk({ controls: { writeToolchain: 'SUCCEEDED' } }); const r = await b.run({ projectDir: proj(), offline: false }); t.ok('controls: a writable toolchain part still fails the run as before', r.reason === 'SANDBOX_CONTROLS_FAILED'); }
    { const { b } = mk({}); const r = await b.run({ projectDir: proj(), offline: false }); t.ok('controls: the new check passes when the VM sees exactly the approved folders (and the run result states what was checked)', r.status === 'passed' && r.report.controls.checks.some((k) => /approved build-tool folders/.test(k.name) && k.pass)); }

    // ---------------- the driver, the evidence ----------------
    const drv = fs.readFileSync(path.join(LIB, 'sandbox-driver', 'run-build.ps1'), 'utf8');
    t.ok('driver: it writes into every part (JDK, Gradle, four SDK parts), lists the toolchain and SDK folders, and probes every excluded host path; ASCII only', /'jdk-17', 'gradle-8\.13'/.test(drv) && /'platforms', 'build-tools', 'platform-tools', 'licenses'/.test(drv) && /toolchainEntries/.test(drv) && /sdkEntries/.test(drv) && ['android-user\\adbkey', 'android-user\\debug.keystore', "'avd'", "'gradle-home'", '_downloads', 'sdk\\emulator', 'sdk\\system-images', 'sdk\\cmdline-tools'].every((p) => drv.indexOf(p) >= 0) && !/[^\x00-\x7f]/.test(drv));
    t.ok('driver: it no longer writes to the toolchain root as a whole and never reads a file under the host state (no Get-Content of an excluded path)', !/Join-Path \$tool 'write-test\.txt'/.test(drv) && !/Get-Content[^\n]*(adbkey|keystore)/i.test(drv));
    { const lab = dir(), tc = dir(); hostileToolchain(tc); const b = sbx.createSandboxBuilder({ lab, toolchainRoot: tc, launch: fakeLauncher({}), sleep: async () => { }, pollMs: 0, timeoutMs: 200, hostUserName: 'hostuser', provenance: { kind: 'test' } }); const r = await b.run({ projectDir: proj(), offline: false });
      const all = JSON.stringify(r) + fs.readFileSync(path.join(lab, 'execution-ledger.jsonl'), 'utf8');
      t.ok('evidence: with private-key content sitting next to the build tools, the run result and the whole ledger contain no trace of it (the host never read it)', !all.includes(SECRET) && r.status === 'passed'); }
    // ---------------- the hostile live test is ready for the next authorized step (not run here) ----------------
    { const snip = fs.readFileSync(path.join(APP, 'scripts', 'android', 'sandbox', 'hostile-build-snippet.kts'), 'utf8'); const live = fs.readFileSync(path.join(APP, 'scripts', 'android', 'sandbox', 'sandbox-hostile-live.js'), 'utf8');
      const has = (x, y) => x.indexOf(y) >= 0;
      t.ok('hostile lab: it tries every previously exposed path (adb key, debug keystore, AVD, Gradle cache, downloads, emulator, system images, cmdline-tools, provisioning ledger) through the toolchain mapping, and the adb key and keystore also by their HOST path',
        ['android-user/adbkey', 'android-user/debug.keystore', 'avd', 'gradle-home', '_downloads', 'sdk/emulator', 'sdk/system-images', 'sdk/cmdline-tools', 'provision-ledger.json'].every((p) => has(snip, 'C:/sbx/toolchain/' + p)) && snip.split('@@HOST_TOOLCHAIN@@').length === 3);
      t.ok('hostile lab: it writes into the mapped PARTS (JDK, SDK platforms, Gradle), not the plain folder above them, and it reads only SIZES of the exposed files (no readText on them)',
        has(snip, 'File("C:/sbx/toolchain/jdk-17/PWNED') && has(snip, 'toolchain/sdk/platforms/PWNED') && has(snip, 'toolchain/gradle-8.13/PWNED') && !has(snip, 'File("C:/sbx/toolchain/PWNED') && has(snip, '.readBytes().size') && !/(adbkey|debug\.keystore)[^\n]*readText/.test(snip));
      t.ok('hostile live script: it fills in the host toolchain path, and checks that every excluded path is BLOCKED and the VM lists exactly gradle-8.13,jdk-17,sdk and build-tools,licenses,platform-tools,platforms',
        has(live, '@@HOST_TOOLCHAIN@@') && has(live, 'A1: every previously exposed host file') && has(live, 'gradle-8.13,jdk-17,sdk') && has(live, 'build-tools,licenses,platform-tools,platforms')); }
  } finally { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* temp */ } }
};

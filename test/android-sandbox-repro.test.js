'use strict';
/* A15: the reproducibility signing fixture (a PUBLIC debug-only test key), the APK Signing Block reader, and the opt-in Sandbox mode. A fake launcher plays the Sandbox: no VM is started. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const APP = path.join(__dirname, '..');
const LIB = path.join(APP, 'electron', 'lib', 'android-build');
const sbx = require(path.join(LIB, 'sandbox'));
const signing = require(path.join(LIB, 'signing'));

const put = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s === undefined ? '' : s); };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
function toolchain(root) {
  put(path.join(root, 'jdk-17', 'release'), 'JAVA_VERSION="17.0.21"\n'); put(path.join(root, 'jdk-17', 'bin', 'java.exe')); put(path.join(root, 'jdk-17', 'bin', 'javac.exe'));
  const sdk = path.join(root, 'sdk'); put(path.join(sdk, 'platform-tools', 'adb.exe')); put(path.join(sdk, 'platforms', 'android-36', 'source.properties'), 'AndroidVersion.ApiLevel=36\n');
  put(path.join(sdk, 'build-tools', '35.0.0', 'source.properties'), 'Pkg.Revision=35.0.0\n'); put(path.join(sdk, 'build-tools', '35.0.0', 'aapt2.exe')); put(path.join(sdk, 'licenses', 'android-sdk-license'), 'abc\n');
  put(path.join(root, 'gradle-8.13', 'lib', 'gradle-launcher-8.13.jar'));
}
const SETTINGS = 'dependencyResolutionManagement {\n  repositories {\n    google()\n    mavenCentral()\n  }\n}\nrootProject.name = "W"\ninclude(":app")\n';
function project(dir, appGradle) { put(path.join(dir, 'settings.gradle.kts'), SETTINGS); put(path.join(dir, 'build.gradle.kts'), 'plugins { }\n'); put(path.join(dir, 'app', 'build.gradle.kts'), appGradle || 'plugins { id("com.android.application") }\ndependencies { implementation("androidx.core:core-ktx:1.12.0") }\n'); put(path.join(dir, 'gradle.properties'), 'org.gradle.jvmargs=-Xmx2g\n'); put(path.join(dir, 'app', 'src', 'main', 'A.kt'), 'class A\n'); }

/* a synthetic signed APK: local entries, an APK Signing Block (v2 pair + padding pair) carrying `cert`, central directory, end record */
const u32b = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n, 0); return b; };
const u64b = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n), 0); return b; };
const lpb = (b) => Buffer.concat([u32b(b.length), b]);
function signedApk(cert, digest) {
  const names = ['AndroidManifest.xml', 'classes.dex']; const locals = [], cds = []; let off = 0;
  for (const n of names) { const nb = Buffer.from(n); const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(nb.length, 26); const l = Buffer.concat([lh, nb]); const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(nb.length, 28); cd.writeUInt32LE(off, 42); cds.push(Buffer.concat([cd, nb])); locals.push(l); off += l.length; }
  const dig = Buffer.concat([u32b(0x103), lpb(Buffer.from(digest || 'd'.repeat(32)))]);
  const signedData = Buffer.concat([lpb(lpb(dig)), lpb(lpb(cert)), lpb(Buffer.alloc(0))]);
  const signer = Buffer.concat([lpb(signedData), lpb(Buffer.alloc(0)), lpb(Buffer.from('pubkey'))]);
  const v2 = lpb(lpb(signer));
  const pair = (id, val) => Buffer.concat([u64b(4 + val.length), u32b(id), val]);
  const pairs = Buffer.concat([pair(0x7109871a, v2), pair(0x42726577, Buffer.alloc(1100))]);
  const size = pairs.length + 24; const block = Buffer.concat([u64b(size), pairs, u64b(size), Buffer.from('APK Sig Block 42')]);
  const cdb = Buffer.concat(cds); const cdOff = off + block.length; const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(2, 8); e.writeUInt16LE(2, 10); e.writeUInt32LE(cdb.length, 12); e.writeUInt32LE(cdOff, 16);
  return Buffer.concat(locals.concat([block, cdb, e]));
}
const TREE = 'debugRuntimeClasspath - x\n+--- androidx.core:core-ktx:1.12.0\n\\--- project :app\n';
const XML = '<?xml version="1.0"?>\n<testsuite name="T" tests="2" skipped="0" failures="0" errors="0">\n</testsuite>\n';
const C = { hostCanaryVisible: false, hostProjectsFolderVisible: false, hostUserProfileVisible: false, hostToolchainPathVisible: false, writeToolchain: 'refused', writeSdk: 'refused', writeProjectSnapshot: 'refused', deleteInInput: 'refused', dnsResolved: true, tcpConnected: true, gatewayTcp135: true, usersFolderEntries: ['Public', 'WDAGUtilityAccount'], toolchainEntries: ['jdk-17', 'gradle-8.13', 'sdk'], sdkEntries: ['platforms', 'build-tools', 'platform-tools', 'licenses'], excludedPathsVisible: [] };
const stage = (name, exit) => ({ name, exit, timedOut: false, seconds: 3 });

function fakeLauncher(o) {
  o = o || {}; const launched = [];
  const fn = async (wsbFile) => {
    launched.push(wsbFile); const x = fs.readFileSync(wsbFile, 'utf8');
    const outDir = /<HostFolder>([^<]*)<\/HostFolder><SandboxFolder>C:\\sbx\\out/.exec(x)[1].replace(/&lt;/g, '<').replace(/&amp;/g, '&'); const inDir = path.join(path.dirname(outDir), 'in');
    fn.targets = JSON.parse(fs.readFileSync(path.join(inDir, 'targets.json'), 'utf8')); fn.keystoreInInput = fs.existsSync(path.join(inDir, 'signing', 'repro-debug.keystore')) ? sha256(fs.readFileSync(path.join(inDir, 'signing', 'repro-debug.keystore'))) : null;
    fn.keystoreInProject = fs.existsSync(path.join(inDir, 'project', 'signing')) || fs.existsSync(path.join(inDir, 'project', 'repro-debug.keystore'));
    put(path.join(outDir, 'controls.json'), JSON.stringify(C));
    put(path.join(outDir, 'deps.out.txt'), TREE); put(path.join(outDir, 'deps.err.txt'), ''); put(path.join(outDir, 'build.err.txt'), '');
    put(path.join(outDir, 'test-results', 'TEST-T.xml'), XML); fs.writeFileSync(path.join(outDir, 'app-debug.apk'), o.apk || signedApk(o.cert || Buffer.from('some other cert')));
    put(path.join(outDir, 'status.json'), JSON.stringify({ started: 'x', finished: 'y', stages: [stage('deps', 0), stage('build', 0), stage('tests', 0)] }));
    if (!o.interrupted) put(path.join(outDir, 'done.json'), '{"done":true}');
    return { stop: async () => { } };
  };
  fn.launched = launched; return fn;
}

module.exports = async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'andr-repro-')); let n = 0; const dir = () => { const d = path.join(base, 'c' + (++n)); fs.mkdirSync(d, { recursive: true }); return d; };
  try {
    const fx = signing.loadFixture();
    const mk = (o) => { const lab = dir(), tc = dir(); toolchain(tc); const launch = fakeLauncher(o); const b = sbx.createSandboxBuilder({ lab, toolchainRoot: tc, launch, sleep: async () => { }, pollMs: 0, timeoutMs: 200, startTimeoutMs: 100, hostUserName: 'hostuser' }); return { b, lab, launch }; };
    const proj = (g) => { const p = dir(); project(p, g); return p; };
    const ledger = (lab) => fs.readFileSync(path.join(lab, 'execution-ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const cert = fx.ok ? fs.readFileSync(path.join(signing.FIXTURE_DIR, 'repro-debug.cer')) : Buffer.alloc(0);

    // ---------------- the fixture ----------------
    const man = JSON.parse(fs.readFileSync(path.join(signing.FIXTURE_DIR, 'fixture.json'), 'utf8'));
    t.ok('fixture: the shipped fixture passes the host check and says it is public, debug-only and never for release', fx.ok === true && man.secret === false && man.debugOnly === true && man.neverForRelease === true && /^codesovereign-repro-debug/.test(fx.id));
    t.ok('fixture: the pinned certificate is valid today (not expired, not yet-valid) and its SHA-256 is the recorded one', (() => { const x = new crypto.X509Certificate(cert); return Date.now() >= Date.parse(x.validFrom) && Date.now() <= Date.parse(x.validTo) && sha256(cert) === fx.certSha256; })());
    t.ok('fixture: it is not a copy of the stock Android debug identity, and its name says "NOT SECRET - NEVER FOR RELEASE"', (() => { const x = new crypto.X509Certificate(cert); return !/CN=Android Debug/.test(x.subject) && /NOT SECRET - NEVER FOR RELEASE/.test(x.subject); })());
    t.ok('fixture: the README says test fixture, never for release', /NOT SECRET, NEVER FOR RELEASE/.test(fs.readFileSync(path.join(signing.FIXTURE_DIR, 'README.md'), 'utf8')));
    { const d = dir(); for (const f of fs.readdirSync(signing.FIXTURE_DIR)) fs.copyFileSync(path.join(signing.FIXTURE_DIR, f), path.join(d, f)); fs.appendFileSync(path.join(d, 'repro-debug.keystore'), 'x');
      t.ok('fixture: a keystore that differs from its recorded hash is refused (SIGNING_FIXTURE_CHANGED)', signing.loadFixture(d).reason === 'SIGNING_FIXTURE_CHANGED'); }
    { const d = dir(); for (const f of fs.readdirSync(signing.FIXTURE_DIR)) fs.copyFileSync(path.join(signing.FIXTURE_DIR, f), path.join(d, f)); fs.appendFileSync(path.join(d, 'repro-debug.cer'), 'x');
      t.ok('fixture: a certificate that differs from its recorded hash is refused', signing.loadFixture(d).reason === 'SIGNING_FIXTURE_CHANGED'); }
    { const d = dir(); for (const f of fs.readdirSync(signing.FIXTURE_DIR)) fs.copyFileSync(path.join(signing.FIXTURE_DIR, f), path.join(d, f)); const m = JSON.parse(fs.readFileSync(path.join(d, 'fixture.json'), 'utf8')); m.debugOnly = false; fs.writeFileSync(path.join(d, 'fixture.json'), JSON.stringify(m));
      t.ok('fixture: a manifest that is not marked debug-only is refused', signing.loadFixture(d).reason === 'SIGNING_FIXTURE_INVALID'); }
    { const d = dir(); const m = JSON.parse(fs.readFileSync(path.join(signing.FIXTURE_DIR, 'fixture.json'), 'utf8')); m.secret = true; fs.writeFileSync(path.join(d, 'fixture.json'), JSON.stringify(m));
      t.ok('fixture: a manifest that is not marked non-secret, or has no files, is refused', signing.loadFixture(d).ok === false && signing.loadFixture(dir()).reason === 'SIGNING_FIXTURE_MISSING'); }

    // ---------------- projects that do their own signing ----------------
    t.ok('signing scan: a plain project passes', signing.checkProjectForSigning(proj()).ok === true);
    t.ok('signing scan: signingConfigs, storeFile, keyAlias or a keystore file name each refuse the option', ['android { signingConfigs { create("r") { } } }', 'storeFile = file("x")', 'keyAlias = "k"', 'val f = "release.jks"', 'val k = "my.keystore"'].every((g) => signing.checkProjectForSigning(proj(g)).ok === false));

    // ---------------- the APK Signing Block reader ----------------
    { const a = signedApk(cert, 'x'.repeat(32)); const i = signing.apkSigningInfo(a);
      t.ok('apk signing: reads the v2 signer certificate hash, the content digest and a hash of the whole Signing Block', i.ok && i.certSha256 === sha256(cert) && i.contentDigest === Buffer.from('x'.repeat(32)).toString('hex') && /^[0-9a-f]{64}$/.test(i.block.sha256) && i.schemes.indexOf('v2') >= 0);
      const j = signing.apkSigningInfo(signedApk(Buffer.from('another cert'), 'x'.repeat(32)));
      t.ok('apk signing: a different signer gives a different certificate hash and Signing Block hash but the same content digest', j.certSha256 !== i.certSha256 && j.block.sha256 !== i.block.sha256 && j.contentDigest === i.contentDigest);
      t.ok('apk signing: an unsigned archive, a truncated file and random bytes are refused without throwing', [Buffer.alloc(10), a.subarray(0, 60), crypto.randomBytes(400), Buffer.concat([a.subarray(0, a.length - 30), Buffer.alloc(30)])].every((b) => { try { return signing.apkSigningInfo(b).ok === false; } catch (_) { return false; } })); }

    // ---------------- the opt-in Sandbox mode ----------------
    { const { b, lab, launch } = mk({}); const r = await b.run({ projectDir: proj(), offline: false });
      t.ok('normal build unchanged: no fixture copied into the input, no repro flag, the ledger says signingFixture null', r.status === 'passed' && launch.keystoreInInput === null && launch.targets.repro === undefined && ledger(lab)[0].signingFixture === null);
      t.ok('normal build: the ledger still records the signing certificate hash seen by the host (any signer), and nothing claims the fixture', r.report.signing.matchesFixture === null && ledger(lab)[1].signingCertSha256 === sha256(Buffer.from('some other cert')) && ledger(lab)[1].signingFixtureId === null); }
    { const { b, lab, launch } = mk({ cert }); const r = await b.run({ projectDir: proj(), offline: false, repro: true });
      const L = ledger(lab);
      t.ok('repro: the fixture is copied into the READ-ONLY input folder, outside the project snapshot, byte-identical to the pinned one; targets.json says repro', r.status === 'passed' && launch.keystoreInInput === fx.keystoreSha256 && launch.keystoreInProject === false && launch.targets.repro === true);
      t.ok('repro: the ledger start entry records the fixture id, keystore hash, certificate hash and a "public test key" note', L[0].signingFixture && L[0].signingFixture.id === fx.id && L[0].signingFixture.keystoreSha256 === fx.keystoreSha256 && L[0].signingFixture.certSha256 === fx.certSha256 && /PUBLIC/.test(L[0].signingFixture.note));
      t.ok('repro: the finish entry records the APK signer hash (equal to the fixture), the Signing Block hash, the content digest and the fixture id; the chain is valid', L[1].signingCertSha256 === fx.certSha256 && /^[0-9a-f]{64}$/.test(L[1].signingBlockSha256) && /^[0-9a-f]{64}$/.test(L[1].apkContentDigest) && L[1].signingFixtureId === fx.id && sbx.ledgerVerify(path.join(lab, 'execution-ledger.jsonl')).ok);
      t.ok('repro: the label says it is a reproducibility experiment with a public key that proves nothing about who built it', /reproducibility experiment/.test(r.note) && /PUBLIC/.test(r.note) && r.report.signing.matchesFixture === true); }
    { const { b, lab, launch } = mk({ cert: Buffer.from('not the fixture') }); const r = await b.run({ projectDir: proj(), offline: false, repro: true });
      t.ok('repro: an APK signed by anything but the fixture is SIGNING_FIXTURE_MISMATCH: no result file is kept, and the ledger records it', r.status === 'failed' && r.reason === 'SIGNING_FIXTURE_MISMATCH' && !r.report.apk && ledger(lab)[1].outcome === 'stage_failed' && sbx.ledgerVerify(path.join(lab, 'execution-ledger.jsonl')).ok); }
    { const { b, lab, launch } = mk({ cert }); const r = await b.run({ projectDir: proj('android { signingConfigs { create("release") { } } }'), offline: false, repro: true });
      t.ok('repro is refused for a project with its own signing (REPRO_PROJECT_HAS_SIGNING): nothing started, no ledger entry', r.status === 'blocked' && r.reason === 'REPRO_PROJECT_HAS_SIGNING' && launch.launched.length === 0 && !fs.existsSync(path.join(lab, 'execution-ledger.jsonl'))); }
    { const { b, lab, launch } = mk({ cert }); const r = await b.run({ projectDir: proj(), offline: false, repro: true, variant: 'release' });
      t.ok('repro is refused for a release variant (REPRO_DEBUG_ONLY): nothing started', r.status === 'blocked' && r.reason === 'REPRO_DEBUG_ONLY' && launch.launched.length === 0); }
    { const d = dir(); for (const f of fs.readdirSync(signing.FIXTURE_DIR)) fs.copyFileSync(path.join(signing.FIXTURE_DIR, f), path.join(d, f)); fs.appendFileSync(path.join(d, 'repro-debug.keystore'), 'x');
      const { b, launch } = mk({ cert }); const r = await b.run({ projectDir: proj(), offline: false, repro: true, signingFixtureDir: d });
      t.ok('repro with a changed fixture is blocked before anything starts (SIGNING_FIXTURE_CHANGED)', r.status === 'blocked' && r.reason === 'SIGNING_FIXTURE_CHANGED' && launch.launched.length === 0); }
    { const { b, lab } = mk({ cert }); await b.run({ projectDir: proj(), offline: false, repro: true }); const f = path.join(lab, 'execution-ledger.jsonl'); const lines = fs.readFileSync(f, 'utf8').split('\n');
      const e = JSON.parse(lines[1]); e.signingCertSha256 = 'f'.repeat(64); lines[1] = JSON.stringify(e); fs.writeFileSync(f, lines.join('\n'));
      t.ok('ledger tampering: changing the recorded signer hash in a finished entry breaks the hash chain', sbx.ledgerVerify(f).ok === false); }
    { const { b, lab } = mk({ cert, interrupted: true }); const r = await b.run({ projectDir: proj(), offline: false, repro: true });
      t.ok('interrupted build (the VM never finishes): SANDBOX_TIMED_OUT, no APK is kept, the ledger records the timeout and stays valid', r.status === 'failed' && /TIMED_OUT|NO_RESULT/.test(r.reason) && !r.report.apk && ledger(lab)[1].outcome === 'timeout' && sbx.ledgerVerify(path.join(lab, 'execution-ledger.jsonl')).ok); }

    // ---------------- driver and packaging ----------------
    const drv = fs.readFileSync(path.join(LIB, 'sandbox-driver', 'run-build.ps1'), 'utf8');
    t.ok('driver: the keystore is copied from the read-only input into the VM\'s Android user home only when targets.json says repro', /\$t\.repro -eq \$true/.test(drv) && /signing\\repro-debug\.keystore/.test(drv) && /ANDROID_USER_HOME/.test(drv) && !/[^\x00-\x7f]/.test(drv));
    const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8'));
    t.ok('packaging: the fixture folder is inside the packaged electron/ tree', pkg.build.files.indexOf('electron/**/*') >= 0 && fs.existsSync(path.join(LIB, 'signing-fixture', 'repro-debug.keystore')));
  } finally { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* temp */ } }
};

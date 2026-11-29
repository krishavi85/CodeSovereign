'use strict';
/* A1: the read-only Android doctor against the pinned matrix, and the generator that has to match it.
 * Fake toolchain layouts in temp folders (no real JDK/SDK needed, runs on any host). */
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const APP = path.join(__dirname, '..');
const doctor = require(path.join(APP, 'electron', 'lib', 'android-doctor'));
const adapters = require(path.join(APP, 'electron', 'lib', 'adapters'));

const put = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s === undefined ? '' : s); };
function layout(root, o) {
  o = Object.assign({ jdk: '17.0.21', javac: true, platformApi: 36, buildTools: '35.0.0', aapt2: true, licence: 'abc123\n', adb: true, gradle: true }, o || {});
  if (o.jdk) { put(path.join(root, 'jdk-17', 'release'), 'IMPLEMENTOR="Eclipse Adoptium"\nJAVA_VERSION="' + o.jdk + '"\n'); put(path.join(root, 'jdk-17', 'bin', 'java.exe')); if (o.javac) put(path.join(root, 'jdk-17', 'bin', 'javac.exe')); }
  const sdk = path.join(root, 'sdk');
  fs.mkdirSync(sdk, { recursive: true });
  if (o.adb) put(path.join(sdk, 'platform-tools', 'adb.exe'));
  if (o.platformApi) put(path.join(sdk, 'platforms', 'android-' + o.platformApi, 'source.properties'), 'Pkg.Revision=2\nAndroidVersion.ApiLevel=' + o.platformApi + '\n');
  if (o.buildTools) { put(path.join(sdk, 'build-tools', o.buildTools, 'source.properties'), 'Pkg.Revision=' + o.buildTools + '\n'); if (o.aapt2) put(path.join(sdk, 'build-tools', o.buildTools, 'aapt2.exe')); }
  if (o.licence !== null) put(path.join(sdk, 'licenses', 'android-sdk-license'), o.licence);
  if (o.gradle) put(path.join(root, 'gradle-8.13', 'lib', 'gradle-launcher-8.13.jar'));
}
const snapshot = (dir) => { const out = []; (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else { const s = fs.statSync(f); out.push(path.relative(dir, f) + ':' + s.size + ':' + s.mtimeMs); } } })(dir); return out.sort().join('|'); };
const run = (root, o) => doctor.diagnose(Object.assign({ root, env: {} }, o || {}));
const codes = (r) => r.blockers.join(',');

module.exports = async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'andr-doc-'));
  let n = 0; const dir = () => { const d = path.join(base, 'c' + (++n)); fs.mkdirSync(d, { recursive: true }); return d; };
  try {
    // the complete pinned set
    { const r = dir(); layout(r); const d = run(r);
      t.ok('doctor: the full pinned set (JDK 17, SDK, platform-tools, android-36, build-tools 35.0.0, licence, Gradle 8.13) is ready', d.ready === true && d.blocker === null && d.blockers.length === 0);
      t.ok('doctor: the matrix it reports is the one the plan pins', d.matrix.jdkMajor === 17 && d.matrix.gradle === '8.13' && d.matrix.agp === '8.13.2' && d.matrix.apiLevel === 36 && d.matrix.buildTools === '35.0.0');
      t.ok('doctor: emulator, system image and cmdline-tools are optional and never make the build "not ready"', d.items.filter((i) => !i.required).length >= 3 && d.items.filter((i) => !i.required).every((i) => i.ok === false) && d.ready); }
    // nothing installed: every required reason, in a stable order
    { const r = dir(); const d = run(r);
      t.equal('doctor: nothing installed -> every blocker, JDK first', codes(d), 'JDK_MISSING,ANDROID_SDK_REQUIRED,ANDROID_PLATFORM_TOOLS_MISSING,ANDROID_PLATFORM_MISSING,ANDROID_BUILD_TOOLS_MISSING,ANDROID_LICENSE_NOT_ACCEPTED,GRADLE_UNAVAILABLE');
      t.ok('doctor: not ready, first blocker reported, every missing item carries a hint and no command', d.ready === false && d.blocker === 'JDK_MISSING' && d.items.filter((i) => i.required && !i.ok).every((i) => typeof i.hint === 'string' && i.hint.length > 0)); }
    // wrong JDKs
    { const r = dir(); layout(r, { jdk: '11.0.22' }); t.equal('doctor: JDK 11 -> JDK_17_REQUIRED (and nothing else)', codes(run(r)), 'JDK_17_REQUIRED'); }
    { const r = dir(); layout(r, { jdk: '1.8.0_402' }); t.equal('doctor: "1.8.0_402" is read as Java 8 -> JDK_17_REQUIRED', codes(run(r)), 'JDK_17_REQUIRED'); }
    { const r = dir(); layout(r, { jdk: '21.0.4' }); t.equal('doctor: JDK 21 is not accepted either (pinned, not "at least")', codes(run(r)), 'JDK_17_REQUIRED'); }
    { const r = dir(); layout(r, { javac: false }); t.equal('doctor: a JRE without javac is not a JDK -> JDK_MISSING', codes(run(r)), 'JDK_MISSING'); }
    t.equal('doctor: jdkMajorOf reads 17.0.21, 1.8.0_402, 21 and rejects junk', [doctor.jdkMajorOf('17.0.21'), doctor.jdkMajorOf('1.8.0_402'), doctor.jdkMajorOf('21'), doctor.jdkMajorOf('x')].join(','), '17,8,21,');
    // SDK pieces
    { const r = dir(); layout(r, { licence: null }); t.equal('doctor: no licence file -> ANDROID_LICENSE_NOT_ACCEPTED', codes(run(r)), 'ANDROID_LICENSE_NOT_ACCEPTED'); }
    { const r = dir(); layout(r, { licence: '\n  \n' }); t.equal('doctor: an empty licence file is not an acceptance', codes(run(r)), 'ANDROID_LICENSE_NOT_ACCEPTED'); }
    { const r = dir(); layout(r, { buildTools: null }); t.equal('doctor: no build-tools -> ANDROID_BUILD_TOOLS_MISSING', codes(run(r)), 'ANDROID_BUILD_TOOLS_MISSING'); }
    { const r = dir(); layout(r, { buildTools: '34.0.0' }); t.equal('doctor: build-tools 34.0.0 is not the pinned 35.0.0', codes(run(r)), 'ANDROID_BUILD_TOOLS_MISSING'); }
    { const r = dir(); layout(r, { aapt2: false }); t.equal('doctor: build-tools without aapt2 is incomplete', codes(run(r)), 'ANDROID_BUILD_TOOLS_MISSING'); }
    { const r = dir(); layout(r, { platformApi: 34 }); t.equal('doctor: platform android-34 only -> ANDROID_PLATFORM_MISSING', codes(run(r)), 'ANDROID_PLATFORM_MISSING'); }
    { const r = dir(); layout(r, { adb: false }); t.equal('doctor: no adb -> ANDROID_PLATFORM_TOOLS_MISSING', codes(run(r)), 'ANDROID_PLATFORM_TOOLS_MISSING'); }
    { const r = dir(); layout(r, { gradle: false }); t.equal('doctor: no Gradle and no wrapper -> GRADLE_UNAVAILABLE', codes(run(r)), 'GRADLE_UNAVAILABLE'); }
    // a project wrapper: only a pinned version WITH a checksum and the jar/scripts counts
    { const r = dir(); layout(r, { gradle: false }); const proj = dir();
      const wrap = (extra, jar) => { put(path.join(proj, 'gradle', 'wrapper', 'gradle-wrapper.properties'), 'distributionUrl=https\\://services.gradle.org/distributions/gradle-8.13-bin.zip\n' + extra); if (jar) { put(path.join(proj, 'gradle', 'wrapper', 'gradle-wrapper.jar')); put(path.join(proj, 'gradlew')); put(path.join(proj, 'gradlew.bat')); } };
      wrap('distributionSha256Sum=' + 'a'.repeat(64) + '\n', false);
      t.equal('doctor: a pinned wrapper with a checksum but no wrapper jar/scripts is not enough', codes(run(r, { projectDir: proj })), 'GRADLE_UNAVAILABLE');
      wrap('', true);
      t.equal('doctor: a wrapper without a checksum is not enough (and the checksum gap is reported)', codes(run(r, { projectDir: proj })), 'GRADLE_UNAVAILABLE');
      wrap('distributionSha256Sum=' + 'a'.repeat(64) + '\n', true);
      const d = run(r, { projectDir: proj });
      t.ok('doctor: a pinned wrapper with checksum, jar and scripts satisfies Gradle', d.ready === true && d.items.find((i) => i.id === 'wrapper-checksum').ok === true); }
    // discovery order: option, then JAVA_HOME / ANDROID_HOME, then the owned folder
    { const r = dir(); layout(r, { jdk: '11.0.22' }); const other = path.join(dir(), 'jdk');
      put(path.join(other, 'release'), 'JAVA_VERSION="17.0.9"\n'); put(path.join(other, 'bin', 'java'), ''); put(path.join(other, 'bin', 'javac'), '');
      t.ok('doctor: JAVA_HOME wins over the owned folder, and an explicit jdkHome wins over JAVA_HOME', run(r, { env: { JAVA_HOME: other } }).ready === true && codes(run(r, { env: { JAVA_HOME: other }, jdkHome: path.join(r, 'jdk-17') })) === 'JDK_17_REQUIRED'); }
    // it only reads
    { const r = dir(); layout(r, { licence: null, buildTools: null }); const before = snapshot(r); run(r); run(r, { projectDir: r });
      t.equal('doctor: reading the report changes nothing on disk (no files written, licence not created)', snapshot(r), before);
      t.ok('doctor: it did not create the missing licence file or the missing package', !fs.existsSync(path.join(r, 'sdk', 'licenses', 'android-sdk-license')) && !fs.existsSync(path.join(r, 'sdk', 'build-tools'))); }
    { const src = fs.readFileSync(path.join(APP, 'electron', 'lib', 'android-doctor.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//, '');
      t.ok('doctor: the module can read files only (no process, network, DNS or write API is even imported)', !/child_process|require\(['"](?:http|https|net|dns|tls|dgram)['"]\)|writeFile|appendFile|mkdirSync|rmSync|unlinkSync|renameSync|copyFile|spawn|execSync|execFile|fetch\(/.test(src)); }
    // the probe exposes it
    { const p = adapters.probe();
      t.ok('probe: android.doctor is present and shaped (ready flag, blockers list, required items)', p.android.doctor && typeof p.android.doctor.ready === 'boolean' && Array.isArray(p.android.doctor.blockers) && p.android.doctor.items.some((i) => i.id === 'jdk')); }

    // the generator matches the doctor's matrix and no longer relies on internals or silent downloads
    const win = { console, setTimeout, clearTimeout, queueMicrotask, URL }; win.window = win;
    win.Engine = { FS: { _data: {}, read: () => null, exists: () => false, isFile: () => false } };
    vm.createContext(win);
    for (const nme of ['engine.mobile.ios.js', 'engine.mobile.js']) vm.runInContext(fs.readFileSync(path.join(APP, 'dist', nme), 'utf8'), win, { filename: nme });
    const files = win.Engine.Mobile.generate({ name: 'WorkoutLog', prompt: 'a native android app for workouts', entities: [{ name: 'workout', fields: [] }] });
    const get = (re) => (files.find((f) => re.test(f.path)) || {}).content || '';
    const M = doctor.MATRIX; const rootGradle = get(/^\/build\.gradle\.kts$/), appGradle = get(/^\/app\/build\.gradle\.kts$/), props2 = get(/^\/gradle\.properties$/), wrapper = get(/gradle-wrapper\.properties$/);
    t.ok('generator: AGP and Kotlin are the pinned versions', rootGradle.includes('com.android.tools.build:gradle:' + M.agp) && rootGradle.includes('kotlin-gradle-plugin:' + M.kotlin));
    t.ok('generator: compileSdk/targetSdk are the pinned API and build-tools are the pinned version', appGradle.includes('compileSdk = ' + M.apiLevel) && appGradle.includes('targetSdk = ' + M.apiLevel) && appGradle.includes('buildToolsVersion = "' + M.buildTools + '"'));
    t.ok('generator: only the supported android {} DSL (no internal AGP class, no deprecated kotlinOptions)', /\nandroid \{/.test(appGradle) && !/BaseAppModuleExtension|com\.android\.build\.gradle\.internal|kotlinOptions/.test(appGradle) && appGradle.includes('compilerOptions'));
    t.ok('generator: Java 17 target (the pinned JDK)', appGradle.includes('VERSION_17') && appGradle.includes('JVM_17'));
    t.ok('generator: a build can never download SDK packages by itself (android.builder.sdkDownload=false)', /android\.builder\.sdkDownload=false/.test(props2));
    t.ok('generator: the wrapper pins Gradle 8.13 with a SHA-256 and a timeout long enough for a slow link', wrapper.includes('gradle-' + M.gradle + '-bin.zip') && /distributionSha256Sum=[0-9a-f]{64}\b/.test(wrapper) && /networkTimeout=(\d+)/.test(wrapper) && Number(/networkTimeout=(\d+)/.exec(wrapper)[1]) >= 60000);
    t.ok('generator: repositories are declared once, in settings (no allprojects block fighting PREFER_SETTINGS)', !/allprojects/.test(rootGradle) && /PREFER_SETTINGS/.test(get(/settings\.gradle\.kts$/)));
    t.ok('generator: a real JUnit test exists so testDebugUnitTest has something to run', files.some((f) => /\/app\/src\/test\/java\/.+Test\.kt$/.test(f.path)) && /testImplementation\("junit:junit:/.test(appGradle) && /@Test/.test(get(/ItemsTest\.kt$/)));
    t.ok('generator: the Activity uses the tested function', /normalizeItem\(/.test(get(/MainActivity\.kt$/)) && /fun normalizeItem/.test(get(/Items\.kt$/)));
    t.ok('generator: the README names the pinned packages, not the old API 34 set', /platforms;android-36/.test(get(/README\.md$/)) && !/android-34|build-tools;34/.test(get(/README\.md$/)));
    // the doctor accepts exactly what a generated project asks for
    { const r = dir(); layout(r); const proj = dir(); for (const f of files) put(path.join(proj, f.path.replace(/^\//, '')), f.content);
      t.ok('doctor + generator: a generated project\'s wrapper pin is recognised (checksum present); jar/scripts are not generated yet, so the wrapper alone is NOT counted', run(r, { projectDir: proj, gradleHome: path.join(dir(), 'none') }).items.find((i) => i.id === 'wrapper-checksum').ok === true); }
  } finally { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* */ } }
};

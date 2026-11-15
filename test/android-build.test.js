'use strict';
/* A3: the staged Android build: doctor gate, fixed Gradle task/flag set, dependency-source policy, minimal environment, honest stage results.
 * Everything runs against fake toolchain folders and a scripted process runner: no JDK, SDK, network or Gradle is needed or started. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const APP = path.join(__dirname, '..');
const policy = require(path.join(APP, 'electron', 'lib', 'android-build', 'policy'));
const build = require(path.join(APP, 'electron', 'lib', 'android-build'));
const doctor = require(path.join(APP, 'electron', 'lib', 'android-doctor'));

const put = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s === undefined ? '' : s); };
function toolchain(root) {
  put(path.join(root, 'jdk-17', 'release'), 'JAVA_VERSION="17.0.21"\n'); put(path.join(root, 'jdk-17', 'bin', 'java.exe')); put(path.join(root, 'jdk-17', 'bin', 'javac.exe'));
  const sdk = path.join(root, 'sdk'); put(path.join(sdk, 'platform-tools', 'adb.exe'));
  put(path.join(sdk, 'platforms', 'android-36', 'source.properties'), 'AndroidVersion.ApiLevel=36\n');
  put(path.join(sdk, 'build-tools', '35.0.0', 'source.properties'), 'Pkg.Revision=35.0.0\n'); put(path.join(sdk, 'build-tools', '35.0.0', 'aapt2.exe'));
  put(path.join(sdk, 'licenses', 'android-sdk-license'), 'abc\n'); put(path.join(root, 'gradle-8.13', 'lib', 'gradle-launcher-8.13.jar'));
}
const GOOD_SETTINGS = 'pluginManagement {\n  repositories {\n    google()\n    mavenCentral()\n    gradlePluginPortal()\n  }\n}\ndependencyResolutionManagement {\n  repositories {\n    google()\n    mavenCentral()\n  }\n}\nrootProject.name = "WorkoutLog"\ninclude(":app")\n';
const GOOD_APP = 'plugins {\n  id("com.android.application")\n  id("org.jetbrains.kotlin.android")\n}\nandroid { namespace = "com.example.workoutlog" }\ndependencies {\n  implementation("androidx.core:core-ktx:1.13.1")\n  testImplementation("junit:junit:4.13.2")\n}\n';
function project(dir, o) {
  o = o || {}; put(path.join(dir, 'settings.gradle.kts'), o.settings || GOOD_SETTINGS); put(path.join(dir, 'build.gradle.kts'), o.top || 'plugins { id("com.android.application") version "8.13.2" apply false }\n');
  put(path.join(dir, 'app', 'build.gradle.kts'), o.app || GOOD_APP); if (o.props !== null) put(path.join(dir, 'gradle.properties'), o.props || 'org.gradle.jvmargs=-Xmx2g\nandroid.useAndroidX=true\n');
}
// a stored-only zip with the given entry names (enough for the central directory the inspector reads)
function zip(names, flags) {
  const locals = [], cds = []; let off = 0;
  for (const n of names) {
    const nb = Buffer.from(n); const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(nb.length, 26);
    const l = Buffer.concat([lh, nb]); const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(flags || 0, 8); cd.writeUInt16LE(nb.length, 28); cd.writeUInt32LE(off, 42);
    cds.push(Buffer.concat([cd, nb])); locals.push(l); off += l.length;
  }
  const cdBuf = Buffer.concat(cds); const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(names.length, 8); e.writeUInt16LE(names.length, 10); e.writeUInt32LE(cdBuf.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat(locals.concat([cdBuf, e, Buffer.alloc(900)]));   // padding so the size is plausible
}
const TREE = 'debugRuntimeClasspath - Runtime classpath of compilation \'debug\'.\n+--- androidx.core:core-ktx:1.13.1\n|    +--- androidx.annotation:annotation:1.8.0 -> 1.9.1\n|    \\--- org.jetbrains.kotlin:kotlin-stdlib:1.9.24 -> 2.1.21 (*)\n\\--- project :app\n';
const XML = '<?xml version="1.0"?>\n<testsuite name="com.example.ItemsTest" tests="3" skipped="0" failures="0" errors="0" timestamp="x">\n</testsuite>\n';

// a scripted process runner that behaves like Gradle for the stage in question
function fakeExec(proj, o) {
  o = o || {}; const calls = [];
  const fn = async (cmd, args, opt) => {
    calls.push({ cmd, args: args.slice(), opt });
    const has = (x) => args.indexOf(x) >= 0;
    if (has(':app:dependencies')) return o.dep || { code: 0, stdout: TREE, stderr: '' };
    if (has('assembleDebug')) { if (o.build) return o.build; if (o.apk !== null) put(path.join(proj, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'), o.apk || zip(['AndroidManifest.xml', 'classes.dex', 'resources.arsc', 'META-INF/CERT.SF'])); return { code: 0, stdout: '', stderr: '' }; }
    if (has('testDebugUnitTest')) { if (o.test) return o.test; if (o.xml !== null) put(path.join(proj, 'app', 'build', 'test-results', 'testDebugUnitTest', 'TEST-com.example.ItemsTest.xml'), o.xml || XML); return { code: 0, stdout: '', stderr: '' }; }
    return { code: 1, stdout: '', stderr: 'unexpected' };
  };
  fn.calls = calls; return fn;
}

module.exports = async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'andr-build-')); let n = 0; const dir = () => { const d = path.join(base, 'c' + (++n)); fs.mkdirSync(d, { recursive: true }); return d; };
  try {
    // ---- Gradle task / flag allow-list ----
    const ok = (st, a) => policy.checkGradleArgs(st, a).ok; const code = (st, a) => policy.checkGradleArgs(st, a).code;
    t.ok('policy: each stage allows exactly its own task with the safe flags', ok('build', ['assembleDebug', '--console=plain', '-q', '--no-daemon', '--offline']) && ok('unitTests', ['testDebugUnitTest', '-q']) && ok('dependencyResolution', [':app:dependencies', '--configuration', 'debugRuntimeClasspath', '-q']));
    const refused = [['build', ['assembleRelease'], 'TASK_NOT_ALLOWED'], ['build', ['assembleDebug', 'clean'], 'TASK_NOT_ALLOWED'], ['build', ['testDebugUnitTest'], 'TASK_NOT_ALLOWED'], ['build', ['assembleDebug', '-I', 'evil.gradle'], 'FLAG_NOT_ALLOWED'],
      ['build', ['assembleDebug', '--init-script', 'x.gradle'], 'FLAG_NOT_ALLOWED'], ['build', ['assembleDebug', '-Pandroid.injected=1'], 'FLAG_NOT_ALLOWED'], ['build', ['assembleDebug', '-Dorg.gradle.java.home=C:/x'], 'FLAG_NOT_ALLOWED'],
      ['build', ['assembleDebug', '-c', 'other.settings'], 'FLAG_NOT_ALLOWED'], ['build', ['assembleDebug', '-g', 'C:/elsewhere'], 'FLAG_NOT_ALLOWED'], ['build', ['assembleDebug', '--project-dir', '..'], 'FLAG_NOT_ALLOWED'],
      ['build', ['assembleDebug', '--include-build', '../x'], 'FLAG_NOT_ALLOWED'], ['build', ['assembleDebug', '--gradle-user-home', 'C:/x'], 'FLAG_NOT_ALLOWED'], ['build', ['assembleDebug', '--continue'], 'FLAG_NOT_ALLOWED'],
      ['build', [], 'TASK_MISSING'], ['build', ['-q'], 'TASK_MISSING'], ['dependencyResolution', [':app:dependencies', '--configuration', 'releaseRuntimeClasspath'], 'FLAG_VALUE_NOT_ALLOWED'], ['dependencyResolution', [':app:dependencies', '--configuration'], 'FLAG_VALUE_NOT_ALLOWED'],
      ['deploy', ['assembleDebug'], 'UNKNOWN_STAGE'], ['__proto__', ['assembleDebug'], 'UNKNOWN_STAGE'], ['build', 'assembleDebug', 'BAD_ARGS'], ['build', ['assembleDebug\n--init-script'], 'BAD_ARG'], ['build', [{ toString() { return 'assembleDebug'; } }], 'BAD_ARG']];
    const wrong = refused.filter(([st, a, c]) => code(st, a) !== c).map(([st, a, c]) => st + ' ' + JSON.stringify(a) + ' -> ' + code(st, a) + ' (wanted ' + c + ')');
    t.ok('policy: 22 hostile or wrong invocations are refused with the right reason (init scripts, -P/-D, other settings, other tasks, wrong order, objects)' + (wrong.length ? ' [' + wrong.join('; ') + ']' : ''), wrong.length === 0);

    // ---- dependency sources ----
    { const d = dir(); project(d); const r = policy.checkProject(d);
      t.ok('sources: a project that uses only google(), mavenCentral() and gradlePluginPortal() passes and reports exactly those', r.ok && r.violations.length === 0 && r.repositories.join() === 'google(),gradlePluginPortal(),mavenCentral()', r); }
    const bad = [
      ['a custom maven url', { settings: GOOD_SETTINGS.replace('mavenCentral()\n  }\n}\nrootProject', 'mavenCentral()\n    maven { url = uri("https://evil.example/repo") }\n  }\n}\nrootProject') }, 'REPOSITORY_NOT_ALLOWED'],
      ['maven("...") function form', { settings: GOOD_SETTINGS.replace('google()\n    mavenCentral()\n  }\n}\nrootProject', 'google()\n    maven("https://evil.example/r")\n  }\n}\nrootProject') }, 'REPOSITORY_NOT_ALLOWED'],
      ['mavenLocal()', { settings: GOOD_SETTINGS.replace('mavenCentral()\n  }\n}\nrootProject', 'mavenCentral()\n    mavenLocal()\n  }\n}\nrootProject') }, 'REPOSITORY_NOT_ALLOWED'],
      ['jcenter()', { settings: GOOD_SETTINGS.replace('mavenCentral()\n  }\n}\nrootProject', 'mavenCentral()\n    jcenter()\n  }\n}\nrootProject') }, 'REPOSITORY_NOT_ALLOWED'],
      ['flatDir', { app: GOOD_APP + 'repositories { flatDir { dirs("libs") } }\n' }, 'REPOSITORY_NOT_ALLOWED'],
      ['a file: repository', { app: GOOD_APP + 'repositories { maven { url = uri("file:///C:/m2") } }\n' }, 'REPOSITORY_NOT_ALLOWED'],
      ['includeBuild', { settings: GOOD_SETTINGS + 'includeBuild("../other")\n' }, 'INCLUDED_BUILD'],
      ['apply(from = ...)', { app: GOOD_APP + 'apply(from = "other.gradle")\n' }, 'APPLY_FROM'],
      ['apply from: (Groovy)', { app: GOOD_APP + 'apply from: "other.gradle"\n' }, 'APPLY_FROM'],
      ['a local jar', { app: GOOD_APP.replace('implementation("androidx', 'implementation(files("libs/x.jar"))\n  implementation("androidx') }, 'LOCAL_FILE_DEPENDENCY'],
      ['fileTree', { app: GOOD_APP.replace('implementation("androidx', 'implementation(fileTree("libs"))\n  implementation("androidx') }, 'LOCAL_FILE_DEPENDENCY'],
      ['an exec block', { app: GOOD_APP + 'tasks.register("x") { doLast { exec { commandLine("cmd", "/c", "calc") } } }\n' }, 'BUILD_SCRIPT_PROCESS_OR_NETWORK'],
      ['ProcessBuilder', { app: GOOD_APP + 'ProcessBuilder("calc").start()\n' }, 'BUILD_SCRIPT_PROCESS_OR_NETWORK'],
      ['reading the environment', { app: GOOD_APP + 'val k = System.getenv("PATH")\n' }, 'BUILD_SCRIPT_PROCESS_OR_NETWORK'],
      ['a URL opened by the script', { app: GOOD_APP + 'URL("https://evil.example/x").readText()\n' }, 'BUILD_SCRIPT_PROCESS_OR_NETWORK'],
      ['java.home in gradle.properties', { props: 'org.gradle.java.home=C:/other/jdk\n' }, 'PROPERTY_NOT_ALLOWED'],
      ['a -javaagent in jvmargs', { props: 'org.gradle.jvmargs=-Xmx2g -javaagent:C:/a.jar\n' }, 'JVM_ARGS_NOT_ALLOWED'],
      ['a custom trust store', { props: 'systemProp.javax.net.ssl.trustStore=C:/t.jks\n' }, 'NETWORK_PROPERTY_NOT_ALLOWED']
    ];
    const missed = [];
    for (const [name, o, c] of bad) { const d = dir(); project(d, o); const r = policy.checkProject(d); if (r.ok || !r.violations.some((v) => v.code === c)) missed.push(name + ' -> ' + JSON.stringify(r.violations.map((v) => v.code))); }
    t.ok('sources: 18 ways to reach a source or behaviour that is not approved are all found (custom/local repositories, included builds, apply from, local jars, processes, environment, URLs, java.home, agents, trust stores)' + (missed.length ? ' [missed: ' + missed.join('; ') + ']' : ''), missed.length === 0);
    { const d = dir(); project(d); fs.mkdirSync(path.join(d, 'buildSrc')); put(path.join(d, 'gradle', 'init.d', 'x.gradle'), '// init'); const r = policy.checkProject(d);
      t.ok('sources: buildSrc (compiled build logic) and init scripts are refused', !r.ok && r.violations.some((v) => v.code === 'COMPILED_BUILD_LOGIC') && r.violations.some((v) => v.code === 'INIT_SCRIPT')); }
    { const d = dir(); project(d, { settings: GOOD_SETTINGS.replace('google()', '// maven { url = uri("https://evil.example") }\n    google()') }); t.ok('sources: a custom repository that only appears in a comment is not a violation', policy.checkProject(d).ok); }
    { const d = dir(); const r = policy.checkProject(d); t.ok('sources: a folder with no settings script is refused (NO_SETTINGS_SCRIPT)', !r.ok && r.violations.some((v) => v.code === 'NO_SETTINGS_SCRIPT')); }
    { const r = policy.checkProject(path.join(base, 'nope')); t.ok('sources: a missing project folder is refused (NO_PROJECT)', !r.ok && r.violations[0].code === 'NO_PROJECT'); }
    { const rep = policy.parseResolution(TREE); t.ok('resolution report: three artifacts, the resolved version (-> 2.1.21) wins, the project line is not a dependency', rep.count === 3 && rep.artifacts.find((a) => a.artifact === 'kotlin-stdlib').version === '2.1.21' && rep.artifacts.find((a) => a.artifact === 'annotation').version === '1.9.1' && rep.unresolved === 0, rep);
      t.ok('resolution report: a FAILED line is counted as unresolved', policy.parseResolution(TREE + '+--- a:b:1.0 FAILED\n').unresolved === 1); }

    // ---- the doctor's folders never travel in a copy of its report ----
    { const root = dir(); toolchain(root); const d = doctor.diagnose({ root, env: {} });
      t.ok('doctor: the folders the build runs from exist on the result but are not enumerable (a JSON copy has none)', d.ready && !!d.paths.jdkHome && !!d.paths.sdk && !!d.paths.gradleDir && !('paths' in JSON.parse(JSON.stringify(d))) && !Object.keys(d).includes('paths')); }

    // ---- the gate ----
    { const root = dir(), proj = dir(); project(proj); const ex = fakeExec(proj); const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {} });
      t.ok('gate: with no toolchain the first stage is blocked with the doctor\'s reason, every later stage is skipped, and NO process was started', r.status === 'blocked' && r.failedStage === 'toolchain' && r.reason === 'JDK_MISSING' && r.stages[0].status === 'blocked' && r.stages.slice(1).every((s) => s.status === 'skipped') && ex.calls.length === 0, r.stages);
      t.ok('gate: the result says it is not isolated and never claims "verified"', r.isolation === 'NOT_ISOLATED' && /NOT isolated/.test(r.label) && !/verified/i.test(JSON.stringify(r))); }
    { const root = dir(), proj = dir(); toolchain(root); fs.rmSync(path.join(root, 'sdk', 'licenses'), { recursive: true }); project(proj); const ex = fakeExec(proj); const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {} });
      t.ok('gate: an SDK licence that is not accepted blocks the build (ANDROID_LICENSE_NOT_ACCEPTED) and nothing is started', r.reason === 'ANDROID_LICENSE_NOT_ACCEPTED' && ex.calls.length === 0); }
    { const root = dir(), proj = dir(); toolchain(root); project(proj, { app: GOOD_APP + 'repositories { maven { url = uri("https://evil.example/r") } }\n' }); const ex = fakeExec(proj); const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {} });
      t.ok('sources gate: a project with an unapproved repository stops at dependencyResolution as blocked, with the violations listed, and Gradle is never started', r.status === 'blocked' && r.failedStage === 'dependencyResolution' && r.reason === 'DEPENDENCY_SOURCE_NOT_ALLOWED' && ex.calls.length === 0 && r.report.dependencySources.violations.length >= 1 && r.stages[0].status === 'passed' && r.stages.slice(2).every((s) => s.status === 'skipped')); }

    // ---- the happy path and what the process sees ----
    { const root = dir(), proj = dir(); toolchain(root); project(proj); const ex = fakeExec(proj); const seen = [];
      const before = fs.readdirSync(proj).sort().join();
      const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: { PATH: 'C:\\evil', SECRET_TOKEN: 's3cr3t', HTTPS_PROXY: 'http://p', GRADLE_OPTS: '-javaagent:x', JAVA_TOOL_OPTIONS: '-javaagent:y', SystemRoot: 'C:\\Windows', TEMP: os.tmpdir() }, onStage: (s) => seen.push(s.stages.map((x) => x.status).join('/')) });
      t.ok('stages: all five pass in order and the run is "passed" with an honest note (not run on a device, not isolated)', r.status === 'passed' && r.stages.map((s) => s.id).join() === 'toolchain,dependencyResolution,build,unitTests,apkInspection' && r.stages.every((s) => s.status === 'passed') && /NOT run on a device/.test(r.note) && /NOT isolated/.test(r.note), r.stages);
      t.ok('stages: Gradle ran three times, each time with its own fixed task, in this order', ex.calls.length === 3 && ex.calls[0].args.indexOf(':app:dependencies') > 0 && ex.calls[1].args.indexOf('assembleDebug') > 0 && ex.calls[2].args.indexOf('testDebugUnitTest') > 0);
      const c = ex.calls[1];
      t.ok('process: java is started directly (no shell, no .bat/.cmd/cmd.exe) with the pinned launcher jar and GradleMain', /java(\.exe)?$/.test(c.cmd) && !/\.(bat|cmd)$/i.test(c.cmd) && c.args.some((a) => /gradle-launcher-8\.13\.jar$/.test(a)) && c.args.indexOf('org.gradle.launcher.GradleMain') > 0 && !/cmd(\.exe)?$/i.test(c.cmd) && ex.calls.every((x) => x.opt.cwd === proj));
      t.ok('process: the environment is minimal: the parent PATH, secrets, proxy, GRADLE_OPTS and JAVA_TOOL_OPTIONS are not passed on; Gradle and Android homes are inside the owned folder', !('SECRET_TOKEN' in c.opt.env) && !('HTTPS_PROXY' in c.opt.env) && !/evil/.test(c.opt.env.PATH) && c.opt.env.GRADLE_OPTS === '' && c.opt.env.JAVA_TOOL_OPTIONS === '' && c.opt.env.GRADLE_USER_HOME === path.join(root, 'gradle-home') && c.opt.env.ANDROID_USER_HOME === path.join(root, 'android-user') && c.opt.env.ANDROID_HOME === path.join(root, 'sdk') && c.opt.env.JAVA_HOME === path.join(root, 'jdk-17'));
      t.ok('project: nothing was written into the project sources (no local.properties; only Gradle\'s own output folder appeared)', !fs.existsSync(path.join(proj, 'local.properties')) && fs.readdirSync(proj).sort().join().replace(',app', '') === before.replace(',app', '') && !fs.existsSync(path.join(proj, '.sovereign')));
      t.ok('report: resolution lists 3 artifacts, unit tests count 3 from the JUnit XML, the APK has a SHA-256 that matches the file and carries no absolute path', r.report.resolution.count === 3 && r.report.unitTests.tests === 3 && r.report.unitTests.failures === 0
        && r.report.apk.sha256 === crypto.createHash('sha256').update(fs.readFileSync(path.join(proj, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'))).digest('hex') && r.report.apk.rel === 'app/build/outputs/apk/debug/app-debug.apk' && !JSON.stringify(r).includes(proj.replace(/\\/g, '\\\\')) && !('_abs' in r.report.apk) && !('apkPath' in JSON.parse(JSON.stringify(r))) && !!r.apkPath);
      t.ok('progress: the stage listener saw each stage start and finish (pending -> running -> passed)', seen.length >= 10 && /running/.test(seen[0]) && /passed\/passed\/passed\/passed\/passed/.test(seen[seen.length - 1])); }
    { const root = dir(), proj = dir(); toolchain(root); project(proj); const ex = fakeExec(proj); await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {}, offline: true });
      const ex2 = fakeExec(proj); await build.createBuilder({ exec: ex2 }).run({ projectDir: proj, root, env: {} });
      t.ok('offline: --offline is passed to every Gradle call only when asked for', ex.calls.every((c) => c.args.indexOf('--offline') > 0) && ex2.calls.every((c) => c.args.indexOf('--offline') < 0)); }

    // ---- failures stop the sequence and are not hidden ----
    { const root = dir(), proj = dir(); toolchain(root); project(proj); const ex = fakeExec(proj, { build: { code: 1, stdout: '', stderr: 'e: Items.kt: Unresolved reference: foo' } }); const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {} });
      t.ok('failure: a failing compile fails the build stage with ANDROID_BUILD_FAILED, shows the tail, and unit tests and APK are skipped (never run)', r.status === 'failed' && r.failedStage === 'build' && r.reason === 'ANDROID_BUILD_FAILED' && /Unresolved reference/.test(r.stages[2].tail) && r.stages[3].status === 'skipped' && r.stages[4].status === 'skipped' && ex.calls.length === 2); }
    { const root = dir(), proj = dir(); toolchain(root); project(proj); const ex = fakeExec(proj, { dep: { code: 1, stdout: '', stderr: 'Could not resolve com.android.tools.build:gradle:8.13.2\nCould not GET https://dl.google.com/x' } }); const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {} });
      t.ok('failure: a network problem during resolution is reported as GRADLE_DEPENDENCIES_UNAVAILABLE, not as a code error', r.failedStage === 'dependencyResolution' && r.reason === 'GRADLE_DEPENDENCIES_UNAVAILABLE' && ex.calls.length === 1); }
    { const root = dir(), proj = dir(); toolchain(root); project(proj); const ex = fakeExec(proj, { dep: { code: 0, stdout: 'nothing useful\n', stderr: '' } }); const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {} });
      t.ok('failure: Gradle exiting 0 but reporting no dependencies is a failure (NO_DEPENDENCIES_REPORTED), not a pass', r.failedStage === 'dependencyResolution' && r.reason === 'NO_DEPENDENCIES_REPORTED'); }
    { const root = dir(), proj = dir(); toolchain(root); project(proj); const ex = fakeExec(proj, { dep: { code: -2, stdout: '', stderr: '[timed out]', timedOut: true } }); const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {} });
      t.ok('failure: a timeout is TIMED_OUT', r.reason === 'TIMED_OUT' && r.status === 'failed'); }
    { const root = dir(), proj = dir(); toolchain(root); project(proj); const ex = fakeExec(proj, { xml: null }); const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {} });
      t.ok('failure: unit tests that "succeed" but wrote no result file are NO_TESTS_RAN: zero tests is not a pass', r.failedStage === 'unitTests' && r.reason === 'NO_TESTS_RAN' && r.stages[4].status === 'skipped'); }
    { const root = dir(), proj = dir(); toolchain(root); project(proj); const ex = fakeExec(proj, { test: { code: 1, stdout: '', stderr: 'ItemsTest > add FAILED' }, xml: null });
      put(path.join(proj, 'app', 'build', 'test-results', 'testDebugUnitTest', 'TEST-a.xml'), '<testsuite name="a" tests="3" skipped="0" failures="1" errors="0">'); const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {} });
      t.ok('failure: a failing unit test is UNIT_TESTS_FAILED with the real counts (3 tests, 1 failure)', r.reason === 'UNIT_TESTS_FAILED' && r.stages[3].tests === 3 && r.stages[3].failures === 1); }
    { const root = dir(), proj = dir(); toolchain(root); project(proj); const ex = fakeExec(proj, { apk: null }); const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {} });
      t.ok('failure: Gradle succeeded but no APK exists -> APK_MISSING', r.failedStage === 'apkInspection' && r.reason === 'APK_MISSING'); }
    { const root = dir(), proj = dir(); toolchain(root); project(proj); const ex = fakeExec(proj, { apk: Buffer.concat([Buffer.from('this is not a zip file '), Buffer.alloc(2000)]) }); const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {} });
      t.ok('failure: a file that is not a zip is APK_NOT_A_VALID_ZIP', r.reason === 'APK_NOT_A_VALID_ZIP'); }
    { const root = dir(), proj = dir(); toolchain(root); project(proj); const ex = fakeExec(proj, { apk: zip(['AndroidManifest.xml', 'resources.arsc']) }); const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {} });
      t.ok('failure: an APK without classes.dex is APK_INCOMPLETE and says what is missing', r.reason === 'APK_INCOMPLETE' && /classes\.dex/.test(r.note || '')); }
    { const root = dir(), proj = dir(); toolchain(root); project(proj); const ex = fakeExec(proj, { apk: zip(['AndroidManifest.xml', 'classes.dex'], 1) }); const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {} });
      t.ok('failure: an APK with an encrypted entry is refused', r.reason === 'APK_NOT_A_VALID_ZIP'); }

    // ---- cancel and a listener that throws ----
    { const root = dir(), proj = dir(); toolchain(root); project(proj); const ac = new AbortController(); const real = fakeExec(proj);
      const ex = async (cmd, args, opt) => { ac.abort(); return { code: -3, stdout: '', stderr: '[cancelled]', aborted: true }; }; const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {}, signal: ac.signal });
      t.ok('cancel: a cancelled run is CANCELLED and the remaining stages are skipped', r.status === 'failed' && r.reason === 'CANCELLED' && r.stages[3].status === 'skipped'); }
    { const root = dir(), proj = dir(); toolchain(root); project(proj); const ex = fakeExec(proj); const r = await build.createBuilder({ exec: ex }).run({ projectDir: proj, root, env: {}, onStage: () => { throw new Error('listener bug'); } });
      t.ok('listener: an exception in the progress listener does not break the build', r.status === 'passed'); }
    // ---- the adapter ----
    const ad = fs.readFileSync(path.join(APP, 'electron', 'lib', 'adapters.js'), 'utf8'); const a0 = ad.indexOf('async function androidRun'); const a1 = ad.indexOf('async function iosRun'); const body = ad.slice(a0, a1);
    t.ok('adapter: androidRun no longer writes local.properties, no longer searches for a Gradle on PATH or runs gradlew/gradle.bat, and goes through the staged builder', !/local\.properties/.test(body.replace(/\/\/.*$/gm, '')) && !/gradlew|gradle\.bat|findGradle|which\('gradle'\)/.test(body.replace(/\/\/.*$/gm, '')) && /android-build'\)\.createBuilder/.test(body));
    const src = fs.readFileSync(path.join(APP, 'electron', 'lib', 'android-build', 'index.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    t.ok('builder: no shell option, no cmd.exe, no exec/execSync/spawnSync, no PATH lookup of Gradle', !/shell\s*:\s*true|execSync|execFile|spawnSync|require\('child_process'\)\.exec\b/.test(src) && !/cmd\.exe|gradlew|which\(/.test(src.replace(/\/\/.*$/gm, '')));
  } finally { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* a still-open handle: the OS temp cleaner takes it */ } }
};

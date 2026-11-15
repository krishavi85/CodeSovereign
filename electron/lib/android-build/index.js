'use strict';
/* A3 stage model for an Android build. Five stages, in order, each with its own status and evidence:
 *   toolchain -> dependencyResolution -> build -> unitTests -> apkInspection
 * `toolchain` is the doctor as a GATE: when the pinned JDK/SDK/Gradle/licence are not all present nothing else starts (no network, no process).
 * Gradle is started DIRECTLY (java -classpath gradle-launcher.jar ... GradleMain: what gradle.bat does), never through a shell or a .bat, with a
 * minimal environment, and only with the fixed task/flag combinations of policy.js. Nothing is written into the project's source: AGP finds the SDK
 * through ANDROID_HOME (no local.properties). The result is labelled "built / unit-tested, NOT isolated": it runs the project's own build scripts
 * with the user's rights. It is never called "verified". */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const doctor = require('../android-doctor');
const policy = require('./policy');

const STAGES = Object.freeze(['toolchain', 'dependencyResolution', 'build', 'unitTests', 'apkInspection']);
const LABEL = 'built / unit-tested, NOT isolated (the project\'s own build scripts ran with your user rights)';
const MAX_OUT = 4 * 1024 * 1024;
const TIMEOUT = { dependencyResolution: 12 * 60 * 1000, build: 25 * 60 * 1000, unitTests: 15 * 60 * 1000 };

/* ---------------- the APK: a read-only look at the zip central directory ---------------- */
function listZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) return { ok: false, code: 'NOT_A_ZIP' };
  let eocd = -1; for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) { if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; } }
  if (eocd < 0) return { ok: false, code: 'NO_END_RECORD' };
  const total = buf.readUInt16LE(eocd + 10), size = buf.readUInt32LE(eocd + 12), off = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || size === 0xffffffff || off === 0xffffffff) return { ok: false, code: 'ZIP64_NOT_SUPPORTED' };
  if (off + size > eocd || total > 100000) return { ok: false, code: 'BAD_DIRECTORY' };
  const names = []; let p = off;
  for (let i = 0; i < total; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) return { ok: false, code: 'BAD_ENTRY' };
    const flags = buf.readUInt16LE(p + 8), n = buf.readUInt16LE(p + 28), x = buf.readUInt16LE(p + 30), c = buf.readUInt16LE(p + 32);
    if (flags & 1) return { ok: false, code: 'ENCRYPTED_ENTRY' };
    if (p + 46 + n > buf.length) return { ok: false, code: 'BAD_ENTRY' };
    names.push(buf.toString('utf8', p + 46, p + 46 + n)); p += 46 + n + x + c;
  }
  return { ok: true, names };
}

function inspectApk(projectDir) {
  const apk = path.join(projectDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');       // the one fixed output path: no filesystem search
  let st; try { st = fs.lstatSync(apk); } catch (_) { return { ok: false, code: 'APK_MISSING', note: 'app/build/outputs/apk/debug/app-debug.apk was not produced' }; }
  if (!st.isFile()) return { ok: false, code: 'APK_NOT_A_FILE' };
  if (st.size < 1024 || st.size > 200 * 1024 * 1024) return { ok: false, code: 'APK_SIZE_IMPLAUSIBLE', bytes: st.size };
  const buf = fs.readFileSync(apk); const z = listZip(buf);
  if (!z.ok) return { ok: false, code: 'APK_NOT_A_VALID_ZIP', reason: z.code, bytes: st.size };
  const need = ['AndroidManifest.xml', 'classes.dex']; const missing = need.filter((n) => z.names.indexOf(n) < 0);
  const entries = z.names.length;
  return { ok: missing.length === 0, code: missing.length ? 'APK_INCOMPLETE' : null, missing, bytes: st.size, entries, sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    hasResources: z.names.indexOf('resources.arsc') >= 0, dex: z.names.filter((n) => /^classes\d*\.dex$/.test(n)).length, rel: 'app/build/outputs/apk/debug/app-debug.apk', _abs: apk };
}

function testCounts(projectDir) { // JUnit XML written by Gradle: real counts, not a claim
  const dir = path.join(projectDir, 'app', 'build', 'test-results', 'testDebugUnitTest'); let tests = 0, failures = 0, errors = 0, skipped = 0, files = 0;
  let names = []; try { names = fs.readdirSync(dir).filter((n) => /\.xml$/.test(n)); } catch (_) { /* none */ }
  for (const n of names.slice(0, 200)) {
    let head = ''; try { head = fs.readFileSync(path.join(dir, n), 'utf8').slice(0, 2000); } catch (_) { continue; }
    const m = /<testsuite\b[^>]*>/.exec(head); if (!m) continue; files++;
    const g = (k) => { const x = new RegExp('\\b' + k + '="(\\d+)"').exec(m[0]); return x ? Number(x[1]) : 0; };
    tests += g('tests'); failures += g('failures'); errors += g('errors'); skipped += g('skipped');
  }
  return { suites: files, tests, failures, errors, skipped };
}

/* ---------------- processes ---------------- */
function defaultExec(cmd, args, o) {
  return new Promise((resolve) => {
    let child; try { child = spawn(cmd, args, { cwd: o.cwd, env: o.env, windowsHide: true, shell: false }); } catch (e) { return resolve({ code: -1, stdout: '', stderr: String(e && e.message || e), spawnError: true }); }
    let out = '', err = '', done = false;
    const kill = () => { try { require('../killtree').killTree(child); } catch (_) { try { child.kill(); } catch (__) { /* gone */ } } };
    const timer = setTimeout(() => { done = true; kill(); setTimeout(() => resolve({ code: -2, stdout: out, stderr: err + '\n[timed out]', timedOut: true }), 500); }, o.timeoutMs);
    const onAbort = () => { done = true; clearTimeout(timer); kill(); setTimeout(() => resolve({ code: -3, stdout: out, stderr: err + '\n[cancelled]', aborted: true }), 500); };
    if (o.signal) { if (o.signal.aborted) return onAbort(); o.signal.addEventListener('abort', onAbort, { once: true }); }
    child.stdout && child.stdout.on('data', (d) => { if (out.length < MAX_OUT) out += d; });
    child.stderr && child.stderr.on('data', (d) => { if (err.length < MAX_OUT) err += d; });
    child.on('error', (e) => { err += String(e && e.message || e); });
    child.on('close', (code) => { if (done) return; clearTimeout(timer); resolve({ code: code == null ? -1 : code, stdout: out, stderr: err }); });
  });
}

function buildEnv(paths, root, base) {
  const e = base || process.env; const sys = e.SystemRoot || e.windir || '';
  const env = { JAVA_HOME: paths.jdkHome, ANDROID_HOME: paths.sdk, ANDROID_SDK_ROOT: paths.sdk, GRADLE_USER_HOME: path.join(root, 'gradle-home'), ANDROID_USER_HOME: path.join(root, 'android-user'),
    PATH: [path.join(paths.jdkHome, 'bin')].concat(sys ? [path.join(sys, 'System32')] : []).join(path.delimiter), TEMP: e.TEMP || os.tmpdir(), TMP: e.TMP || e.TEMP || os.tmpdir(), GRADLE_OPTS: '', JAVA_TOOL_OPTIONS: '' };
  for (const k of ['SystemRoot', 'windir', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'HOME']) { if (e[k]) env[k] = e[k]; }   // no secrets, no proxy variables, no other PATH entries
  return env;
}

function gradleCommand(paths, gradleArgs) {
  const java = path.join(paths.jdkHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  const jar = path.join(paths.gradleDir, 'lib', 'gradle-launcher-' + doctor.MATRIX.gradle + '.jar');
  return { cmd: java, args: ['-Xmx64m', '-Xms64m', '-Dorg.gradle.appname=gradle', '-classpath', jar, 'org.gradle.launcher.GradleMain'].concat(gradleArgs) };
}

/* ---------------- the stage runner ---------------- */
function createBuilder(opts) {
  const o = opts || {}; const exec = o.exec || defaultExec; const now = o.now || Date.now;

  async function run(r) {
    const req = r || {}; const projectDir = req.projectDir; const rootDir = req.root || doctor.fixedRoot();
    const stages = STAGES.map((id) => ({ id, status: 'pending' })); const by = (id) => stages.find((s) => s.id === id);
    const out = { status: 'running', label: LABEL, isolation: 'NOT_ISOLATED', offline: !!req.offline, stages, report: {} };
    const emit = () => { try { if (req.onStage) req.onStage(JSON.parse(JSON.stringify({ stages, report: out.report }))); } catch (_) { /* a listener must not break the build */ } };
    const finish = (status, stage, code, note) => { for (const s of stages) { if (s.status === 'pending') s.status = 'skipped'; } out.status = status; out.failedStage = stage || null; out.reason = code || null; out.note = note || null; emit(); return out; };
    const begin = (id) => { const s = by(id); s.status = 'running'; s._t = now(); emit(); return s; };
    const end = (s, status, extra) => { s.status = status; s.ms = now() - s._t; delete s._t; Object.assign(s, extra || {}); emit(); };

    // 1. toolchain: the doctor is the gate
    let s = begin('toolchain');
    const diag = (o.diagnose || doctor.diagnose)({ root: rootDir, env: req.env || process.env, projectDir });
    const paths = diag.paths || {};
    out.report.toolchain = { ready: diag.ready, blockers: diag.blockers, matrix: diag.matrix };
    if (!diag.ready) { end(s, 'blocked', { code: diag.blocker, blockers: diag.blockers }); return finish('blocked', 'toolchain', diag.blocker, 'the pinned toolchain is not complete; nothing was downloaded or run'); }
    if (!paths.jdkHome || !paths.sdk || !paths.gradleDir) { end(s, 'blocked', { code: 'GRADLE_UNAVAILABLE' }); return finish('blocked', 'toolchain', 'GRADLE_UNAVAILABLE', 'a Gradle ' + diag.matrix.gradle + ' install in the CodeSovereign folder is required; project wrappers are not run'); }
    end(s, 'passed', { code: null });

    const env = buildEnv(paths, rootDir, req.env);
    const gradle = async (stage, args) => {
      const chk = policy.checkGradleArgs(stage, args); if (!chk.ok) return { refused: chk };
      const c = gradleCommand(paths, args);
      return exec(c.cmd, c.args, { cwd: projectDir, env, timeoutMs: req.timeoutMs && req.timeoutMs[stage] || TIMEOUT[stage], signal: req.signal });
    };
    const flags = ['--console=plain', '-q', '--no-daemon'].concat(req.offline ? ['--offline'] : []);
    const tail = (x) => ((x.stdout || '') + (x.stderr || '')).slice(-1500);
    const stop = (id, x, okCode) => {
      if (x.refused) return { code: 'POLICY_REFUSED', note: x.refused.code + ' ' + x.refused.arg };
      if (x.aborted) return { code: 'CANCELLED' };
      if (x.timedOut) return { code: 'TIMED_OUT' };
      if (x.spawnError) return { code: 'GRADLE_NOT_STARTED' };
      const net = /Could not (resolve|download|GET)|dl\.google\.com|repo\.maven|Network is unreachable|UnknownHost|offline mode|Read timed out|Connect timed out/i.test((x.stdout || '') + (x.stderr || ''));
      return { code: net ? 'GRADLE_DEPENDENCIES_UNAVAILABLE' : okCode };
    };

    // 2. dependencyResolution: the dependency SOURCES are checked first (static, read-only), then what resolved is reported
    s = begin('dependencyResolution');
    const pol = policy.checkProject(projectDir); out.report.dependencySources = { repositories: pol.repositories, violations: pol.violations, files: pol.files, allowed: policy.ALLOWED_REPOS.slice() };
    if (!pol.ok) { end(s, 'blocked', { code: 'DEPENDENCY_SOURCE_NOT_ALLOWED', violations: pol.violations.length }); return finish('blocked', 'dependencyResolution', 'DEPENDENCY_SOURCE_NOT_ALLOWED', 'the project names a dependency source or build-script behaviour that is not allowed; Gradle was not started'); }
    const dep = await gradle('dependencyResolution', [':app:dependencies', '--configuration', 'debugRuntimeClasspath'].concat(flags));
    if (dep.refused || dep.code !== 0) { const f = stop('dependencyResolution', dep, 'DEPENDENCY_RESOLUTION_FAILED'); end(s, 'failed', { code: f.code, tail: dep.refused ? '' : tail(dep) }); return finish('failed', 'dependencyResolution', f.code, f.note); }
    const res = policy.parseResolution(dep.stdout); out.report.resolution = res;
    if (res.unresolved > 0) { end(s, 'failed', { code: 'DEPENDENCY_UNRESOLVED', tail: tail(dep) }); return finish('failed', 'dependencyResolution', 'DEPENDENCY_UNRESOLVED', res.unresolved + ' dependencies did not resolve'); }
    if (res.count === 0) { end(s, 'failed', { code: 'NO_DEPENDENCIES_REPORTED', tail: tail(dep) }); return finish('failed', 'dependencyResolution', 'NO_DEPENDENCIES_REPORTED', 'Gradle printed no resolved dependencies, so none could be reported'); }
    end(s, 'passed', { code: null, dependencies: res.count });

    // 3. build
    s = begin('build'); const b = await gradle('build', ['assembleDebug'].concat(flags));
    if (b.refused || b.code !== 0) { const f = stop('build', b, 'ANDROID_BUILD_FAILED'); end(s, 'failed', { code: f.code, tail: b.refused ? '' : tail(b) }); return finish('failed', 'build', f.code, f.note); }
    end(s, 'passed', { code: null });

    // 4. unit tests: the counts come from the JUnit XML files Gradle wrote
    s = begin('unitTests'); const u = await gradle('unitTests', ['testDebugUnitTest'].concat(flags)); const tc = testCounts(projectDir); out.report.unitTests = tc;
    if (u.refused || u.code !== 0) { const f = stop('unitTests', u, 'UNIT_TESTS_FAILED'); end(s, 'failed', { code: f.code, tail: u.refused ? '' : tail(u), tests: tc.tests, failures: tc.failures + tc.errors }); return finish('failed', 'unitTests', f.code, f.note); }
    if (tc.tests === 0) { end(s, 'failed', { code: 'NO_TESTS_RAN', tests: 0 }); return finish('failed', 'unitTests', 'NO_TESTS_RAN', 'Gradle succeeded but no unit test result was found; zero tests is not a pass'); }
    end(s, 'passed', { code: null, tests: tc.tests, failures: 0 });

    // 5. the APK
    s = begin('apkInspection'); const a = inspectApk(projectDir); const pub = Object.assign({}, a); delete pub._abs; out.report.apk = pub; if (a._abs) Object.defineProperty(out, 'apkPath', { enumerable: false, value: a._abs });
    if (!a.ok) { end(s, 'failed', { code: a.code }); return finish('failed', 'apkInspection', a.code, a.note || (a.missing && a.missing.length ? 'missing ' + a.missing.join(', ') : null)); }
    end(s, 'passed', { code: null, bytes: a.bytes, sha256: a.sha256 });
    return finish('passed', null, null, 'the APK was built and its unit tests passed; it was NOT run on a device or emulator and the build was NOT isolated');
  }
  return { run };
}

module.exports = { STAGES, LABEL, createBuilder, inspectApk, listZip, testCounts, buildEnv, gradleCommand, defaultExec, policy };

'use strict';
/* Android doctor (A1): a READ-ONLY report of what this machine has against the pinned Android matrix
 * (docs/plans/ANDROID_TOOLCHAIN_PLAN.md section 3). It reads files and nothing else: it starts no process, makes no network request,
 * writes nothing, accepts no licence and installs nothing. "Missing" is a reason code plus a hint, never an attempt to fix it.
 * Discovery order per tool: explicit option, environment variable, the CodeSovereign-owned folder
 * (%LOCALAPPDATA%\CodeSovereign\toolchains\android on Windows). */
const fs = require('fs');
const os = require('os');
const path = require('path');

// The first build target. dist/engine.mobile.js generates exactly this set (a test keeps the two in step).
const MATRIX = Object.freeze({ jdkMajor: 17, gradle: '8.13', agp: '8.13.2', kotlin: '2.1.21', apiLevel: 36, platform: 'android-36', buildTools: '35.0.0' });

function ownedRoot(env) {
  const base = env.CODESOVEREIGN_TOOLCHAIN_DIR
    || (process.platform === 'win32' ? path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'CodeSovereign', 'toolchains')
      : path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'CodeSovereign', 'toolchains'));
  return path.join(base, 'android');
}

// the folder the APPLICATION manages (A2): LOCALAPPDATA only; the CODESOVEREIGN_TOOLCHAIN_DIR override used for discovery is deliberately NOT honoured here
function fixedRoot() { return ownedRoot({ LOCALAPPDATA: process.env.LOCALAPPDATA }); }
// A13: the folder for Windows Sandbox jobs and the execution ledger: next to the toolchain folder (not inside it, so removing the toolchain keeps the ledger)
function sandboxLab() { return path.join(path.dirname(path.dirname(fixedRoot())), 'sandbox'); }

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } };
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch (_) { return null; } };
// a tool exists under any of the usual suffixes (the check is the same on every host, so fake layouts are portable)
const hasExe = (dir, base, exts) => (exts || ['', '.exe', '.bat', '.cmd']).some((e) => isFile(path.join(dir, base + e)));
const props = (text) => { const o = {}; for (const l of String(text || '').split(/\r?\n/)) { const m = /^([A-Za-z0-9_.]+)=(.*)$/.exec(l.trim()); if (m) o[m[1]] = m[2]; } return o; };

function jdkMajorOf(version) { // "17.0.21" -> 17, "1.8.0_402" -> 8
  const m = /^(?:1\.)?(\d+)/.exec(String(version || '')); return m ? Number(m[1]) : null;
}

function firstDir(cands) { for (const c of cands) { if (c && isDir(c)) return c; } return null; }

function item(id, required, ok, code, found, expected, hint) { return { id, required, ok: !!ok, code: ok ? null : code, found: found == null ? null : found, expected, hint: ok ? null : hint }; }

function diagnose(opts) {
  const o = opts || {}; const env = o.env || process.env; const root = o.root || ownedRoot(env);
  const items = [];

  // JDK 17 (a JDK with javac, not just a JRE)
  const jdkHome = firstDir([o.jdkHome, env.JAVA_HOME, path.join(root, 'jdk-' + MATRIX.jdkMajor)]);
  if (!jdkHome) items.push(item('jdk', true, false, 'JDK_MISSING', null, 'JDK ' + MATRIX.jdkMajor, 'No JDK found (JAVA_HOME, or the CodeSovereign toolchain folder). Provision JDK ' + MATRIX.jdkMajor + ' through the approved installer.'));
  else {
    const rel = props(readText(path.join(jdkHome, 'release'))); const version = (rel.JAVA_VERSION || '').replace(/"/g, '') || null; const major = jdkMajorOf(version);
    const hasJavac = hasExe(path.join(jdkHome, 'bin'), 'javac') && hasExe(path.join(jdkHome, 'bin'), 'java');
    if (!hasJavac) items.push(item('jdk', true, false, 'JDK_MISSING', jdkHome, 'a JDK ' + MATRIX.jdkMajor + ' with javac', 'The folder is a JRE or incomplete (no javac).'));
    else if (major !== MATRIX.jdkMajor) items.push(item('jdk', true, false, 'JDK_17_REQUIRED', version || 'unknown version', 'JDK ' + MATRIX.jdkMajor, 'AGP ' + MATRIX.agp + ' is pinned to JDK ' + MATRIX.jdkMajor + '; this one is ' + (version || 'unknown') + '.'));
    else items.push(item('jdk', true, true, null, version, 'JDK ' + MATRIX.jdkMajor));
  }

  // Android SDK root and its three approved packages
  const sdk = firstDir([o.sdkRoot, env.ANDROID_HOME, env.ANDROID_SDK_ROOT, path.join(root, 'sdk')]);
  if (!sdk) {
    items.push(item('sdk', true, false, 'ANDROID_SDK_REQUIRED', null, 'an Android SDK root', 'No SDK found (ANDROID_HOME / ANDROID_SDK_ROOT, or the CodeSovereign toolchain folder).'));
    for (const [id, code, what] of [['platform-tools', 'ANDROID_PLATFORM_TOOLS_MISSING', 'platform-tools'], ['platform', 'ANDROID_PLATFORM_MISSING', 'platforms;' + MATRIX.platform], ['build-tools', 'ANDROID_BUILD_TOOLS_MISSING', 'build-tools;' + MATRIX.buildTools], ['license', 'ANDROID_LICENSE_NOT_ACCEPTED', 'accepted SDK licence']]) {
      items.push(item(id, true, false, code, null, what, 'Needs the SDK first.'));
    }
  } else {
    items.push(item('sdk', true, true, null, sdk, 'an Android SDK root'));
    const adbOk = hasExe(path.join(sdk, 'platform-tools'), 'adb');
    items.push(item('platform-tools', true, adbOk, 'ANDROID_PLATFORM_TOOLS_MISSING', adbOk ? 'adb present' : (isDir(path.join(sdk, 'platform-tools')) ? 'folder present, no adb' : null), 'platform-tools (adb)', 'platform-tools is not installed.'));
    const plat = props(readText(path.join(sdk, 'platforms', MATRIX.platform, 'source.properties')));
    items.push(item('platform', true, Number(plat['AndroidVersion.ApiLevel']) === MATRIX.apiLevel, 'ANDROID_PLATFORM_MISSING', plat['AndroidVersion.ApiLevel'] ? 'API ' + plat['AndroidVersion.ApiLevel'] : null, 'platforms;' + MATRIX.platform, 'The pinned platform is not installed.'));
    const bt = props(readText(path.join(sdk, 'build-tools', MATRIX.buildTools, 'source.properties')));
    items.push(item('build-tools', true, bt['Pkg.Revision'] === MATRIX.buildTools && hasExe(path.join(sdk, 'build-tools', MATRIX.buildTools), 'aapt2'), 'ANDROID_BUILD_TOOLS_MISSING', bt['Pkg.Revision'] || null, 'build-tools;' + MATRIX.buildTools, 'The pinned build-tools are not installed.'));
    // licence: the file only records that the USER accepted it; the doctor never writes or accepts one
    const lic = readText(path.join(sdk, 'licenses', 'android-sdk-license'));
    const licOk = !!(lic && lic.split(/\r?\n/).some((l) => l.trim()));
    items.push(item('license', true, licOk, 'ANDROID_LICENSE_NOT_ACCEPTED', licOk ? 'accepted (licence file present)' : (lic === null ? null : 'licence file is empty'), 'accepted SDK licence', 'The SDK licence is not accepted. Only the user can accept it.'));
  }

  // Gradle: a matching install in the owned folder / given dir, or a project wrapper that is pinned to the matrix version with a checksum
  const gradleDir = firstDir([o.gradleHome, path.join(root, 'gradle-' + MATRIX.gradle)]);
  const gradleInstalled = !!(gradleDir && isFile(path.join(gradleDir, 'lib', 'gradle-launcher-' + MATRIX.gradle + '.jar')));
  let wrapper = null;
  if (o.projectDir) {
    const wp = props(readText(path.join(o.projectDir, 'gradle', 'wrapper', 'gradle-wrapper.properties')));
    if (wp.distributionUrl) wrapper = { pinned: new RegExp('gradle-' + MATRIX.gradle.replace(/\./g, '\\.') + '-(bin|all)\\.zip').test(wp.distributionUrl), checksum: /^[0-9a-f]{64}$/i.test(wp.distributionSha256Sum || ''), scripts: hasExe(o.projectDir, 'gradlew', ['', '.bat']) && isFile(path.join(o.projectDir, 'gradle', 'wrapper', 'gradle-wrapper.jar')) };
  }
  const gradleOk = gradleInstalled || !!(wrapper && wrapper.pinned && wrapper.checksum && wrapper.scripts);
  items.push(item('gradle', true, gradleOk, 'GRADLE_UNAVAILABLE', gradleInstalled ? null : (wrapper ? 'wrapper: ' + (wrapper.pinned ? 'pinned' : 'not ' + MATRIX.gradle) + (wrapper.checksum ? ', checksum' : ', no checksum') + (wrapper.scripts ? '' : ', no wrapper jar/scripts') : null), 'Gradle ' + MATRIX.gradle + ' (installed, or a project wrapper with a SHA-256)', 'Gradle ' + MATRIX.gradle + ' is not available.'));
  if (wrapper) items.push(item('wrapper-checksum', false, wrapper.checksum, 'WRAPPER_CHECKSUM_MISSING', null, 'distributionSha256Sum in gradle-wrapper.properties', 'The wrapper does not pin a checksum.'));

  // Optional, needed only for the emulator step (A4); never makes the build "not ready"
  const cmd = sdk && firstDir([path.join(sdk, 'cmdline-tools', 'latest', 'bin')]);
  items.push(item('cmdline-tools', false, !!(cmd && hasExe(cmd, 'sdkmanager', ['', '.bat'])), 'CMDLINE_TOOLS_MISSING', null, 'cmdline-tools (sdkmanager)', 'Only needed to install more SDK packages.'));
  items.push(item('emulator', false, !!(sdk && hasExe(path.join(sdk, 'emulator'), 'emulator')), 'EMULATOR_MISSING', null, 'emulator', 'Only needed to run the app (A4); not installed.'));
  items.push(item('system-image', false, !!(sdk && isDir(path.join(sdk, 'system-images', MATRIX.platform, 'google_apis', 'x86_64'))), 'SYSTEM_IMAGE_MISSING', null, 'system-images;' + MATRIX.platform + ';google_apis;x86_64', 'Only needed to run the app (A4); not installed.'));

  const missing = items.filter((i) => i.required && !i.ok);
  const result = { matrix: MATRIX, root, ready: missing.length === 0, blocker: missing.length ? missing[0].code : null, blockers: missing.map((m) => m.code), items };
  // the folders the build stage runs from: NOT enumerable, so JSON/IPC copies of the report never carry them
  Object.defineProperty(result, 'paths', { enumerable: false, value: Object.freeze({ jdkHome: jdkHome || null, sdk: sdk || null, gradleDir: gradleInstalled ? gradleDir : null }) });
  return result;
}

module.exports = { diagnose, MATRIX, ownedRoot, fixedRoot, sandboxLab, jdkMajorOf };

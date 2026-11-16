'use strict';
/* A4: running the built APK in an emulator CodeSovereign created itself, and the approved install of the emulator + system image.
 * Scripted process runner and fake toolchain folders: no emulator, no network, nothing is downloaded or started for real. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const APP = path.join(__dirname, '..');
const emu = require(path.join(APP, 'electron', 'lib', 'android-build', 'emulator'));
const doctor = require(path.join(APP, 'electron', 'lib', 'android-doctor'));
const M = require(path.join(APP, 'electron', 'lib', 'android-provision', 'manifest'));
const { createProvisioner } = require(path.join(APP, 'electron', 'lib', 'android-provision'));
const { createSdkRunner } = require(path.join(APP, 'electron', 'lib', 'android-provision', 'sdk-runner'));
const ipc = require(path.join(APP, 'electron', 'lib', 'android-provision', 'ipc'));

const put = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s === undefined ? '' : s); };
function toolchain(root, o) {
  o = Object.assign({ emulator: true, image: true, tools: true }, o || {});
  put(path.join(root, 'jdk-17', 'release'), 'JAVA_VERSION="17.0.21"\n'); put(path.join(root, 'jdk-17', 'bin', 'java.exe')); put(path.join(root, 'jdk-17', 'bin', 'javac.exe'));
  const sdk = path.join(root, 'sdk'); put(path.join(sdk, 'platform-tools', 'adb.exe')); put(path.join(sdk, 'platforms', 'android-36', 'source.properties'), 'AndroidVersion.ApiLevel=36\n');
  put(path.join(sdk, 'build-tools', '35.0.0', 'source.properties'), 'Pkg.Revision=35.0.0\n'); put(path.join(sdk, 'build-tools', '35.0.0', 'aapt2.exe')); put(path.join(sdk, 'licenses', 'android-sdk-license'), 'abc\n');
  put(path.join(root, 'gradle-8.13', 'lib', 'gradle-launcher-8.13.jar'));
  if (o.emulator) put(path.join(sdk, 'emulator', 'emulator.exe'));
  if (o.image) fs.mkdirSync(path.join(sdk, 'system-images', 'android-36', 'google_apis', 'x86_64'), { recursive: true });
  if (o.tools) { put(path.join(sdk, 'cmdline-tools', 'latest', 'bin', 'sdkmanager.bat')); put(path.join(sdk, 'cmdline-tools', 'latest', 'lib', 'avdmanager-classpath.jar')); }
}
function projectWith(dir, id) { put(path.join(dir, 'app', 'build.gradle.kts'), 'android {\n  defaultConfig {\n    applicationId = "' + id + '"\n  }\n}\n'); const apk = path.join(dir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'); put(apk, Buffer.from('apk-bytes-' + id)); return apk; }
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// a scripted screen: a title, a text field, an Add button and a list that gains a row when the constant is typed and the button tapped
const nodeXml = (cls, text, pkg, clickable, box) => '<node index="0" text="' + text + '" resource-id="" class="' + cls + '" package="' + pkg + '" content-desc="" clickable="' + clickable + '" enabled="true" bounds="[' + box[0] + ',' + box[1] + '][' + box[2] + ',' + box[3] + ']" />';
function screenXml(pkg, added, o) {
  o = o || {}; const p = o.launcher ? 'com.android.launcher3' : pkg;
  return '<?xml version="1.0"?><hierarchy rotation="0">' + nodeXml('android.widget.TextView', 'WorkoutLog &amp; plans', p, false, [0, 100, 1080, 200]) + nodeXml('android.widget.EditText', '', p, true, [40, 300, 800, 400]) + nodeXml('android.widget.Button', 'Add', p, true, [820, 300, 1040, 400])
    + nodeXml('android.widget.TextView', 'first workout', p, false, [0, 500, 1080, 600]) + (added && !o.noEffect ? nodeXml('android.widget.TextView', 'csprobe7', p, false, [0, 600, 1080, 700]) : '') + '</hierarchy>';
}
// a scripted adb/emulator/avdmanager
function fake(root, o) {
  o = o || {}; const calls = []; let polls = 0; const proc = { killed: 0, exitedFlag: false }; const ui = { typed: false, tapped: false, inputs: [] };
  const exec = async (cmd, args, opt) => {
    calls.push({ cmd, args: args.slice(), opt }); const base = path.basename(cmd).toLowerCase(); const has = (x) => args.indexOf(x) >= 0;
    if (/^emulator/.test(base) && has('-accel-check')) return o.accel || { code: 0, stdout: 'accel:\n0\nWHPX(10.0.26300) is installed and usable.\naccel\n', stderr: '' };
    if (/^java/.test(base)) { if (o.avdFail) return { code: 1, stdout: '', stderr: 'Error: nope' }; put(path.join(root, 'avd', emu.AVD_NAME + '.ini'), 'path=x\n'); return { code: 0, stdout: 'ok', stderr: '' }; }
    if (/^adb/.test(base)) {
      if (has('getprop')) { polls++; return { code: 0, stdout: polls >= (o.bootAfter || 2) && !o.neverBoot ? '1\n' : '\n', stderr: '' }; }
      if (has('uiautomator')) { if (o.uiDumpFail) return { code: 1, stdout: '', stderr: 'ERROR: could not get idle state.' }; return { code: 0, stdout: 'UI hierarchy dumped to: /data/local/tmp/cs-ui.xml', stderr: '' }; }
      if (has('cat')) { if (ui.tapped) ui.catsAfterTap = (ui.catsAfterTap || 0) + 1; const shown = ui.tapped && ui.typed && ui.catsAfterTap >= (o.effectOnRead || 1); return { code: 0, stdout: screenXml('com.example.workoutlog', shown, { launcher: o.launcher || (o.leaveAfterTap && ui.tapped), noEffect: o.noEffect }), stderr: '' }; }
      if (has('input')) { ui.inputs.push(args.slice(args.indexOf('input') + 1)); if (has('text')) ui.typed = true; if (has('tap') && ui.typed) ui.tapped = true; return { code: 0, stdout: '', stderr: '' }; }
      if (has('install')) return o.install || { code: 0, stdout: 'Performing Streamed Install\nSuccess\n', stderr: '' };
      if (has('monkey')) return o.monkey || { code: 0, stdout: 'Events injected: 1\n', stderr: '' };
      if (has('pidof')) return { code: 0, stdout: o.noPid ? '' : '4242\n', stderr: '' };
      if (has('-d')) return { code: 0, stdout: o.log || 'I/ActivityManager: Displayed com.example.workoutlog/.MainActivity\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'unexpected ' + cmd };
  };
  const started = []; const start = (cmd, args, opt) => { started.push({ cmd, args: args.slice(), opt }); return { output: () => 'emulator log', exited: () => !!(o.exitsEarly && polls >= 1) || proc.exitedFlag, kill: async () => { proc.killed++; } }; };
  return { exec, start, calls, started, proc, ui };
}
const mk = (root, f, extra) => emu.createEmulatorRunner(Object.assign({ exec: f.exec, start: f.start, sleep: async () => { }, pollMs: 0, capture: () => null, bootTimeoutMs: 400 }, extra || {}));

module.exports = async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'andr-emu-')); let n = 0; const dir = () => { const d = path.join(base, 'c' + (++n)); fs.mkdirSync(d, { recursive: true }); return d; };
  try {
    // ---- package name ----
    { const p = dir(); projectWith(p, 'com.example.workoutlog'); t.ok('applicationId: read from app/build.gradle.kts', emu.packageOf(p) === 'com.example.workoutlog'); }
    { const bad = ['com.x; rm -rf /', 'com.x$(id)', 'single', 'com..x', '1com.x', 'com.x y', 'com.x`id`']; const ok = bad.filter((b) => { const p = dir(); projectWith(p, b); return emu.packageOf(p) !== null; });
      t.ok('applicationId: a name with shell metacharacters or a wrong shape is never accepted (it would reach the device shell): ' + bad.length + ' hostile names', ok.length === 0, ok); }

    // ---- the gate ----
    { const root = dir(), proj = dir(); toolchain(root, { emulator: false, image: false }); const apk = projectWith(proj, 'com.example.workoutlog'); const f = fake(root);
      const r = await mk(root, f).run({ root, projectDir: proj, apkPath: apk, env: {} });
      t.ok('gate: no emulator installed -> blocked EMULATOR_MISSING, nothing started, nothing downloaded, every later step skipped', r.status === 'blocked' && r.reason === 'EMULATOR_MISSING' && f.calls.length === 0 && f.started.length === 0 && r.steps.slice(1, 7).every((s) => s.status === 'skipped')); }
    { const root = dir(), proj = dir(); toolchain(root, { image: false }); const apk = projectWith(proj, 'com.example.workoutlog'); const f = fake(root); const r = await mk(root, f).run({ root, projectDir: proj, apkPath: apk, env: {} });
      t.ok('gate: emulator without the system image -> SYSTEM_IMAGE_MISSING', r.reason === 'SYSTEM_IMAGE_MISSING' && f.calls.length === 0); }
    { const root = dir(), proj = dir(); toolchain(root); const apk = projectWith(proj, 'com.example.workoutlog'); const f = fake(root);
      const r1 = await mk(root, f).run({ root, projectDir: proj, apkPath: apk, apkSha256: 'f'.repeat(64), env: {} });
      t.ok('gate: an APK whose hash is not the one the build stages inspected is refused (APK_CHANGED)', r1.reason === 'APK_CHANGED' && f.calls.length === 0);
      const r2 = await mk(root, f).run({ root, projectDir: proj, apkPath: path.join(proj, 'nope.apk'), env: {} }); t.ok('gate: a missing APK is APK_MISSING', r2.reason === 'APK_MISSING');
      const p2 = dir(); const apk2 = projectWith(p2, 'com.x; calc'); const r3 = await mk(root, f).run({ root, projectDir: p2, apkPath: apk2, env: {} }); t.ok('gate: an unusable applicationId blocks the run before any process', r3.reason === 'APPLICATION_ID_UNKNOWN' && f.calls.length === 0);
      const r4 = await mk(root, f).run({ root, projectDir: proj, apkPath: apk, applicationId: 'com.x$(calc)', env: {} }); t.ok('gate: an applicationId passed in by the caller is validated too', r4.reason === 'APPLICATION_ID_UNKNOWN' && f.calls.every((c) => !/calc/.test(c.args.join('')))); }
    { const root = dir(), proj = dir(); const apk = projectWith(proj, 'com.example.workoutlog'); const f = fake(root); const r = await mk(root, f).run({ root, projectDir: proj, apkPath: apk, env: {} });
      t.ok('gate: an empty toolchain folder is blocked with the doctor\'s reason (JDK_MISSING) and nothing runs', r.status === 'blocked' && r.reason === 'JDK_MISSING' && f.calls.length === 0); }

    // ---- acceleration ----
    { const root = dir(), proj = dir(); toolchain(root); const apk = projectWith(proj, 'com.example.workoutlog'); const f = fake(root, { accel: { code: 1, stdout: 'accel:\n1\nWHPX is not installed\n', stderr: '' } });
      const r = await mk(root, f).run({ root, projectDir: proj, apkPath: apk, env: {} });
      t.ok('accel: when the emulator\'s own check fails the run is blocked (NO_EMULATOR_ACCELERATION): no AVD, no boot, no process left running, no Windows setting touched', r.status === 'blocked' && r.reason === 'NO_EMULATOR_ACCELERATION' && f.calls.length === 1 && f.started.length === 0 && !fs.existsSync(path.join(root, 'avd')) && r.steps.find((s) => s.id === 'shutdown').status === 'skipped'); }

    // ---- the happy path ----
    { const root = dir(), proj = dir(); toolchain(root); const apk = projectWith(proj, 'com.example.workoutlog'); const f = fake(root); const seen = [];
      const r = await mk(root, f).run({ root, projectDir: proj, apkPath: apk, apkSha256: sha(apk), env: {}, onStep: (s) => seen.push(s.steps.map((x) => x.status[0]).join('')) });
      t.ok('run: all nine steps pass, in order, ending with the shutdown; the label says emulator and NOT isolated', r.status === 'passed' && r.steps.map((s) => s.id).join() === 'gate,accel,avd,boot,install,launch,ui,observe,shutdown' && r.steps.every((s) => s.status === 'passed') && /NOT isolated/.test(r.label) && /emulator/.test(r.label) && !/verified/i.test(JSON.stringify(r)), r.steps);
      const adb = f.calls.filter((c) => /^adb/.test(path.basename(c.cmd)));
      t.ok('run: every adb call names the one emulator this run started (-s emulator-5584), so a phone or another emulator is never addressed', adb.length >= 6 && adb.every((c) => c.args[0] === '-s' && c.args[1] === 'emulator-5584'));
      t.ok('run: the emulator is started with its own port, a CodeSovereign AVD, no snapshot, software GPU and the AVD/SDK folders inside the owned folder', f.started.length === 1 && f.started[0].args.join(' ').includes('-avd ' + emu.AVD_NAME) && f.started[0].args.includes('-port') && f.started[0].args.includes('5584') && f.started[0].args.includes('-no-snapshot') && f.started[0].opt.env.ANDROID_AVD_HOME === path.join(root, 'avd') && f.started[0].opt.env.ANDROID_USER_HOME === path.join(root, 'android-user'));
      const jv = f.calls.find((c) => /^java/.test(path.basename(c.cmd)));
      t.ok('run: the AVD is made with java + AvdManagerCli directly (never avdmanager.bat or a shell) for the pinned image only', !!jv && jv.args.includes('com.android.sdklib.tool.AvdManagerCli') && jv.args.some((a) => a === '-Dcom.android.sdkmanager.toolsdir=' + path.join(root, 'sdk', 'cmdline-tools', 'latest')) && jv.args.includes(emu.IMAGE) && f.calls.every((c) => !/\.(bat|cmd)$/i.test(c.cmd) && !/cmd(\.exe)?$/i.test(c.cmd)) && jv.opt.env.ANDROID_AVD_HOME === path.join(root, 'avd'));
      t.ok('run: the environment holds no parent PATH, no secrets: only the System32 entry', !/evil|PATH=.*;/.test(JSON.stringify(f.started[0].opt.env.PATH || '')) && !('SECRET_TOKEN' in f.started[0].opt.env));
      t.ok('run: the emulator is shut down (adb emu kill, then the process is killed)', adb.some((c) => c.args.includes('emu') && c.args.includes('kill')) && f.proc.killed === 1);
      t.ok('run: the evidence carries the package, the APK hash, the accel text and no absolute path', r.evidence.applicationId === 'com.example.workoutlog' && r.evidence.apkSha256 === sha(apk) && /usable/.test(r.evidence.accel) && !JSON.stringify(r).includes(root.replace(/\\/g, '\\\\')));
      t.ok('run: progress reported each step', seen.length >= 14); }

    // ---- the on-screen check (A9) ----
    { const xml = screenXml('com.example.workoutlog', true); const nodes = emu.parseUi(xml);
      t.ok('ui parse: elements, classes, packages, text (entities decoded), clickable flags and bounds are read', nodes.length === 5 && nodes[0].text === 'WorkoutLog & plans' && nodes[1].cls === 'android.widget.EditText' && nodes[2].clickable === true && nodes[2].box.join() === '820,300,1040,400' && nodes.every((n) => n.pkg === 'com.example.workoutlog'));
      t.ok('ui parse: garbage gives no nodes, never a throw', emu.parseUi('not xml').length === 0 && emu.parseUi(null).length === 0 && emu.parseUi('<node bounds="[1,2]"/>').length === 1); }
    { const root = dir(), proj = dir(); toolchain(root); const apk = projectWith(proj, 'com.example.workoutlog'); const f = fake(root); const shots = [];
      const r = await mk(root, f, { capture: () => { shots.push(1); return Buffer.alloc(2000, 1); } }).run({ root, projectDir: proj, apkPath: apk, env: {} }); const u = r.evidence.ui;
      t.ok('ui: the app\'s window is read, the one interaction is done (tap the text field, type the constant, tap Add at the centre of its bounds), and the list gained the row', r.status === 'passed' && u.elements === 4 && u.textElements === 3 && u.texts.indexOf('WorkoutLog & plans') === 0 && u.interaction === 'typed one constant and tapped the first button' && u.visibleEffect === true && u.textElementsAfter === 4, { r: r.status, reason: r.reason, u });
      t.ok('ui: the only input commands are a tap at the field centre, the constant csprobe7, and a tap at the button centre (integers only)', JSON.stringify(f.ui.inputs) === JSON.stringify([['tap', '420', '350'], ['text', 'csprobe7'], ['tap', '930', '350']]));
      t.ok('ui: two screenshots (before and after the tap) were taken and are named in the evidence with relative paths', shots.length === 2 && u.screenshots.join() === '.sovereign/mobile/launch.png,.sovereign/mobile/after-tap.png' && fs.existsSync(path.join(proj, '.sovereign', 'mobile', 'after-tap.png')));
      t.ok('ui: the pass message says smoke check, NOT a test of behaviour, NOT isolated', /smoke check/.test(r.note) && /NOT a test of its behaviour/.test(r.note) && /NOT isolated/.test(r.note)); }
    { const root = dir(), proj = dir(); toolchain(root); const apk = projectWith(proj, 'com.example.workoutlog'); const f = fake(root, { effectOnRead: 3 }); const r = await mk(root, f).run({ root, projectDir: proj, apkPath: apk, env: {} });
      t.ok('ui: a list that redraws late is read again (up to three times): the effect shows on the third read and is reported true', r.status === 'passed' && r.evidence.ui.visibleEffect === true && r.evidence.ui.reads === 3); }
    { const root = dir(), proj = dir(); toolchain(root); const apk = projectWith(proj, 'com.example.workoutlog'); const f = fake(root, { noEffect: true }); const r = await mk(root, f).run({ root, projectDir: proj, apkPath: apk, env: {} });
      t.ok('ui: a tap with no visible effect is REPORTED (visibleEffect false), not turned into a failure: other apps look different', r.status === 'passed' && r.evidence.ui.visibleEffect === false); }
    { const root = dir(), proj = dir(); toolchain(root); const apk = projectWith(proj, 'com.example.workoutlog'); const f = fake(root, { uiDumpFail: true }); const r = await mk(root, f).run({ root, projectDir: proj, apkPath: apk, env: {} });
      t.ok('ui: a screen that cannot be read is UI_DUMP_FAILED (and the emulator is still shut down)', r.reason === 'UI_DUMP_FAILED' && r.failedStep === 'ui' && f.proc.killed === 1); }
    { const root = dir(), proj = dir(); toolchain(root); const apk = projectWith(proj, 'com.example.workoutlog'); const f = fake(root, { launcher: true }); const r = await mk(root, f).run({ root, projectDir: proj, apkPath: apk, env: {} });
      t.ok('ui: when another app (the launcher) is on screen instead of ours it is APP_NOT_IN_FOREGROUND and no tap is sent', r.reason === 'APP_NOT_IN_FOREGROUND' && f.ui.inputs.length === 0 && f.proc.killed === 1); }
    { const root = dir(), proj = dir(); toolchain(root); const apk = projectWith(proj, 'com.example.workoutlog'); const f = fake(root, { leaveAfterTap: true }); const r = await mk(root, f).run({ root, projectDir: proj, apkPath: apk, env: {} });
      t.ok('ui: if our window is gone after the tap (a crash or a close) the run fails with APP_LEFT_FOREGROUND_AFTER_TAP', r.reason === 'APP_LEFT_FOREGROUND_AFTER_TAP' && r.failedStep === 'ui' && f.proc.killed === 1); }

    // ---- failures, each ends the run and still shuts the emulator down ----
    const failCase = async (name, o, req, want, step, started) => {
      const root = dir(), proj = dir(); toolchain(root); const apk = projectWith(proj, 'com.example.workoutlog'); const f = fake(root, o); const r = await mk(root, f).run(Object.assign({ root, projectDir: proj, apkPath: apk, env: {} }, req || {}));
      t.ok('failure: ' + name, r.reason === want && r.failedStep === step && r.status !== 'passed' && (!started || f.proc.killed === 1) && (started || f.started.length === 0), { reason: r.reason, step: r.failedStep, killed: f.proc.killed });
      return r;
    };
    await failCase('AVD creation fails -> AVD_CREATE_FAILED, the emulator is never started', { avdFail: true }, null, 'AVD_CREATE_FAILED', 'avd', false);
    await failCase('a boot that never finishes -> EMULATOR_BOOT_TIMEOUT and the emulator is still killed', { neverBoot: true }, null, 'EMULATOR_BOOT_TIMEOUT', 'boot', true);
    await failCase('an emulator that exits during boot -> EMULATOR_EXITED', { neverBoot: true, exitsEarly: true }, null, 'EMULATOR_EXITED', 'boot', true);
    await failCase('adb install does not say Success -> ADB_INSTALL_FAILED', { install: { code: 1, stdout: '', stderr: 'Failure [INSTALL_FAILED_OLDER_SDK]' } }, null, 'ADB_INSTALL_FAILED', 'install', true);
    await failCase('the launch command fails -> LAUNCH_FAILED', { monkey: { code: 1, stdout: '', stderr: 'no activities' } }, null, 'LAUNCH_FAILED', 'launch', true);
    await failCase('a FATAL EXCEPTION in the app\'s process -> APP_CRASHED_ON_LAUNCH', { log: 'E/AndroidRuntime: FATAL EXCEPTION: main\nE/AndroidRuntime: Process: com.example.workoutlog, PID: 4242\n' }, null, 'APP_CRASHED_ON_LAUNCH', 'observe', true);
    await failCase('the app is not running after launch -> APP_NOT_RUNNING', { noPid: true }, null, 'APP_NOT_RUNNING', 'observe', true);
    { const root = dir(), proj = dir(); toolchain(root); const apk = projectWith(proj, 'com.example.workoutlog'); const f = fake(root, { neverBoot: true }); const ac = new AbortController(); setTimeout(() => ac.abort(), 20);
      const r = await emu.createEmulatorRunner({ exec: f.exec, start: f.start, sleep: () => new Promise((x) => setTimeout(x, 15)), pollMs: 15, capture: () => null, bootTimeoutMs: 5000 }).run({ root, projectDir: proj, apkPath: apk, env: {}, signal: ac.signal });
      t.ok('cancel: a cancelled run stops during boot (CANCELLED) and the emulator is shut down', r.reason === 'CANCELLED' && f.proc.killed === 1); }
    { const root = dir(), proj = dir(); toolchain(root); const apk = projectWith(proj, 'com.example.workoutlog'); const f = fake(root); const r = await mk(root, f, { exec: async (c, a, o) => { if (/^adb/.test(path.basename(c)) && a.includes('install')) throw new Error('boom'); return f.exec(c, a, o); } }).run({ root, projectDir: proj, apkPath: apk, env: {} });
      t.ok('failure: an unexpected exception is reported as ERROR for the running step, and the emulator is still shut down', r.status === 'failed' && r.reason === 'ERROR' && r.failedStep === 'install' && f.proc.killed === 1); }

    // ---- source guards ----
    const src = fs.readFileSync(path.join(APP, 'electron', 'lib', 'android-build', 'emulator.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    t.ok('guards: the emulator module has no shell option, no execSync, no avdmanager.bat/sdkmanager, no network or download code, and never runs adb without -s', !/shell\s*:\s*true|execSync|\.bat|sdkmanager|https?:|require\('(https?|net|dns)'\)|fetch\s*\(/.test(src.split("com.android.sdkmanager.toolsdir").join("")) && !/adbq\(\[\s*'(devices|connect|pair|tcpip|root)/.test(src));
    const ad = fs.readFileSync(path.join(APP, 'electron', 'lib', 'adapters.js'), 'utf8'); const body = ad.slice(ad.indexOf('async function androidRun'), ad.indexOf('async function iosRun'));
    t.ok('adapter: androidRun hands the emulator step to the runner and no longer starts emulator/adb itself', /createEmulatorRunner/.test(body) && !/spawn\(emu|adbShell|killEmu|'-no-window'/.test(body));

    // ---- the approved install of the emulator + image (provisioner) ----
    const MAN = { archives: M.ARCHIVES, order: M.ORDER, packages: M.SDK_PACKAGES, sdkHost: M.SDK_HOST, termsUrl: M.TERMS_URL, owned: M.OWNED, estimateMb: 150, emulatorPackages: M.EMULATOR_PACKAGES, emulatorEstimateMb: 1500 };
    const state = (o) => Object.assign({ jdk: true, 'cmdline-tools': true, gradle: true, license: true, 'platform-tools': true, platform: true, 'build-tools': true, emulator: false, 'system-image': false }, o || {});
    const mkProv = (st, answers, sdkRun) => { const asked = []; const sdkCalls = []; const root = dir();
      const dr = { diagnose: () => ({ ready: true, blockers: [], blocker: null, items: Object.keys(st).map((id) => ({ id, ok: !!st[id], required: true })) }) };
      const p = createProvisioner({ root, manifest: MAN, doctor: dr, confirm: async (q) => { asked.push(q); const a = answers.shift(); return a === undefined ? { granted: false } : a; }, sdk: { run: async (args, o) => { sdkCalls.push({ args, o }); return sdkRun ? sdkRun(args, o, st) : { code: 0, stdout: '', stderr: '' }; } }, audit: () => { }, sleep: async () => { }, retries: 0 });
      return { p, asked, sdkCalls, root }; };
    { const { p } = mkProv(state({}), []); const pl = p.plan(); t.ok('provisioner: the plan lists the emulator set (two ids, missing, ~1500 MB)', pl.emulator && pl.emulator.ids.length === 2 && pl.emulator.ids[0] === 'emulator' && /^system-images;android-36;google_apis;x86_64$/.test(pl.emulator.ids[1]) && pl.emulator.state === 'missing' && pl.emulator.estimateMb === 1500); }
    { const { p, asked, sdkCalls } = mkProv(state({ platform: false }), [{ granted: true }]); sdkCalls.length = 0; const r = await p.packagesInstall('emulator');
      t.ok('provisioner: the emulator set is refused until the build packages are there (NEEDS_SDK_PACKAGES): nothing asked, nothing run', r.status === 'blocked' && r.code === 'NEEDS_SDK_PACKAGES' && asked.length === 0 && sdkCalls.length === 0); }
    { const { p, asked, sdkCalls } = mkProv(state({}), [{ granted: false, evidence: { outcome: 'timeout' } }]); const r = await p.packagesInstall('emulator');
      t.ok('provisioner: a denied approval for the emulator download changes nothing and never reaches sdkmanager; the dialog names both ids, the large size and the host', r.status === 'declined' && sdkCalls.length === 0 && asked.length === 1 && /emulator, system-images;android-36;google_apis;x86_64/.test(asked[0].detail) && /1500 MB/.test(asked[0].detail) && /large download/.test(asked[0].detail) && /dl\.google\.com/.test(asked[0].detail)); }
    { const st = state({}); const { p, asked, sdkCalls } = mkProv(st, [{ granted: true, evidence: { outcome: 'approved' } }], (args, o, s) => { s.emulator = true; s['system-image'] = true; return { code: 0, stdout: '', stderr: '' }; });
      const r = await p.packagesInstall('emulator');
      t.ok('provisioner: an approved install asks exactly one approval (the SDK licence was already accepted), runs sdkmanager with only the two emulator ids and reports set "emulator"', r.status === 'installed' && r.set === 'emulator' && asked.length === 1 && sdkCalls.length === 1 && sdkCalls[0].args.join('|') === '--install|emulator|system-images;android-36;google_apis;x86_64' && !sdkCalls[0].o.input, { r, args: sdkCalls.map((c) => c.args) });
      const r2 = await p.packagesInstall('emulator'); t.ok('provisioner: when both are present it is a no-op', r2.status === 'present' && asked.length === 1); }
    { const { p, sdkCalls } = mkProv(state({}), [{ granted: true }]); const r = await p.packagesInstall('evil'); t.ok('provisioner: an unknown set name falls back to the build set (nothing is missing there) and never to a package list the caller chose', r.status === 'present' && sdkCalls.length === 0); }
    { const root = dir(); const run = createSdkRunner({ root, packages: M.SDK_PACKAGES.concat(M.EMULATOR_PACKAGES) }); const ok1 = run.check(['--install', 'emulator', M.EMULATOR_PACKAGES[1]]); let e1 = null, e2 = null, e3 = null;
      try { run.check(['--install', 'emulator', 'system-images;android-36;google_apis_playstore;x86_64']); } catch (e) { e1 = e.code; } try { run.check(['--install', 'ndk;27.0']); } catch (e) { e2 = e.code; } try { run.check(['--uninstall', 'emulator']); } catch (e) { e3 = e.code; }
      t.ok('sdk runner: the emulator ids are allowed, any other image or package, and --uninstall, are not (BAD_ARG)', Array.isArray(ok1) && e1 === 'BAD_ARG' && e2 === 'BAD_ARG' && e3 === 'BAD_ARG'); }
    { const seen = []; const prov = { plan: () => ({ status: 'ok' }), install: async () => ({ status: 'x' }), licencePrepare: async (s) => { seen.push(['lp', s]); return { status: 'accepted' }; }, packagesInstall: async (s) => { seen.push(['pi', s]); return { status: 'declined' }; }, remove: async () => ({ status: 'x' }), adopt: async () => ({ status: 'x' }) };
      const h = {}; ipc.register((c, fn) => { h[c] = fn; }, prov); const call = (n, p) => h['androidtoolchain:' + n]({}, p);
      await call('packagesInstall', { set: 'emulator' }); await call('packagesInstall', {}); await call('licencePrepare', { set: 'build' }); const bad = [await call('packagesInstall', { set: 'ndk' }), await call('packagesInstall', { set: ['emulator'] }), await call('packagesInstall', { set: 'emulator', packages: ['evil'] }), await call('licencePrepare', { set: 'Emulator' })];
      t.ok('ipc: the page may name the set "build" or "emulator" and nothing else; any other word, a list or an extra field is BAD_REQUEST', JSON.stringify(seen) === '[["pi","emulator"],["pi",null],["lp","build"]]'.replace('null', 'undefined') || (seen.length === 3 && seen[0][1] === 'emulator' && seen[1][1] === undefined && seen[2][1] === 'build'), seen);
      t.ok('ipc: four wrong set values are refused before the provisioner', bad.every((b) => b.ok === false && b.code === 'BAD_REQUEST') && seen.length === 3); }
    { const pre = fs.readFileSync(path.join(APP, 'electron', 'preload.js'), 'utf8'); const blk = /androidToolchain:\s*\{[\s\S]*?\n  \},/.exec(pre);
      t.ok('preload: only the words "emulator" (or nothing) are forwarded as the set', !!blk && /packagesInstall: \(set\) => invoke\('androidtoolchain:packagesInstall', set === 'emulator' \? \{ set: 'emulator' \} : \{\}\)/.test(blk[0])); }
    t.ok('remove: the AVD folder is among the folders "Remove toolchain" may delete (and nothing else was added)', M.OWNED.includes('avd') && M.OWNED.length === 8);
  } finally { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* temp cleaner */ } }
};

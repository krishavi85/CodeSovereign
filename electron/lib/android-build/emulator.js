'use strict';
/* A4: run the built APK in an emulator that CodeSovereign created in its own folder. Steps, in order, each with its own status:
 *   gate -> accel -> avd -> boot -> install -> launch -> ui -> observe -> shutdown
 * Nothing here downloads anything: the emulator and the system image come from the approved provisioner (A2/A4). Every process is started directly (no shell,
 * no .bat): emulator.exe, adb.exe and `java ... AvdManagerCli`. adb always names ONE device (the emulator this run started, on a fixed console port), so a
 * phone or another emulator on the machine is never touched. The package name is validated before it reaches the device shell. The emulator is shut down
 * in every case. Label: "built and launched in an emulator, NOT isolated" (the emulator is a VM, the build and this tooling still run with the user's rights). */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const doctor = require('../android-doctor');

const STEPS = Object.freeze(['gate', 'accel', 'avd', 'boot', 'install', 'launch', 'ui', 'observe', 'shutdown']);
const LABEL = 'built and launched in an emulator, NOT isolated (the build and these tools ran with your user rights)';
const IMAGE = 'system-images;' + doctor.MATRIX.platform + ';google_apis;x86_64';
const AVD_NAME = 'codesovereign-api36';
const PORT = 5584;                                    // console port; adb serial emulator-5584; the default 5554 may belong to the user's own emulator
const SERIAL = 'emulator-' + PORT;
const PKG_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

function packageOf(projectDir) { // applicationId from the app's Gradle script (validated: it later reaches the device shell)
  for (const f of ['build.gradle.kts', 'build.gradle']) {
    let t; try { t = fs.readFileSync(path.join(projectDir, 'app', f), 'utf8'); } catch (_) { continue; }
    const m = /applicationId\s*(?:=|\()?\s*["']([^"']+)["']/.exec(t); if (m && PKG_RE.test(m[1]) && m[1].length <= 120) return m[1];
  }
  return null;
}

/* ---- the on-screen UI, read through uiautomator's XML dump (A9) ---- */
const XML_ENT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&#10;': ' ', '&#13;': ' ' };
function parseUi(xml) {
  const nodes = []; const re = /<node\b[^>]*>/g; let m; const text = String(xml || '');
  while ((m = re.exec(text)) !== null && nodes.length < 2000) {
    const a = {}; const ar = /([A-Za-z][\w-]*)="([^"]*)"/g; let x;
    while ((x = ar.exec(m[0])) !== null) a[x[1]] = x[2].replace(/&(?:amp|lt|gt|quot|apos|#10|#13);/g, (e) => XML_ENT[e] || e);
    const b = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(a.bounds || '');
    nodes.push({ cls: a.class || '', pkg: a.package || '', text: a.text || '', id: a['resource-id'] || '', clickable: a.clickable === 'true', enabled: a.enabled !== 'false', box: b ? [Number(b[1]), Number(b[2]), Number(b[3]), Number(b[4])] : null });
  }
  return nodes;
}
const centre = (n) => (n && n.box && n.box[2] > n.box[0] && n.box[3] > n.box[1] ? [Math.round((n.box[0] + n.box[2]) / 2), Math.round((n.box[1] + n.box[3]) / 2)] : null);
const PROBE = 'csprobe7';                                   // the one constant typed into the app: letters and digits only, nothing from outside reaches the device shell

function emuEnv(root, sdk) {
  const e = process.env; const sys = e.SystemRoot || e.windir || '';
  const env = { ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk, ANDROID_AVD_HOME: path.join(root, 'avd'), ANDROID_USER_HOME: path.join(root, 'android-user'), ANDROID_EMULATOR_HOME: path.join(root, 'android-user'),
    JAVA_HOME: path.join(root, 'jdk-17'), TEMP: e.TEMP || os.tmpdir(), TMP: e.TMP || e.TEMP || os.tmpdir(), PATH: sys ? path.join(sys, 'System32') : '' };
  for (const k of ['SystemRoot', 'windir', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA']) { if (e[k]) env[k] = e[k]; }
  return env;
}

function defaultExec(cmd, args, o) {
  return new Promise((resolve) => {
    let child; try { child = spawn(cmd, args, { cwd: o.cwd, env: o.env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { return resolve({ code: -1, stdout: '', stderr: String(e && e.message || e), spawnError: true }); }
    let out = '', err = '', done = false; const kill = () => { try { require('../killtree').killTree(child); } catch (_) { try { child.kill(); } catch (__) { /* gone */ } } };
    const timer = setTimeout(() => { done = true; kill(); setTimeout(() => resolve({ code: -2, stdout: out, stderr: err + '\n[timed out]', timedOut: true }), 300); }, o.timeoutMs || 60000);
    child.stdout.on('data', (d) => { if (out.length < 2e6) out += d; }); child.stderr.on('data', (d) => { if (err.length < 2e6) err += d; });
    child.on('error', (e) => { err += String(e && e.message || e); }); child.on('close', (c) => { if (done) return; clearTimeout(timer); resolve({ code: c == null ? -1 : c, stdout: out, stderr: err }); });
    child.stdin.on('error', () => { /* exited early */ }); try { child.stdin.end(o.input == null ? '' : String(o.input)); } catch (_) { /* */ }
  });
}
function defaultStart(cmd, args, o) { // the long-lived emulator process
  const child = spawn(cmd, args, { cwd: o.cwd, env: o.env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] }); let log = '';
  const add = (d) => { if (log.length < 1e6) log += d; }; child.stdout.on('data', add); child.stderr.on('data', add);
  let exited = false; child.on('close', () => { exited = true; }); child.on('error', (e) => { log += String(e && e.message || e); exited = true; });
  return { output: () => log, exited: () => exited, kill: async () => { try { await require('../killtree').killTree(child); } catch (_) { try { child.kill(); } catch (__) { /* gone */ } } } };
}

function createEmulatorRunner(opts) {
  const o = opts || {}; const exec = o.exec || defaultExec; const start = o.start || defaultStart; const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const capture = o.capture || ((adb, args, env) => { const r = require('child_process').spawnSync(adb, args, { env, maxBuffer: 16 * 1024 * 1024, timeout: 20000, windowsHide: true }); return r.status === 0 ? r.stdout : null; });
  const bootTimeoutMs = o.bootTimeoutMs || 8 * 60 * 1000; const pollMs = o.pollMs == null ? 3000 : o.pollMs;

  async function run(r) {
    const req = r || {}; const rootDir = req.root || doctor.fixedRoot(); const projectDir = req.projectDir;
    const steps = STEPS.map((id) => ({ id, status: 'pending' })); const by = (id) => steps.find((s) => s.id === id);
    const out = { status: 'running', label: LABEL, isolation: 'NOT_ISOLATED', steps, evidence: { avd: AVD_NAME, serial: SERIAL, image: IMAGE } };
    const emit = () => { try { if (req.onStep) req.onStep(JSON.parse(JSON.stringify({ steps }))); } catch (_) { /* a listener must not break the run */ } };
    const begin = (id) => { const s = by(id); s.status = 'running'; s._t = Date.now(); emit(); return s; };
    const end = (s, status, extra) => { s.status = status; s.ms = Date.now() - s._t; delete s._t; Object.assign(s, extra || {}); emit(); };
    const finish = (status, step, code, note) => { for (const s of steps) { if (s.status === 'pending' && s.id !== 'shutdown') s.status = 'skipped'; } Object.assign(out, { status, failedStep: step || null, reason: code || null, note: note || null }); emit(); return out; };

    // 1. gate: the doctor's optional items and the APK this run is allowed to install
    let s = begin('gate'); const diag = (o.diagnose || doctor.diagnose)({ root: rootDir, env: req.env || process.env, projectDir }); const sdk = diag.paths && diag.paths.sdk;
    const ok = (id) => (diag.items.find((i) => i.id === id) || {}).ok;
    const need = !diag.ready ? diag.blocker : !ok('emulator') ? 'EMULATOR_MISSING' : !ok('system-image') ? 'SYSTEM_IMAGE_MISSING' : !ok('cmdline-tools') ? 'CMDLINE_TOOLS_MISSING' : null;
    if (need || !sdk) { end(s, 'blocked', { code: need || 'ANDROID_SDK_REQUIRED' }); return finish('blocked', 'gate', need || 'ANDROID_SDK_REQUIRED', 'the emulator and its system image are installed through the approved installer; nothing is downloaded here'); }
    const apk = req.apkPath; let apkSha = null;
    try { apkSha = crypto.createHash('sha256').update(fs.readFileSync(apk)).digest('hex'); } catch (_) { /* below */ }
    if (!apkSha || (req.apkSha256 && apkSha !== req.apkSha256)) { end(s, 'blocked', { code: apkSha ? 'APK_CHANGED' : 'APK_MISSING' }); return finish('blocked', 'gate', apkSha ? 'APK_CHANGED' : 'APK_MISSING', 'the APK is not the file the build stages inspected'); }
    const pkg = req.applicationId != null ? (typeof req.applicationId === 'string' && PKG_RE.test(req.applicationId) && req.applicationId.length <= 120 ? req.applicationId : null) : packageOf(projectDir || '');
    if (!pkg) { end(s, 'blocked', { code: 'APPLICATION_ID_UNKNOWN' }); return finish('blocked', 'gate', 'APPLICATION_ID_UNKNOWN', 'no valid applicationId was found in app/build.gradle(.kts)'); }
    out.evidence.applicationId = pkg; out.evidence.apkSha256 = apkSha; end(s, 'passed');

    const env = emuEnv(rootDir, sdk); const exe = process.platform === 'win32' ? '.exe' : '';
    const emu = path.join(sdk, 'emulator', 'emulator' + exe), adb = path.join(sdk, 'platform-tools', 'adb' + exe);
    const java = path.join(rootDir, 'jdk-17', 'bin', 'java' + exe); const tools = path.join(sdk, 'cmdline-tools', 'latest');
    const adbq = (args, ms, input) => exec(adb, ['-s', SERIAL].concat(args), { cwd: rootDir, env, timeoutMs: ms || 20000, signal: req.signal, input });
    let proc = null;
    const shutdown = async () => {                                         // runs in every case
      const st = by('shutdown'); if (!proc) { st.status = 'skipped'; emit(); return; } st._t = Date.now(); st.status = 'running';
      try { if (proc) { await exec(adb, ['-s', SERIAL, 'emu', 'kill'], { cwd: rootDir, env, timeoutMs: 8000 }); await sleep(Math.min(1500, pollMs)); await proc.kill(); } } catch (_) { /* best effort */ }
      st.status = 'passed'; st.ms = Date.now() - st._t; delete st._t; emit();
    };
    try {
      // 2. acceleration: the emulator's own check; without it x86_64 images are unusably slow, so this is a block, not a try
      s = begin('accel'); const ac = await exec(emu, ['-accel-check'], { cwd: rootDir, env, timeoutMs: 30000, signal: req.signal }); const acText = (ac.stdout || '') + (ac.stderr || '');
      out.evidence.accel = acText.replace(/\s+/g, ' ').slice(0, 300);
      if (ac.code !== 0 || /not (?:installed|usable)|unavailable|is not available/i.test(acText) && !/is installed and usable/i.test(acText)) { end(s, 'blocked', { code: 'NO_EMULATOR_ACCELERATION' }); return finish('blocked', 'accel', 'NO_EMULATOR_ACCELERATION', 'the emulator reports no usable hardware acceleration; CodeSovereign does not change Windows features. See the note in the plan (section 10).'); }
      end(s, 'passed');

      // 3. the AVD, created in CodeSovereign's own folder through avdmanager's Java class (not avdmanager.bat)
      s = begin('avd'); fs.mkdirSync(path.join(rootDir, 'avd'), { recursive: true });
      const jar = path.join(tools, 'lib', 'avdmanager-classpath.jar');
      const cr = await exec(java, ['-Dcom.android.sdkmanager.toolsdir=' + tools, '-Duser.home=' + path.join(rootDir, 'android-user'), '-classpath', jar, 'com.android.sdklib.tool.AvdManagerCli', 'create', 'avd', '-n', AVD_NAME, '-k', IMAGE, '-d', 'pixel_5', '--force'], { cwd: rootDir, env, timeoutMs: 120000, signal: req.signal, input: 'no\n' });
      if (cr.code !== 0 || !fs.existsSync(path.join(rootDir, 'avd', AVD_NAME + '.ini'))) { end(s, 'failed', { code: 'AVD_CREATE_FAILED', tail: ((cr.stdout || '') + (cr.stderr || '')).slice(-400) }); return finish('failed', 'avd', 'AVD_CREATE_FAILED'); }
      end(s, 'passed');

      // 4. boot (headless, no snapshot, software GPU) and wait for it to finish
      s = begin('boot'); proc = start(emu, ['-avd', AVD_NAME, '-port', String(PORT), '-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot', '-no-metrics', '-gpu', 'swiftshader_indirect', '-read-only'], { cwd: rootDir, env });
      const t0 = Date.now(); let booted = false;
      while (Date.now() - t0 < bootTimeoutMs) {
        if (req.signal && req.signal.aborted) { end(s, 'failed', { code: 'CANCELLED' }); return finish('failed', 'boot', 'CANCELLED'); }
        if (proc.exited()) { end(s, 'failed', { code: 'EMULATOR_EXITED', tail: proc.output().slice(-600) }); return finish('failed', 'boot', 'EMULATOR_EXITED'); }
        const g = await adbq(['shell', 'getprop', 'sys.boot_completed'], 8000); if (/^1/.test((g.stdout || '').trim())) { booted = true; break; }
        await sleep(pollMs);
      }
      if (!booted) { end(s, 'failed', { code: 'EMULATOR_BOOT_TIMEOUT', tail: proc.output().slice(-600) }); return finish('failed', 'boot', 'EMULATOR_BOOT_TIMEOUT'); }
      end(s, 'passed');

      // 5. install: onto this emulator only, and only the hash-checked file
      s = begin('install'); const inst = await adbq(['install', '-r', '-t', apk], 180000); const instOut = (inst.stdout || '') + (inst.stderr || '');
      if (!/Success/i.test(instOut)) { end(s, 'failed', { code: 'ADB_INSTALL_FAILED', tail: instOut.slice(-400) }); return finish('failed', 'install', 'ADB_INSTALL_FAILED'); }
      end(s, 'passed');

      // 6. launch and 7. observe
      s = begin('launch'); await adbq(['logcat', '-c'], 8000); const l = await adbq(['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1'], 30000);
      if (!(/Events injected: 1/.test(l.stdout || '') || l.code === 0)) { end(s, 'failed', { code: 'LAUNCH_FAILED', tail: ((l.stdout || '') + (l.stderr || '')).slice(-300) }); return finish('failed', 'launch', 'LAUNCH_FAILED'); }
      end(s, 'passed'); await sleep(Math.min(6000, pollMs * 2));

      // 7. ui: the app's own window must be on screen with real content; then ONE interaction (type a constant into the first text field, tap the first button)
      // and a second read. A pass needs the app still in the foreground afterwards; whether the tap had a visible effect is reported, not demanded (other apps differ).
      s = begin('ui');
      const dumpUi = async () => {
        for (let i = 0; i < 4; i++) {
          const dmp = await adbq(['shell', 'uiautomator', 'dump', '/data/local/tmp/cs-ui.xml'], 30000);
          if (dmp.code === 0 && /dumped to/i.test((dmp.stdout || '') + (dmp.stderr || ''))) { const cat = await adbq(['exec-out', 'cat', '/data/local/tmp/cs-ui.xml'], 20000); const nodes = parseUi(cat.stdout || ''); if (nodes.length) return nodes; }
          await sleep(Math.min(1500, pollMs));
        }
        return null;
      };
      const mine = (nodes) => nodes.filter((n) => n.pkg === pkg);
      const shots = []; const shoot = (name) => { const img = capture(adb, ['-s', SERIAL, 'exec-out', 'screencap', '-p'], env); if (img && img.length > 1000 && projectDir) { try { fs.mkdirSync(path.join(projectDir, '.sovereign', 'mobile'), { recursive: true }); fs.writeFileSync(path.join(projectDir, '.sovereign', 'mobile', name), img); shots.push('.sovereign/mobile/' + name); } catch (_) { /* optional */ } } };
      const n1 = await dumpUi();
      if (!n1) { end(s, 'failed', { code: 'UI_DUMP_FAILED' }); return finish('failed', 'ui', 'UI_DUMP_FAILED', 'the screen content could not be read (uiautomator did not answer)'); }
      const m1 = mine(n1); const texts1 = m1.filter((n) => n.text).map((n) => n.text.slice(0, 60));
      if (!m1.length) {
        // say what IS on screen and what the log says, so the failure can be understood (a crash, a system dialog, the launcher)
        const lcf = await adbq(['logcat', '-d', '-t', '800'], 15000); const escp = pkg.replace(/\./g, '\\.');
        out.evidence.ui = { elements: 0, packagesSeen: Array.from(new Set(n1.map((n) => n.pkg).filter(Boolean))).slice(0, 8), textsSeen: n1.filter((n) => n.text).map((n) => n.text.slice(0, 60)).slice(0, 8), logcatTail: String(lcf.stdout || '').split('\n').filter((x) => new RegExp(escp + '|AndroidRuntime|FATAL|ANR in').test(x)).slice(-25).join('\n') };
        shoot('ui-failed.png'); out.evidence.ui.screenshots = shots;
        end(s, 'failed', { code: 'APP_NOT_IN_FOREGROUND' }); return finish('failed', 'ui', 'APP_NOT_IN_FOREGROUND', 'the app\'s window is not what is on screen'); }
      shoot('launch.png');
      const edit = m1.find((n) => /EditText$/.test(n.cls) && n.enabled && centre(n)); const button = m1.find((n) => /Button$/.test(n.cls) && n.clickable && n.enabled && centre(n));
      const ui = { elements: m1.length, textElements: texts1.length, texts: texts1.slice(0, 8), interaction: 'none', visibleEffect: null };
      if (edit && button) {
        const ce = centre(edit); await adbq(['shell', 'input', 'tap', String(ce[0]), String(ce[1])], 10000); await adbq(['shell', 'input', 'text', PROBE], 10000);
        const nMid = (await dumpUi()) || n1; ui.typedSeen = mine(nMid).some((n) => /EditText$/.test(n.cls) && n.text.indexOf(PROBE) >= 0); const b2 = mine(nMid).find((n) => /Button$/.test(n.cls) && n.clickable && n.enabled && centre(n) && n.id === button.id) || button; const cb = centre(b2);
        await adbq(['shell', 'input', 'tap', String(cb[0]), String(cb[1])], 10000); let n2 = null; ui.reads = 0;
        for (let k = 0; k < 3; k++) {                      // the list may need a moment to redraw: read up to three times before calling it "no visible effect"
          await sleep(Math.min(1500, pollMs)); n2 = await dumpUi(); ui.reads++;
          if (!n2 || mine(n2).some((n) => n.text.indexOf(PROBE) >= 0 && !/EditText$/.test(n.cls))) break;
        }
        ui.interaction = 'typed one constant and tapped the first button';
        if (!n2 || !mine(n2).length) { out.evidence.ui = ui; end(s, 'failed', { code: 'APP_LEFT_FOREGROUND_AFTER_TAP' }); return finish('failed', 'ui', 'APP_LEFT_FOREGROUND_AFTER_TAP', 'after the tap the app\'s window was no longer on screen (it may have crashed or closed)'); }
        ui.visibleEffect = mine(n2).some((n) => n.text.indexOf(PROBE) >= 0 && !/EditText$/.test(n.cls)); ui.textElementsAfter = mine(n2).filter((n) => n.text).length; ui.textsAfter = mine(n2).filter((n) => n.text).map((n) => n.text.slice(0, 60)).slice(0, 8); ui.tapAt = cb; shoot('after-tap.png');
      }
      ui.screenshots = shots; out.evidence.ui = ui; out.evidence.screenshot = shots[0] || out.evidence.screenshot;
      end(s, 'passed', { elements: ui.elements, effect: ui.visibleEffect });
      s = begin('observe'); const pid = await adbq(['shell', 'pidof', pkg], 8000); const running = /\d/.test((pid.stdout || '').trim());
      const lc = await adbq(['logcat', '-d', '-t', '800'], 15000); const lt = lc.stdout || ''; const esc = pkg.replace(/\./g, '\\.');
      const crashed = new RegExp('FATAL EXCEPTION[\\s\\S]{0,300}' + esc + '|ANR in ' + esc + '|Force finishing activity .*' + esc, 'i').test(lt) || /FATAL EXCEPTION/.test(lt) && new RegExp('Process: ' + esc).test(lt);
      out.evidence.logcatTail = lt.split('\n').filter((x) => new RegExp(esc + '|AndroidRuntime|FATAL').test(x)).slice(-25).join('\n');
      out.evidence.processAlive = running; out.evidence.crashed = crashed;
      if (crashed || !running) { end(s, 'failed', { code: crashed ? 'APP_CRASHED_ON_LAUNCH' : 'APP_NOT_RUNNING' }); return finish('failed', 'observe', crashed ? 'APP_CRASHED_ON_LAUNCH' : 'APP_NOT_RUNNING'); }
      end(s, 'passed');
      return finish('passed', null, null, 'the APK installed, the app window was on screen with content, one scripted interaction (type a constant, tap the first button) left it on screen, and the log shows no crash; this is a smoke check, NOT a test of its behaviour, and NOT isolated');
    } catch (e) {
      const cur = steps.find((x) => x.status === 'running'); if (cur) end(cur, 'failed', { code: 'ERROR' });
      return finish('failed', cur ? cur.id : null, 'ERROR', String(e && e.message || e).slice(0, 200));
    } finally { await shutdown(); }
  }
  return { run };
}

module.exports = { parseUi, PROBE, STEPS, LABEL, IMAGE, AVD_NAME, SERIAL, PORT, PKG_RE, packageOf, createEmulatorRunner, emuEnv };

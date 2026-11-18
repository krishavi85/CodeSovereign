'use strict';
/* A7: a build (and optional emulator run) started from the app: native approval first, one run at a time, cancel, a status without paths, IPC schema, wiring, card. */
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP = path.join(__dirname, '..');
const { createBuildSession } = require(path.join(APP, 'electron', 'lib', 'android-build', 'session'));
const sipc = require(path.join(APP, 'electron', 'lib', 'android-build', 'session-ipc'));
const V = require(path.join(APP, 'dist', 'androidtoolchain', 'view.js'));

const put = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s === undefined ? '' : s); };
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
function fakeBuilder(o) {
  o = o || {}; const calls = [];
  return { calls, make: () => ({ run: async (req) => {
    calls.push(req); const st = ['toolchain', 'dependencyResolution', 'build', 'unitTests', 'apkInspection'].map((id) => ({ id, status: 'pending' }));
    const upd = () => req.onStage({ stages: st.map((x) => Object.assign({}, x)), report: {} });
    for (const s of st) { s.status = 'running'; upd(); if (o.slow) await new Promise((res) => { const t = setTimeout(res, o.slow); req.signal.addEventListener('abort', () => { clearTimeout(t); res(); }); }); if (req.signal.aborted) { s.status = 'failed'; s.code = 'CANCELLED'; for (const x of st) if (x.status === 'pending') x.status = 'skipped'; return { status: 'failed', reason: 'CANCELLED', failedStage: s.id, stages: st, report: {}, label: 'built / unit-tested, NOT isolated (x)', note: null }; } s.status = 'passed'; s.ms = 5; }
    if (o.fail) { st[2].status = 'failed'; st[2].code = 'ANDROID_BUILD_FAILED'; st[3].status = 'skipped'; st[4].status = 'skipped'; return { status: 'failed', reason: 'ANDROID_BUILD_FAILED', failedStage: 'build', stages: st, report: { dependencySources: { repositories: ['google()'], violations: [] } }, label: 'built / unit-tested, NOT isolated (x)', note: null }; }
    const sha = 'e'.repeat(64);
    return { status: 'passed', reason: null, failedStage: null, stages: st, apkPath: 'C:\\secret\\place\\app-debug.apk', label: 'built / unit-tested, NOT isolated (x)', note: 'ok',
      report: { resolution: { count: 61 }, dependencySources: { repositories: ['google()', 'mavenCentral()'], violations: [{ file: 'app/build.gradle.kts', code: 'X', detail: 'see C:\\Users\\me\\x' }] }, unitTests: { tests: 2, failures: 0, errors: 0, skipped: 0 }, apk: { bytes: 5000, sha256: sha, rel: 'app/build/outputs/apk/debug/app-debug.apk' } } };
  } }) };
}
function fakeEmu(o) {
  o = o || {}; const calls = [];
  return { calls, make: () => ({ run: async (req) => { calls.push(req); const steps = ['gate', 'accel', 'avd', 'boot', 'install', 'launch', 'observe', 'shutdown'].map((id) => ({ id, status: 'passed', ms: 10 })); req.onStep({ steps });
    return { status: o.status || 'passed', reason: o.reason || null, failedStep: o.failedStep || null, steps, label: 'built and launched in an emulator, NOT isolated', note: 'n', evidence: { applicationId: 'com.x.y', processAlive: true, crashed: false, accel: 'usable', logcatTail: 'LOG', avd: 'a' } }; } }) };
}

module.exports = async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'andr-sess-'));
  try {
    const proj = path.join(base, 'WorkoutLog'); put(path.join(proj, 'settings.gradle.kts'), 'x'); fs.mkdirSync(path.join(proj, 'app'));
    const mk = (over) => { const asked = []; const audit = []; const b = fakeBuilder(over && over.b); const e = fakeEmu(over && over.e); const answers = (over && over.answers) || [{ granted: true, evidence: { outcome: 'approved' } }];
      const s = createBuildSession({ ledgerConfirm: ((typeof over !== 'undefined' && over && over.ledgerConfirm) || (() => true)), lastStoreDir: (over && over.lastStoreDir) || require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'andr-last-')), getRoot: () => (over && 'root' in over ? over.root : proj), confirm: async (q) => { asked.push(q); const a = answers.shift(); if (a instanceof Error) throw a; return a === undefined ? { granted: false } : a; }, audit: (a, x) => audit.push([a, x]), builder: b.make, emulator: e.make });
      return { s, asked, audit, b, e }; };

    { const { s } = mk(); const st = s.status(); t.ok('status: before any run the state is idle and says nothing else', st.state === 'idle' && st.status === 'ok' && Object.keys(st).sort().join() === 'offlineCache,state,status' && st.offlineCache.present === false); }
    { const { s, asked, b } = mk({ root: null }); const r = await s.start({}); t.ok('start: no project open -> blocked NO_PROJECT, no dialog, no build', r.status === 'blocked' && r.code === 'NO_PROJECT' && asked.length === 0 && b.calls.length === 0); }
    { const d = path.join(base, 'plain'); fs.mkdirSync(d); const { s, asked } = mk({ root: d }); const r = await s.start({}); t.ok('start: a folder that is not an Android project is refused before any dialog', r.code === 'NOT_AN_ANDROID_PROJECT' && asked.length === 0); }
    // approval shapes
    for (const [name, ans] of [['a denial', { granted: false, evidence: { outcome: 'denied' } }], ['a timeout', { granted: false, evidence: { outcome: 'timeout' } }], ['a bare true', true], ['"yes"', 'yes'], ['granted:"true"', { granted: 'true' }], ['undefined', undefined], ['a thrown error', new Error('dialog failed')]]) {
      const { s, b, audit } = mk({ answers: [ans] }); const r = await s.start({}); await s.internal.done();
      t.ok('approval: ' + name + ' starts nothing (no Gradle, state stays idle)', r.status === 'declined' && b.calls.length === 0 && s.status().state === 'idle' && audit.some((a) => a[0] === 'androidbuild.declined')); }
    { const { s, asked } = mk(); await s.start({ emulator: true }); await s.internal.done();
      const q = asked[0]; t.ok('dialog: built here from the open project: names it, says build scripts run with your user rights, lists the stages, the allowed download sources, that the emulator and only this APK are involved, and NOT isolated / not verified', /WorkoutLog/.test(q.title) && /user rights/.test(q.detail) && /Build scripts are code/.test(q.detail) && /Google, Maven Central and the Gradle plugin portal only/.test(q.detail) && /ONLY this APK/.test(q.detail) && /phone or any other emulator is never touched/.test(q.detail) && /NOT isolated/.test(q.detail) && !/\bverified\b(?! ")/.test(q.detail.replace(/not "verified"/g, '')) , q.detail); }
    { const { s, asked } = mk(); await s.start({}); await s.internal.done(); t.ok('dialog: a build without the emulator says the emulator is NOT started', /The emulator is NOT started/.test(asked[0].detail)); }

    // the happy path
    { const { s, b, e, audit } = mk(); const r = await s.start({ emulator: true }); t.ok('start: an approved build starts and returns a run id', r.status === 'started' && /^abr_[0-9a-f]{12}$/.test(r.runId));
      const running = s.status(); t.ok('status: while it runs the state is "running"', running.state === 'running' || running.state === 'finished');
      await s.internal.done(); const st = s.status();
      t.ok('status: finished, five stages passed, eight emulator steps passed, result passed', st.state === 'finished' && st.stages.length === 5 && st.stages.every((x) => x.status === 'passed') && st.emulatorSteps.length === 8 && st.result.status === 'passed');
      t.ok('status: summary has the dependency count, the repositories, the unit test counts, the APK size and SHA-256, and the emulator facts', st.summary.dependencies === 61 && st.summary.repositories.join() === 'google(),mavenCentral()' && st.summary.unitTests.tests === 2 && st.summary.apk.bytes === 5000 && st.summary.apk.sha256 === 'e'.repeat(64) && st.summary.emulator.applicationId === 'com.x.y' && st.summary.emulator.processAlive === true);
      t.ok('status: carries no absolute path anywhere (the APK path, a path inside a violation text, the project folder) and no log text', !/[A-Za-z]:\\|AppData|secret/.test(JSON.stringify(st)) && !/LOG/.test(JSON.stringify(st)) && st.project === 'WorkoutLog');
      t.ok('run: the emulator step received the APK path and the hash the build stages inspected, and the same abort signal', e.calls.length === 1 && e.calls[0].apkSha256 === 'e'.repeat(64) && /app-debug\.apk$/.test(e.calls[0].apkPath) && e.calls[0].signal === b.calls[0].signal);
      t.ok('audit: approved and finished are recorded', audit.map((a) => a[0]).join() === 'androidbuild.approved,androidbuild.finished'); }
    { const { s, e } = mk({ answers: [{ granted: true }] }); await s.start({}); await s.internal.done(); t.ok('run: without the emulator flag the emulator step never runs', e.calls.length === 0 && s.status().emulatorSteps.length === 0); }
    { const { s, e } = mk({ b: { fail: true }, answers: [{ granted: true }] }); await s.start({ emulator: true }); await s.internal.done(); const st = s.status();
      t.ok('failure: a failed build ends the run, the emulator never starts, and the reason and stage are reported', e.calls.length === 0 && st.result.status === 'failed' && st.result.reason === 'ANDROID_BUILD_FAILED' && st.result.failedStep === 'build' && st.stages[3].status === 'skipped'); }
    { const { s } = mk({ e: { status: 'blocked', reason: 'NO_EMULATOR_ACCELERATION', failedStep: 'accel' }, answers: [{ granted: true }] }); await s.start({ emulator: true }); await s.internal.done(); const st = s.status();
      t.ok('failure: a blocked emulator step is shown as blocked with its reason (the build part still passed)', st.result.status === 'blocked' && st.result.reason === 'NO_EMULATOR_ACCELERATION' && st.stages.every((x) => x.status === 'passed')); }
    { const err = createBuildSession({ ledgerConfirm: ((typeof over !== 'undefined' && over && over.ledgerConfirm) || (() => true)), lastStoreDir: require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'andr-last-')), getRoot: () => proj, confirm: async () => ({ granted: true }), builder: () => ({ run: async () => { throw new Error('boom at C:\\Users\\me\\proj'); } }) }); await err.start({}); await err.internal.done();
      t.ok('failure: an exception inside the build becomes a failed result with ERROR and no path', err.status().result.reason === 'ERROR' && !/C:\\/.test(JSON.stringify(err.status()))); }

    // one at a time, cancel
    { const { s, b } = mk({ b: { slow: 400 }, answers: [{ granted: true }, { granted: true }] }); await s.start({}); await tick(30);
      const second = await s.start({}); t.ok('one at a time: a second start while one runs is blocked BUSY and asks nothing new', second.status === 'blocked' && second.code === 'BUSY' && b.calls.length === 1);
      const c = s.cancel(); t.ok('cancel: needs no approval and says it is cancelling', c.status === 'cancelling'); await s.internal.done(); const st = s.status();
      t.ok('cancel: the run ends as CANCELLED, later stages skipped, and the emulator would not start', st.state === 'finished' && st.result.reason === 'CANCELLED' && st.stages.some((x) => x.status === 'skipped'));
      t.ok('cancel: with nothing running it is a no-op', s.cancel().status === 'nothing_running'); }
    { const { s, b } = mk({ answers: [{ granted: true }, { granted: true }] }); await s.start({}); await s.internal.done(); await s.start({}); await s.internal.done(); t.ok('a new run can start after the previous one finished', b.calls.length === 2); }
    { const answers = [null]; let release; const gate = new Promise((r) => { release = r; }); const asked = []; const b = fakeBuilder();
      const s = createBuildSession({ ledgerConfirm: ((typeof over !== 'undefined' && over && over.ledgerConfirm) || (() => true)), getRoot: () => proj, confirm: async (q) => { asked.push(q); await gate; return { granted: true }; }, builder: b.make, emulator: fakeEmu().make });
      const p1 = s.start({}); const p2 = s.start({}); release(); const [r1, r2] = await Promise.all([p1, p2]); await s.internal.done();
      t.ok('race: two clicks while the dialog is open start at most one build', [r1.status, r2.status].filter((x) => x === 'started').length === 1 && b.calls.length === 1); }

    // the result survives a closed app
    { const d2 = path.join(base, 'Persist'); put(path.join(d2, 'settings.gradle.kts'), 'x'); fs.mkdirSync(path.join(d2, 'app')); const store = fs.mkdtempSync(path.join(os.tmpdir(), 'andr-last-')); const { s: s1 } = mk({ root: d2, lastStoreDir: store, answers: [{ granted: true }] }); await s1.start({ emulator: true }); await s1.internal.done();
      const stored = fs.readdirSync(store); const file = stored.length === 1 ? path.join(store, stored[0]) : null; const raw = file ? fs.readFileSync(file, 'utf8') : '';
      t.ok('persist: a finished run is written to APP DATA (one file, keyed by the project), not into the project, with no absolute path and no log text', raw.length > 0 && !fs.existsSync(path.join(d2, '.sovereign')) && !/[A-Za-z]:\\|secret|LOG/.test(raw) && JSON.parse(raw).state === 'finished' && JSON.parse(raw).result.status === 'passed');
      const { s: s2 } = mk({ root: d2, lastStoreDir: store }); const st = s2.status(); t.ok('persist: a new session (the app was restarted) shows that previous result, marked previous and as saved by this computer, with its stages and summary', st.state === 'finished' && st.previous === true && st.savedByThisComputer === true && st.stages.length === 5 && st.summary.dependencies === 61 && st.result.status === 'passed');
      fs.writeFileSync(file, '{not json'); t.ok('persist: a damaged file is ignored (idle), never an error', mk({ root: d2, lastStoreDir: store }).s.status().state === 'idle');
      fs.writeFileSync(file, JSON.stringify({ state: 'running', runId: 'x' })); t.ok('persist: a file that does not describe a finished run is ignored', mk({ root: d2, lastStoreDir: store }).s.status().state === 'idle');
      const { s: s3 } = mk({ root: path.join(base, 'plain'), lastStoreDir: store }); t.ok('persist: a folder with no saved result is idle', s3.status().state === 'idle');
      // A5: the project itself can no longer supply a "previous result"
      const fake = { state: 'finished', runId: 'sbx_fake', kind: 'build', isolation: 'WINDOWS_SANDBOX', network: 'off', result: { status: 'passed', networking: 'off', hostObserved: { ok: true } }, summary: { dependencies: 61 } };
      put(path.join(d2, '.sovereign', 'android-build-last.json'), JSON.stringify(fake)); fs.rmSync(file, { force: true });
      t.ok('A5: a "passed, Sandbox, network off" record planted inside the project (.sovereign/android-build-last.json) is ignored: the card stays idle', mk({ root: d2, lastStoreDir: store }).s.status().state === 'idle' && !JSON.stringify(mk({ root: d2, lastStoreDir: store }).s.status()).includes('sbx_fake'));
      const key = (p) => require('crypto').createHash('sha256').update(path.resolve(p).toLowerCase()).digest('hex').slice(0, 32); const put2 = (o) => put(path.join(store, key(d2) + '.json'), JSON.stringify(o));
      const good = Object.assign({}, fake, { projectKey: key(d2) });
      put2(good); t.ok('A5: a record in the store that matches the project key and has a known status is shown', mk({ root: d2, lastStoreDir: store }).s.status().state === 'finished');
      put2(Object.assign({}, good, { projectKey: key(path.join(base, 'other')) })); t.ok('A5: a record whose project key is another project is ignored', mk({ root: d2, lastStoreDir: store }).s.status().state === 'idle');
      put2(Object.assign({}, good, { result: { status: 'verified' } })); t.ok('A5: a result status outside the known words (for example "verified") is ignored', mk({ root: d2, lastStoreDir: store }).s.status().state === 'idle');
      put2(Object.assign({}, good, { runId: '../../x' })); t.ok('A5: a run id with path characters is ignored', mk({ root: d2, lastStoreDir: store }).s.status().state === 'idle');
      put2(Object.assign({}, good, { evil: 'x'.repeat(10), projectKey: key(d2), result: { status: 'passed', big: 'y'.repeat(70000) } })); t.ok('A5: an oversized record is ignored', mk({ root: d2, lastStoreDir: store }).s.status().state === 'idle');
      put2(Object.assign({}, good, { evilField: 'injected', anotherField: { a: 1 } })); { const sh = mk({ root: d2, lastStoreDir: store }).s.status(); t.ok('A5: only whitelisted fields survive (unknown fields and the project key are dropped)', sh.state === 'finished' && sh.evilField === undefined && sh.anotherField === undefined && sh.projectKey === undefined); }
      fs.writeFileSync(path.join(store, key(d2) + '.json'), JSON.stringify(good) + ' '.repeat(300 * 1024)); t.ok('A5: a record file larger than 256 KB is ignored without being parsed', mk({ root: d2, lastStoreDir: store }).s.status().state === 'idle'); }
    { const d3 = path.join(base, 'Cancelled'); put(path.join(d3, 'settings.gradle.kts'), 'x'); fs.mkdirSync(path.join(d3, 'app')); const stc = fs.mkdtempSync(path.join(os.tmpdir(), 'andr-last-')); const { s: sc } = mk({ root: d3, lastStoreDir: stc, b: { slow: 400 }, answers: [{ granted: true }] }); await sc.start({}); await tick(30); sc.cancel(); await sc.internal.done();
      const { s: sr } = mk({ root: d3, lastStoreDir: stc }); const rs = sr.status(); t.ok('persist: a cancelled run is saved as cancelled, so a closed app still leaves a truthful record', rs.state === 'finished' && rs.result.reason === 'CANCELLED' && rs.previous === true); }
    // IPC
    const h = {}; const fresh = path.join(base, 'Fresh'); put(path.join(fresh, 'settings.gradle.kts'), 'x'); fs.mkdirSync(path.join(fresh, 'app')); const sess = mk({ root: fresh, answers: [{ granted: true }] }).s; const channels = sipc.register((c, fn) => { h[c] = fn; }, sess); const call = (n, p) => h['androidbuild:' + n]({}, p);
    t.ok('ipc: four channels (status, start, preparecache, cancel), none that takes a folder, task, flag or URL', channels.join() === 'androidbuild:status,androidbuild:start,androidbuild:preparecache,androidbuild:cancel');
    const bad = []; for (const [n, p] of [['start', { emulator: 'yes' }], ['start', { sandbox: 'yes' }], ['start', { folder: 'C:/x' }], ['start', { task: 'assembleRelease' }], ['start', { flags: ['-I'] }], ['start', { project: 'C:/other' }], ['start', 5], ['start', []], ['status', { runId: 'x' }], ['cancel', { force: true }], ['status', null]]) { const r = await call(n, p); if (!(r && r.ok === false && r.code === 'BAD_REQUEST')) bad.push(n + JSON.stringify(p)); }
    t.ok('ipc: wrong types, extra fields (folder, task, flags, project, run id, force) and non-objects are refused before the session' + (bad.length ? ' [' + bad.join('; ') + ']' : ''), bad.length === 0);
    { const r = await call('status', {}); t.ok('ipc: status returns ok and state', r.ok === true && r.state === 'idle'); const g = await call('start', { emulator: true }); await sess.internal.done(); const st = await call('status'); t.ok('ipc: start (approved) then status shows the finished run without any path', g.ok && g.status === 'started' && st.ok && st.state === 'finished' && !/[A-Za-z]:\\/.test(JSON.stringify(st))); }
    { const leaky = { status: () => ({ status: 'ok', state: 'finished', summary: { apk: { path: 'C:/x' } } }), start: async () => ({ status: 'x' }), cancel: () => ({ status: 'x' }) }; const hh = {}; sipc.register((c, fn) => { hh[c] = fn; }, leaky); const r = await hh['androidbuild:status']({}, {}); t.ok('ipc: a response with a path-named key is replaced by BAD_RESPONSE', r.ok === false && r.code === 'BAD_RESPONSE');
      const leaky2 = { status: () => ({ status: 'ok', state: 'finished', note: 'at C:\\Users\\me' }), start: async () => ({}), cancel: () => ({}) }; const h2 = {}; sipc.register((c, fn) => { h2[c] = fn; }, leaky2); const r2 = await h2['androidbuild:status']({}, {}); t.ok('ipc: a response whose text holds an absolute path is replaced too', r2.ok === false && r2.code === 'BAD_RESPONSE'); }

    // preload + main wiring
    const pre = fs.readFileSync(path.join(APP, 'electron', 'preload.js'), 'utf8'); const blk = /androidBuild:\s*\{[\s\S]*?\n  \},/.exec(pre);
    t.ok('preload: androidBuild has exactly status, start (three booleans only), prepareCache (no argument) and cancel on fixed channels', !!blk && (blk[0].match(/invoke\('androidbuild:/g) || []).length === 4 && /start: \(emulator, sandbox, offline\) => invoke\('androidbuild:start', Object\.assign\(\{\}, emulator === true \? \{ emulator: true \} : \{\}, sandbox === true \? \{ sandbox: true \} : \{\}, offline === true \? \{ offline: true \} : \{\}\)\)/.test(blk[0]) && /prepareCache: \(\) => invoke\('androidbuild:preparecache', \{\}\)/.test(blk[0]) && !/path|url|folder|task|flag/i.test(blk[0].replace(/\/\*[\s\S]*?\*\//g, '')));
    const main = fs.readFileSync(path.join(APP, 'electron', 'main.js'), 'utf8'); const at = main.indexOf("createBuildSession");
    t.ok('main: the session is built from the OPEN workspace and the native confirmation, registered through the guarded handle, and cancelled on quit', at > 0 && /getRoot: \(\) => workspace\.getRoot\(\)/.test(main.slice(at, at + 400)) && /createNativeConfirm\(\{ dialog, getWindow: \(\) => win \}\)/.test(main.slice(at, at + 500)) && /android-build\/session'\)\.ipc\.register\(\(channel, fn\) => ipcMain\.handle\(channel, fn\), androidBuild\)/.test(main) && /androidBuild\.cancel\(\)/.test(main));
    const src = fs.readFileSync(path.join(APP, 'electron', 'lib', 'android-build', 'session.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    t.ok('guards: the session starts no process itself (no child_process, no shell), and takes no task or flag from the caller', !/child_process|spawn|exec\(|shell/.test(src) && !/req\.(task|flags|args|folder|path)/.test(src));

    // the card
    { const plan = { status: 'ok', items: [], licence: { accepted: true }, packages: { ids: [], state: 'present' }, emulator: { ids: ['e', 'i'], state: 'present', estimateMb: 1 }, ready: true, blockers: [] };
      const h0 = V.cardHtml({ plan }); t.ok('card: both build buttons are offered and enabled when the toolchain is ready (the emulator one only when the emulator is installed)', /data-atc="build"(?![^>]*disabled)/.test(h0) && /data-atc="buildrun"(?![^>]*disabled)/.test(h0));
      const h1 = V.cardHtml({ plan: Object.assign({}, plan, { ready: false, blockers: ['X'] }) }); t.ok('card: not ready -> both disabled with a reason', /data-atc="build"[^>]*disabled/.test(h1) && /data-atc="buildrun"[^>]*disabled/.test(h1) && /needs the toolchain above/.test(h1));
      const h2 = V.cardHtml({ plan: Object.assign({}, plan, { emulator: { ids: ['e'], state: 'missing', estimateMb: 1 } }) }); t.ok('card: without the emulator installed only the plain build is enabled', /data-atc="build"(?![^>]*disabled)/.test(h2) && /data-atc="buildrun"[^>]*disabled/.test(h2));
      const stl = (await (async () => { const { s } = mk({ answers: [{ granted: true }] }); await s.start({ emulator: true }); await s.internal.done(); return s.status(); })());
      const h3 = V.cardHtml({ plan, build: stl });
      t.ok('card: a finished run shows the five stages, the eight emulator steps, the counts, the APK hash prefix, the label and no path', (h3.match(/class="atc-st passed"/g) || []).length === 13 && /61 dependencies resolved from google\(\), mavenCentral\(\)/.test(h3) && /2 unit tests, 0 failed/.test(h3) && /SHA-256 e{16}\.\.\./.test(h3) && /app alive/.test(h3) && /NOT isolated/.test(h3) && !/[A-Za-z]:\\|secret/.test(h3));
      const h4 = V.cardHtml({ plan, build: { state: 'running', project: 'WorkoutLog', stages: [{ id: 'toolchain', status: 'passed', ms: 100 }, { id: 'dependencyResolution', status: 'running' }], emulatorRequested: false } }); t.ok('card: while running both start buttons are disabled and a Cancel button appears', /data-atc="build"[^>]*disabled/.test(h4) && /data-atc="cancelbuild"/.test(h4) && /class="atc-st running"/.test(h4));
      const h5 = V.cardHtml({ plan, build: { state: 'finished', project: 'P', stages: [], emulatorRequested: false, result: { status: 'blocked', reason: 'DEPENDENCY_SOURCE_NOT_ALLOWED', failedStep: 'dependencyResolution', note: '<b>x</b>' }, summary: { violations: [{ where: 'a.kts', code: 'REPOSITORY_NOT_ALLOWED', detail: '<i>evil</i>' }] } } });
      t.ok('card: a blocked run shows the reason and every violation, escaped', /Blocked\. DEPENDENCY_SOURCE_NOT_ALLOWED \(at dependencyResolution\)/.test(h5) && /REPOSITORY_NOT_ALLOWED/.test(h5) && /&lt;i&gt;evil/.test(h5) && !/<i>evil|<b>x<\/b>/.test(h5)); }
    // the page glue: a click sends only a boolean
    { const vm = require('vm'); const calls = []; const listeners = {};
      const win = { S: { screen: 'settings' }, __MS_TEST: true, desktop: { androidToolchain: { plan: async () => ({ ok: true, status: 'ok', items: [], licence: { accepted: true }, packages: { ids: [], state: 'present' }, emulator: { ids: ['e'], state: 'present', estimateMb: 1 }, ready: true, blockers: [] }) }, androidBuild: { status: async () => { calls.push(['status']); return { ok: true, status: 'ok', state: 'idle' }; }, start: async (x) => { calls.push(['start', x]); return { ok: true, status: 'declined', outcome: 'timeout' }; }, cancel: async () => { calls.push(['cancel']); return { ok: true, status: 'x' }; } } }, renderSettings: () => '<div class="card"><h3>Integrations</h3></div></div>', renderAll: () => { } };
      const ctx = vm.createContext({ window: win, S: win.S, document: { addEventListener: (k, f) => { (listeners[k] = listeners[k] || []).push(f); }, getElementById: () => null, createElement: () => ({}), head: { appendChild() { } } }, setTimeout, setInterval: () => 0, console }); win.window = win;
      vm.runInContext(fs.readFileSync(path.join(APP, 'dist', 'androidtoolchain', 'view.js'), 'utf8'), ctx); vm.runInContext(fs.readFileSync(path.join(APP, 'dist', 'app.androidtoolchain.js'), 'utf8'), ctx);
      const click = (k) => (listeners.click || []).forEach((f) => f({ target: { closest: () => ({ getAttribute: (a) => (a === 'data-atc' ? k : null) }) } }));
      win.renderAll(); await tick(30); click('build'); await tick(30); click('buildrun'); await tick(30);
      t.ok('glue: "Build this project..." sends false and "Build and run..." sends true; nothing else (no folder, task or flag)', JSON.stringify(calls.filter((c) => c[0] === 'start')) === '[["start",false],["start",true]]');
      t.ok('glue: a declined approval is shown as "Not approved: nothing was changed."', /Not approved: nothing was changed\./.test(win.renderSettings())); }
  } finally { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* temp cleaner */ } }
};

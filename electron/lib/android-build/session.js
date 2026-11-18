'use strict';
/* A7: one Android build (and optionally the emulator run) started from the app, with a live, sanitized status the Settings card can show.
 * Starting needs its OWN native approval (the build runs the project's Gradle scripts with the user's rights): the dialog is built here from the open
 * project, never from the page. Only { granted: true } counts; a denial, timeout, error or missing dialog starts nothing. One run at a time. Cancel needs no
 * approval (stopping is the safe direction). The status the page sees carries no absolute path. Nothing here is "verified": results keep the NOT-isolated label. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const res = (status, o) => Object.assign({ status }, o || {});
const pick = (o, keys) => { const r = {}; for (const k of keys) { if (o && o[k] !== undefined && o[k] !== null) r[k] = o[k]; } return r; };

function createBuildSession(deps) {
  const d = deps || {};
  const now = d.now || Date.now;
  const builder = d.builder || (() => require('./index').createBuilder());
  const emulator = d.emulator || (() => require('./emulator').createEmulatorRunner());
  const sandboxBuilder = d.sandboxBuilder || (() => require('./sandbox').createSandboxBuilder({}));
  const sandboxAvailable = d.sandboxAvailable || (() => process.platform === 'win32' && fs.existsSync('C:\\Windows\\System32\\WindowsSandbox.exe'));
  const emit = (a, x) => { if (typeof d.audit === 'function') { try { d.audit(a, x || {}); } catch (_) { /* an audit failure never changes what happened */ } } };
  let run = null; let ctl = null; let finishedPromise = Promise.resolve();

  async function ask(title, message, detail) {
    if (typeof d.confirm !== 'function') return { granted: false, evidence: { outcome: 'no_confirmation_available' } };
    let r; try { r = await d.confirm({ title, message, detail }); } catch (_) { r = { granted: false, evidence: { outcome: 'error' } }; }
    return { granted: !!r && typeof r === 'object' && r.granted === true, evidence: (r && r.evidence) || {} };
  }

  // A15 (review A5): the last finished run is kept in APP DATA, keyed by the project folder, never inside the project: a project is untrusted and used to be able to ship a fake
  // "passed, Sandbox, network off" record that the card showed as a previous run. What is read back is re-validated field by field and rebuilt from a whitelist; it is labelled as a
  // saved record from this computer, and anything that does not fit is ignored.
  const LAST_STATUS = ['passed', 'failed', 'blocked', 'cancelled', 'partial'];
  const lastStoreDir = () => d.lastStoreDir || path.join(path.dirname(require('../android-doctor').sandboxLab()), 'android-last');
  const lastKey = (dir) => crypto.createHash('sha256').update(path.resolve(String(dir)).toLowerCase()).digest('hex').slice(0, 32);
  const lastFile = (dir) => path.join(lastStoreDir(), lastKey(dir) + '.json');
  // a record that claims a Sandbox run must be backed by the host-owned execution ledger (A5)
  const ledgerConfirm = d.ledgerConfirm || ((rec) => require('./sandbox').confirmSandboxRecord(d.ledgerFile || path.join(require('../android-doctor').sandboxLab(), 'execution-ledger.jsonl'), rec));
  function validLast(j, dir) {
    if (!j || typeof j !== 'object' || Array.isArray(j) || j.state !== 'finished' || typeof j.runId !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(j.runId)) return null;
    if (j.projectKey !== lastKey(dir)) return null;
    const r = j.result; if (!r || typeof r !== 'object' || typeof r.status !== 'string' || LAST_STATUS.indexOf(r.status) < 0) return null;
    const out = pick(j, ['state', 'runId', 'kind', 'project', 'startedAt', 'finishedAt', 'emulatorRequested', 'isolation', 'network', 'phase', 'stages', 'emulatorSteps', 'label', 'offlineCache', 'summary', 'result']);
    if (JSON.stringify(out).length > 64 * 1024) return null;
    if (typeof out.project === 'string' && out.project.length > 200) return null;
    out.previous = true; out.savedByThisComputer = true; return out;
  }
  function saveLast(dir, snap) {
    try { const f = lastFile(dir); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(Object.assign({}, snap, { projectKey: lastKey(dir) }), null, 1)); } catch (_) { /* optional */ }
  }
  function loadLast() {
    try { const dir = typeof d.getRoot === 'function' ? d.getRoot() : null; if (!dir) return null; const st = fs.lstatSync(lastFile(dir)); if (!st.isFile() || st.size > 256 * 1024) return null; const rec = validLast(JSON.parse(fs.readFileSync(lastFile(dir), 'utf8')), dir); if (!rec) return null; if (rec.isolation === 'windows-sandbox' && !ledgerConfirm(rec)) return null; return rec; } catch (_) { return null; }
  }
  // A14: what the page may know about the offline cache: facts only (no path; note the IPC guard rejects keys named file/files/path)
  function cacheView() {
    try { const b = sandboxBuilder(); const c = b && typeof b.cacheSummary === 'function' ? b.cacheSummary() : null; return c && c.present ? { present: true, fileCount: c.files, bytes: c.bytes, preparedAt: c.preparedAt, fingerprint: String(c.treeSha256 || '').slice(0, 16) } : { present: false }; } catch (_) { return { present: false }; }
  }
  function snapshot() {
    if (!run) return Object.assign(loadLast() || { state: 'idle' }, { offlineCache: cacheView() });
    const s = { state: run.finishedAt ? 'finished' : 'running', runId: run.id, kind: run.kind || 'build', project: run.project, startedAt: run.startedAt, emulatorRequested: run.emulatorRequested, isolation: run.sandbox ? 'windows-sandbox' : 'none', network: run.sandbox ? (run.offline ? 'off' : 'on') : null, phase: run.phase || null, stages: run.stages, emulatorSteps: run.steps, label: run.label, offlineCache: cacheView() };
    if (run.finishedAt) { s.finishedAt = run.finishedAt; s.result = run.result; }
    s.summary = run.summary;
    return JSON.parse(JSON.stringify(s));
  }
  const status = () => Object.assign({ status: 'ok' }, snapshot());

  const isAndroidProject = (dir) => ['settings.gradle.kts', 'settings.gradle'].some((f) => fs.existsSync(path.join(dir, f))) && fs.existsSync(path.join(dir, 'app'));

  async function start(req) {
    const o = req || {}; const wantEmulator = o.emulator === true; const wantOffline = o.offline === true; const wantSandbox = o.sandbox === true || wantOffline;
    if (run && !run.finishedAt) return res('blocked', { code: 'BUSY', note: 'a build is already running' });
    const dir = typeof d.getRoot === 'function' ? d.getRoot() : null;
    if (!dir) return res('blocked', { code: 'NO_PROJECT', note: 'open a project folder first' });
    if (!isAndroidProject(dir)) return res('blocked', { code: 'NOT_AN_ANDROID_PROJECT', note: 'the open folder has no settings.gradle(.kts) and app/ folder' });
    if (wantSandbox && !sandboxAvailable()) return res('blocked', { code: 'SANDBOX_UNAVAILABLE', note: 'Windows Sandbox is not available on this computer (turn on the Windows feature "Windows Sandbox" yourself, then restart); nothing was started' });
    const name = path.basename(dir);
    let cv = null; if (wantOffline) { cv = cacheView(); if (!cv.present) return res('blocked', { code: 'OFFLINE_CACHE_MISSING', note: 'there is no offline dependency cache yet: prepare it first (a separate approved step); nothing was started' }); }
    const detail = wantSandbox ? sandboxDetail(name, dir, wantEmulator, wantOffline, cv) : ['Project: ' + name, 'Folder: ' + dir, '',
      'What runs: Gradle 8.13 from the CodeSovereign toolchain folder, started directly, on THIS project: the project\'s own build scripts execute with your user rights. Build scripts are code. The app checks the project for unapproved dependency sources first and refuses if it finds any, but that check is not a sandbox.',
      'Stages: toolchain check, dependencies, build (assembleDebug), unit tests (testDebugUnitTest), APK check.',
      'Network: Gradle may download dependencies from Google, Maven Central and the Gradle plugin portal only.',
      wantEmulator ? 'Then, if the build passes: a CodeSovereign-created emulator starts, ONLY this APK is installed on it, the app is launched and watched for a crash, and the emulator is shut down. A phone or any other emulator is never touched.' : 'The emulator is NOT started.',
      'Writes: only inside this project (build output folders, .sovereign) and the CodeSovereign toolchain folder. Nothing is deleted. No PATH, registry or system setting is changed.',
      'This is NOT isolated and the result is not "verified": it shows the project builds and its unit tests pass' + (wantEmulator ? ', and that the app installs and starts.' : '.')].join('\n');
    const ok = await ask(wantOffline ? 'Build ' + name + ' inside Windows Sandbox with NO network?' : wantSandbox ? 'Build ' + name + ' inside Windows Sandbox?' : 'Build ' + name + ' on this computer?', 'Approve ONE ' + (wantOffline ? 'offline Sandbox ' : wantSandbox ? 'Sandbox ' : '') + 'build' + (wantEmulator ? ' (the emulator step will ask separately)' : '') + ' of this project with exactly these details?', detail);
    if (!ok.granted) { emit('androidbuild.declined', { outcome: ok.evidence.outcome || 'declined', emulator: wantEmulator, sandbox: wantSandbox, offline: wantOffline }); return res('declined', { outcome: ok.evidence.outcome || 'declined' }); }
    if (run && !run.finishedAt) return res('blocked', { code: 'BUSY', note: 'a build is already running' });   // two clicks racing the dialog
    const id = 'abr_' + crypto.randomBytes(6).toString('hex'); ctl = new AbortController();
    run = { id, kind: 'build', project: name, startedAt: now(), emulatorRequested: wantEmulator, sandbox: wantSandbox, offline: wantOffline, phase: null, stages: [], steps: [], label: null, finishedAt: null, result: null, summary: {} };
    emit('androidbuild.approved', { runId: id, emulator: wantEmulator, sandbox: wantSandbox, offline: wantOffline, outcome: ok.evidence.outcome || null });
    finishedPromise = execute(run, dir, wantEmulator, ctl.signal, wantSandbox);
    return res('started', { runId: id });
  }

  async function execute(r, dir, wantEmulator, signal, viaSandbox) {
    const rd = (x) => (x == null ? null : x);
    try {
      if (viaSandbox) r.phase = 'Windows Sandbox is starting; a VM window opens and the build runs inside it';
      const b = viaSandbox ? await sandboxBuilder().run({ projectDir: dir, signal, offline: r.offline === true, onPhase: (p) => { if (p === 'sandbox-started') r.phase = 'running inside Windows Sandbox' + (r.offline ? ' with no network' : '') + ' (a VM window is open; it closes itself when the build is done)'; } }) : await builder().run({ projectDir: dir, signal, onStage: (s) => { r.stages = (s.stages || []).map((x) => pick(x, ['id', 'status', 'ms', 'code', 'tests', 'failures', 'dependencies'])); } });
      r.stages = b.stages.map((x) => pick(x, ['id', 'status', 'ms', 'code', 'tests', 'failures', 'dependencies'])); r.label = b.label;
      const rep = b.report || {};
      r.summary = { dependencies: rep.resolution ? rep.resolution.count : null, repositories: rep.dependencySources ? rep.dependencySources.repositories : [], violations: rep.dependencySources ? rep.dependencySources.violations.map((v) => ({ where: v.file, code: v.code, detail: String(v.detail || '').replace(/[A-Za-z]:\\[^\s]*/g, '[path]') })).slice(0, 30) : [],
        unitTests: rep.unitTests ? pick(rep.unitTests, ['tests', 'failures', 'errors', 'skipped']) : null, apk: rep.apk && rep.apk.sha256 ? { bytes: rep.apk.bytes, sha256: rep.apk.sha256, output: rep.apk.rel } : null };
      r.result = { status: b.status, reason: rd(b.reason), failedStep: rd(b.failedStage), note: rd(b.note) };
      if (viaSandbox) {
        r.phase = null; const ho = rep.hostObserved || {}; const ct = rep.controls || {};
        r.summary.sandbox = { networkOn: r.offline !== true, networkOff: r.offline === true, controlsPass: ct.pass === true, networkReachableInside: ct.networkOn === true, hostObserved: pick(ho, ['toolchainUnchanged', 'hostCanaryUnchanged', 'readOnlyInputUnchanged', 'outputFolderIsPlain', 'offlineCacheUnchanged', 'ok']), linksRemoved: ho.linksRemovedFromOutput || 0, junkBytes: rep.junkBytes || 0, unexpectedOutputs: (rep.unexpectedOutputs || []).length, ledger: pick(b.ledger || {}, ['startedSeq', 'finishedSeq', 'verified']) };
      }
      // A14: the emulator step is its OWN approval when the APK came out of a Sandbox: it does not inherit the build approval. The page cannot give it either.
      let handoff = true;
      if (b.status === 'passed' && wantEmulator && viaSandbox && !signal.aborted) {
        const apk = (b.report && b.report.apk) || {};
        r.phase = 'built; waiting for your separate approval to install the app on the emulator';
        const ok2 = await ask('Install the Sandbox-built app on the emulator?', 'Approve installing ONE app (the APK built in the Sandbox) on a CodeSovereign-created emulator?', handoffDetail(r.project, apk, r.offline === true)); r.phase = null;
        if (!ok2.granted) { handoff = false; emit('androidbuild.emulator_declined', { runId: r.id, outcome: ok2.evidence.outcome || 'declined' }); r.steps = []; r.summary.emulator = { status: 'not_approved' }; r.label = b.label + ' The emulator step was NOT approved and did not run.'; r.result = Object.assign({}, r.result, { note: (r.result && r.result.note ? r.result.note + '; ' : '') + 'the emulator step was not approved and did not run' }); }
        else emit('androidbuild.emulator_approved', { runId: r.id, apkSha256: apk.sha256 || null });
      }
      if (b.status === 'passed' && wantEmulator && !signal.aborted && handoff) {
        const e = await emulator().run({ projectDir: dir, apkPath: b.apkPath, apkSha256: b.report.apk.sha256, signal, onStep: (s) => { r.steps = (s.steps || []).map((x) => pick(x, ['id', 'status', 'ms', 'code'])); } });
        r.steps = e.steps.map((x) => pick(x, ['id', 'status', 'ms', 'code'])); r.label = viaSandbox ? b.label + ' The emulator step then ran on this computer, outside the VM (only the hash-checked APK was installed): it shows the app installs and starts.' : e.label;
        r.summary.emulator = Object.assign(pick(e.evidence || {}, ['applicationId', 'processAlive', 'crashed', 'accel']), { status: e.status, reason: rd(e.reason), failedStep: rd(e.failedStep) });
        r.result = { status: e.status === 'passed' ? 'passed' : e.status, reason: rd(e.reason), failedStep: rd(e.failedStep), note: rd(e.note) };
      }
    } catch (e) { r.result = { status: 'failed', reason: 'ERROR', failedStep: null, note: String(e && e.message || e).slice(0, 160).replace(/[A-Za-z]:\\[^\s]*/g, '[path]') }; }
    r.finishedAt = now(); if (r.cancelled && r.result && r.result.status !== 'passed') r.result.note = r.result.note || 'cancelled'; saveLast(dir, snapshot());
    emit('androidbuild.finished', { runId: r.id, status: r.result.status, reason: r.result.reason, failedStep: r.result.failedStep });
  }

  /* A14: prepare the offline dependency cache: its OWN approval, its own run record. Not tied to the open project (the template is app-owned). */
  async function prepareCache() {
    if (run && !run.finishedAt) return res('blocked', { code: 'BUSY', note: 'a build is already running' });
    if (!sandboxAvailable()) return res('blocked', { code: 'SANDBOX_UNAVAILABLE', note: 'Windows Sandbox is not available on this computer (turn on the Windows feature "Windows Sandbox" yourself, then restart); nothing was started' });
    const ok = await ask('Prepare the offline dependency cache in Windows Sandbox?', 'Approve ONE cache preparation with exactly these details?', prepareDetail(cacheView()));
    if (!ok.granted) { emit('androidbuild.cache_declined', { outcome: ok.evidence.outcome || 'declined' }); return res('declined', { outcome: ok.evidence.outcome || 'declined' }); }
    if (run && !run.finishedAt) return res('blocked', { code: 'BUSY', note: 'a build is already running' });
    const id = 'abr_' + crypto.randomBytes(6).toString('hex'); ctl = new AbortController();
    run = { id, kind: 'cache-prepare', project: 'offline dependency cache', startedAt: now(), emulatorRequested: false, sandbox: true, offline: false, phase: null, stages: [], steps: [], label: null, finishedAt: null, result: null, summary: {} };
    emit('androidbuild.cache_approved', { runId: id, outcome: ok.evidence.outcome || null });
    finishedPromise = executePrepare(run, ctl.signal);
    return res('started', { runId: id });
  }
  async function executePrepare(r, signal) {
    try {
      r.phase = 'Windows Sandbox is starting; a VM window opens and the app-owned template is built inside it';
      const b = await sandboxBuilder().prepareCache({ signal, onPhase: (p) => { if (p === 'sandbox-started') r.phase = 'running inside Windows Sandbox (a VM window is open; it closes itself when the template is built)'; } });
      r.stages = b.stages.map((x) => pick(x, ['id', 'status', 'code'])); r.label = b.label;
      r.result = { status: b.status, reason: b.reason || null, failedStep: b.failedStage || null, note: b.note || null };
      const rep = b.report || {}; const ho = rep.hostObserved || {}; const ct = rep.controls || {};
      r.summary = { sandbox: { networkOn: true, networkOff: false, controlsPass: ct.pass === true, networkReachableInside: ct.networkOn === true, hostObserved: pick(ho, ['toolchainUnchanged', 'hostCanaryUnchanged', 'readOnlyInputUnchanged', 'outputFolderIsPlain', 'ok']), linksRemoved: ho.linksRemovedFromOutput || 0, junkBytes: rep.junkBytes || 0, unexpectedOutputs: (rep.unexpectedOutputs || []).length, ledger: pick(b.ledger || {}, ['startedSeq', 'finishedSeq', 'verified']) } };
      if (rep.cache) r.summary.cache = { fileCount: rep.cache.files, bytes: rep.cache.bytes, fingerprint: String(rep.cache.treeSha256 || '').slice(0, 16) };
    } catch (e) { r.result = { status: 'failed', reason: 'ERROR', failedStep: null, note: String(e && e.message || e).slice(0, 160).replace(/[A-Za-z]:\\[^\s]*/g, '[path]') }; }
    r.phase = null; r.finishedAt = now();
    emit('androidbuild.cache_finished', { runId: r.id, status: r.result.status, reason: r.result.reason });
  }

  function cancel() {
    if (!run || run.finishedAt) return res('nothing_running');
    run.cancelled = true; try { ctl.abort(); } catch (_) { /* already */ }
    emit('androidbuild.cancel_requested', { runId: run.id });
    return res('cancelling', { runId: run.id });
  }

  return { start, prepareCache, status, cancel, internal: { done: () => finishedPromise } };
}

/* the approval text of a Sandbox build: what is mapped, the measured network exposure, what the host checks, what is NOT claimed */
function sandboxDetail(name, dir, wantEmulator, offline, cv) {
  return ['Project: ' + name, 'Folder: ' + dir, '',
    'What runs: a Windows Sandbox, a disposable virtual machine made by Windows. A window opens on your screen; it closes itself when the build is done and forgets everything. The project is COPIED into it and built there with the CodeSovereign toolchain (Gradle 8.13, JDK 17, Android SDK).',
    offline ? 'Mapped into the VM: the CodeSovereign toolchain folder (READ-ONLY), a copy of this project (READ-ONLY), the offline dependency cache (READ-ONLY) and ONE results folder (read-write). Nothing else: your documents, your user profile and your other projects are not visible to it. Clipboard, printers, audio, video and the GPU are switched off.'
      : 'Mapped into the VM: the CodeSovereign toolchain folder (READ-ONLY), a copy of this project (READ-ONLY) and ONE results folder (read-write). Nothing else: your documents, your user profile and your other projects are not visible to it. Clipboard, printers, audio, video and the GPU are switched off.',
    offline ? 'Network: OFF inside the VM (Windows Sandbox networking is disabled in its configuration). Dependencies come ONLY from the offline cache prepared earlier from an app-owned template (' + (cv && cv.fileCount != null ? cv.fileCount + ' files, ' + Math.round((cv.bytes || 0) / 1048576) + ' MB, fingerprint ' + (cv.fingerprint || '') + '...' : 'present') + '). A project that needs anything else fails; nothing is downloaded. The VM checks for itself that it has no DNS and no TCP (a build\'s own code could in principle falsify that report; this app cannot observe the VM\'s network from outside).'
      : 'Network: ON inside the VM (dependencies must be downloaded). The VM can reach the internet and one Windows service of this PC (TCP port 135, measured). Your files are not reachable over it, but this is real exposure that was measured, not removed.',
    'Checks by this app, outside the VM: before it starts the project is scanned for unapproved dependency sources (it refuses if it finds any)' + (offline ? ' and the offline cache is validated in full' : '') + '; after it ends the app verifies that the toolchain, the read-only input' + (offline ? ', the offline cache' : '') + ' and a canary file outside the VM are unchanged (a change fails the run); the results are read back as untrusted data and the APK is hash-checked; a hash-chained execution record is written.',
    wantEmulator ? 'Then, if the build passes, you will be asked SEPARATELY whether to install the hash-checked APK on a CodeSovereign-created emulator on this computer (outside the VM). Approving this build does not approve that step.' : 'The emulator is NOT started.',
    'Time: a few minutes up to about ten. This needs the Windows feature "Windows Sandbox", which you turned on yourself; this app changes no Windows setting.',
    'The result is NOT "verified": it shows the project builds and its unit tests pass inside a VM' + (wantEmulator ? ', and that the app installs and starts.' : '.')].join('\n');
}

/* the SEPARATE approval of the emulator step after a Sandbox build: names the exact APK, says what the emulator step does and what it does not restrict */
function handoffDetail(project, apk, offline) {
  return ['Project: ' + project, '',
    'What will be installed: the APK built in the Sandbox, ' + (apk && apk.bytes ? Math.round(apk.bytes / 1024) + ' KB' : 'size unknown') + ', SHA-256 ' + (apk && apk.sha256 ? apk.sha256 : 'unknown') + '. The app re-checks that exact hash before installing, and installs nothing else.',
    'Where: a CodeSovereign-created Android emulator on THIS computer, outside the Sandbox, using the toolchain\'s adb on one fixed port. A phone or any other emulator is never touched. The emulator is started, the app is installed and launched, watched for a crash, and the emulator is shut down.',
    'What this means: the APK is code built from your project. Inside the emulator it runs as an ordinary Android app. This app does not restrict the emulator\'s own network access: the app inside it may reach the internet through this computer\'s connection.' + (offline ? ' (The build itself had no network; the emulator step is a different environment.)' : ''),
    'This is a SEPARATE approval: approving the Sandbox build did not approve this step, and declining it keeps the build result. It shows only that the app installs and starts; it is NOT "verified".'].join('\n');
}
/* the approval of the cache preparation */
function prepareDetail(cv) {
  return ['What runs: a Windows Sandbox (a disposable virtual machine; a window opens and closes itself) builds an APP-OWNED template project (not your project) once, so that Gradle\'s dependency cache can be saved on this computer for later offline builds.',
    'Network: ON inside the VM for this step (the template\'s dependencies must be downloaded from Google\'s Maven and Maven Central). The VM can reach the internet and one Windows service of this PC (TCP port 135, measured): real exposure that was measured, not removed. Only the app-owned template\'s build scripts run in it; your project is not involved.',
    'Mapped into the VM: the CodeSovereign toolchain folder (READ-ONLY), the template copy (READ-ONLY) and ONE results folder (read-write). Nothing else. Clipboard, printers, audio, video and the GPU are switched off.',
    'What is kept: the dependency cache the build produced, in the CodeSovereign data folder. Before keeping it this app checks, outside the VM: plain files only (no link), a fixed folder layout, every file inside a folder named after its own SHA-1, size limits; it records a SHA-256 of the whole cache. It is later mapped READ-ONLY into offline builds and checked again before and after each one.',
    'Limits: the downloaded files come from Google / Maven Central over TLS and have no pinned hashes here: you trust them as you would any Gradle download. ' + (cv && cv.present ? 'A cache is already present (' + cv.fileCount + ' files); this replaces it only if the new one passes the checks.' : 'There is no cache yet.'),
    'Time: about ten minutes. It uses disk space (likely hundreds of MB). This app changes no Windows setting. The result is NOT "verified".'].join('\n');
}

module.exports = { createBuildSession, get ipc() { return require('./session-ipc'); } };

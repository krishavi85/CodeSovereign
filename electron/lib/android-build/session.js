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

  // the last finished run is kept in the project (.sovereign/android-build-last.json, relative facts only) so a closed app does not lose the result
  const LAST = path.join('.sovereign', 'android-build-last.json');
  function saveLast(dir, snap) { try { fs.mkdirSync(path.join(dir, '.sovereign'), { recursive: true }); fs.writeFileSync(path.join(dir, LAST), JSON.stringify(snap, null, 1)); } catch (_) { /* optional */ } }
  function loadLast() {
    try { const dir = typeof d.getRoot === 'function' ? d.getRoot() : null; if (!dir) return null; const j = JSON.parse(fs.readFileSync(path.join(dir, LAST), 'utf8')); if (!j || j.state !== 'finished' || typeof j.runId !== 'string') return null; j.previous = true; return j; } catch (_) { return null; }
  }
  function snapshot() {
    if (!run) return loadLast() || { state: 'idle' };
    const s = { state: run.finishedAt ? 'finished' : 'running', runId: run.id, project: run.project, startedAt: run.startedAt, emulatorRequested: run.emulatorRequested, isolation: run.sandbox ? 'windows-sandbox' : 'none', phase: run.phase || null, stages: run.stages, emulatorSteps: run.steps, label: run.label };
    if (run.finishedAt) { s.finishedAt = run.finishedAt; s.result = run.result; }
    s.summary = run.summary;
    return JSON.parse(JSON.stringify(s));
  }
  const status = () => Object.assign({ status: 'ok' }, snapshot());

  const isAndroidProject = (dir) => ['settings.gradle.kts', 'settings.gradle'].some((f) => fs.existsSync(path.join(dir, f))) && fs.existsSync(path.join(dir, 'app'));

  async function start(req) {
    const o = req || {}; const wantEmulator = o.emulator === true; const wantSandbox = o.sandbox === true;
    if (run && !run.finishedAt) return res('blocked', { code: 'BUSY', note: 'a build is already running' });
    const dir = typeof d.getRoot === 'function' ? d.getRoot() : null;
    if (!dir) return res('blocked', { code: 'NO_PROJECT', note: 'open a project folder first' });
    if (!isAndroidProject(dir)) return res('blocked', { code: 'NOT_AN_ANDROID_PROJECT', note: 'the open folder has no settings.gradle(.kts) and app/ folder' });
    if (wantSandbox && !sandboxAvailable()) return res('blocked', { code: 'SANDBOX_UNAVAILABLE', note: 'Windows Sandbox is not available on this computer (turn on the Windows feature "Windows Sandbox" yourself, then restart); nothing was started' });
    const name = path.basename(dir);
    const detail = wantSandbox ? sandboxDetail(name, dir, wantEmulator) : ['Project: ' + name, 'Folder: ' + dir, '',
      'What runs: Gradle 8.13 from the CodeSovereign toolchain folder, started directly, on THIS project: the project\'s own build scripts execute with your user rights. Build scripts are code. The app checks the project for unapproved dependency sources first and refuses if it finds any, but that check is not a sandbox.',
      'Stages: toolchain check, dependencies, build (assembleDebug), unit tests (testDebugUnitTest), APK check.',
      'Network: Gradle may download dependencies from Google, Maven Central and the Gradle plugin portal only.',
      wantEmulator ? 'Then, if the build passes: a CodeSovereign-created emulator starts, ONLY this APK is installed on it, the app is launched and watched for a crash, and the emulator is shut down. A phone or any other emulator is never touched.' : 'The emulator is NOT started.',
      'Writes: only inside this project (build output folders, .sovereign) and the CodeSovereign toolchain folder. Nothing is deleted. No PATH, registry or system setting is changed.',
      'This is NOT isolated and the result is not "verified": it shows the project builds and its unit tests pass' + (wantEmulator ? ', and that the app installs and starts.' : '.')].join('\n');
    const ok = await ask(wantSandbox ? 'Build ' + name + ' inside Windows Sandbox?' : 'Build ' + name + ' on this computer?', 'Approve ONE ' + (wantSandbox ? 'Sandbox ' : '') + 'build' + (wantEmulator ? ' and emulator run' : '') + ' of this project with exactly these details?', detail);
    if (!ok.granted) { emit('androidbuild.declined', { outcome: ok.evidence.outcome || 'declined', emulator: wantEmulator, sandbox: wantSandbox }); return res('declined', { outcome: ok.evidence.outcome || 'declined' }); }
    if (run && !run.finishedAt) return res('blocked', { code: 'BUSY', note: 'a build is already running' });   // two clicks racing the dialog
    const id = 'abr_' + crypto.randomBytes(6).toString('hex'); ctl = new AbortController();
    run = { id, project: name, startedAt: now(), emulatorRequested: wantEmulator, sandbox: wantSandbox, phase: null, stages: [], steps: [], label: null, finishedAt: null, result: null, summary: {} };
    emit('androidbuild.approved', { runId: id, emulator: wantEmulator, sandbox: wantSandbox, outcome: ok.evidence.outcome || null });
    finishedPromise = execute(run, dir, wantEmulator, ctl.signal, wantSandbox);
    return res('started', { runId: id });
  }

  async function execute(r, dir, wantEmulator, signal, viaSandbox) {
    const rd = (x) => (x == null ? null : x);
    try {
      if (viaSandbox) r.phase = 'Windows Sandbox is starting; a VM window opens and the build runs inside it';
      const b = viaSandbox ? await sandboxBuilder().run({ projectDir: dir, signal, onPhase: (p) => { if (p === 'sandbox-started') r.phase = 'running inside Windows Sandbox (a VM window is open; it closes itself when the build is done)'; } }) : await builder().run({ projectDir: dir, signal, onStage: (s) => { r.stages = (s.stages || []).map((x) => pick(x, ['id', 'status', 'ms', 'code', 'tests', 'failures', 'dependencies'])); } });
      r.stages = b.stages.map((x) => pick(x, ['id', 'status', 'ms', 'code', 'tests', 'failures', 'dependencies'])); r.label = b.label;
      const rep = b.report || {};
      r.summary = { dependencies: rep.resolution ? rep.resolution.count : null, repositories: rep.dependencySources ? rep.dependencySources.repositories : [], violations: rep.dependencySources ? rep.dependencySources.violations.map((v) => ({ where: v.file, code: v.code, detail: String(v.detail || '').replace(/[A-Za-z]:\\[^\s]*/g, '[path]') })).slice(0, 30) : [],
        unitTests: rep.unitTests ? pick(rep.unitTests, ['tests', 'failures', 'errors', 'skipped']) : null, apk: rep.apk && rep.apk.sha256 ? { bytes: rep.apk.bytes, sha256: rep.apk.sha256, output: rep.apk.rel } : null };
      r.result = { status: b.status, reason: rd(b.reason), failedStep: rd(b.failedStage), note: rd(b.note) };
      if (viaSandbox) {
        r.phase = null; const ho = rep.hostObserved || {}; const ct = rep.controls || {};
        r.summary.sandbox = { networkOn: true, controlsPass: ct.pass === true, networkReachableInside: ct.networkOn === true, hostObserved: pick(ho, ['toolchainUnchanged', 'hostCanaryUnchanged', 'readOnlyInputUnchanged', 'outputFolderIsPlain', 'ok']), linksRemoved: ho.linksRemovedFromOutput || 0, junkBytes: rep.junkBytes || 0, unexpectedOutputs: (rep.unexpectedOutputs || []).length, ledger: pick(b.ledger || {}, ['file', 'startedSeq', 'finishedSeq', 'verified']) };
      }
      if (b.status === 'passed' && wantEmulator && !signal.aborted) {
        const e = await emulator().run({ projectDir: dir, apkPath: b.apkPath, apkSha256: b.report.apk.sha256, signal, onStep: (s) => { r.steps = (s.steps || []).map((x) => pick(x, ['id', 'status', 'ms', 'code'])); } });
        r.steps = e.steps.map((x) => pick(x, ['id', 'status', 'ms', 'code'])); r.label = viaSandbox ? b.label + ' The emulator step then ran on this computer, outside the VM (only the hash-checked APK was installed): it shows the app installs and starts.' : e.label;
        r.summary.emulator = Object.assign(pick(e.evidence || {}, ['applicationId', 'processAlive', 'crashed', 'accel']), { status: e.status, reason: rd(e.reason), failedStep: rd(e.failedStep) });
        r.result = { status: e.status === 'passed' ? 'passed' : e.status, reason: rd(e.reason), failedStep: rd(e.failedStep), note: rd(e.note) };
      }
    } catch (e) { r.result = { status: 'failed', reason: 'ERROR', failedStep: null, note: String(e && e.message || e).slice(0, 160).replace(/[A-Za-z]:\\[^\s]*/g, '[path]') }; }
    r.finishedAt = now(); if (r.cancelled && r.result && r.result.status !== 'passed') r.result.note = r.result.note || 'cancelled'; saveLast(dir, snapshot());
    emit('androidbuild.finished', { runId: r.id, status: r.result.status, reason: r.result.reason, failedStep: r.result.failedStep });
  }

  function cancel() {
    if (!run || run.finishedAt) return res('nothing_running');
    run.cancelled = true; try { ctl.abort(); } catch (_) { /* already */ }
    emit('androidbuild.cancel_requested', { runId: run.id });
    return res('cancelling', { runId: run.id });
  }

  return { start, status, cancel, internal: { done: () => finishedPromise } };
}

/* the approval text of a Sandbox build: what is mapped, the measured network exposure, what the host checks, what is NOT claimed */
function sandboxDetail(name, dir, wantEmulator) {
  return ['Project: ' + name, 'Folder: ' + dir, '',
    'What runs: a Windows Sandbox, a disposable virtual machine made by Windows. A window opens on your screen; it closes itself when the build is done and forgets everything. The project is COPIED into it and built there with the CodeSovereign toolchain (Gradle 8.13, JDK 17, Android SDK).',
    'Mapped into the VM: the CodeSovereign toolchain folder (READ-ONLY), a copy of this project (READ-ONLY) and ONE results folder (read-write). Nothing else: your documents, your user profile and your other projects are not visible to it. Clipboard, printers, audio, video and the GPU are switched off.',
    'Network: ON inside the VM (dependencies must be downloaded). The VM can reach the internet and one Windows service of this PC (TCP port 135, measured). Your files are not reachable over it, but this is real exposure that was measured, not removed.',
    'Checks by this app, outside the VM: before it starts the project is scanned for unapproved dependency sources (it refuses if it finds any); after it ends the app verifies that the toolchain, the read-only input and a canary file outside the VM are unchanged (a change fails the run); the results are read back as untrusted data and the APK is hash-checked; a hash-chained execution record is written.',
    wantEmulator ? 'Then, if the build passes, the emulator runs on this computer (outside the VM): ONLY the hash-checked APK is installed on a CodeSovereign-created emulator, launched, watched and shut down.' : 'The emulator is NOT started.',
    'Time: a few minutes up to about ten. This needs the Windows feature "Windows Sandbox", which you turned on yourself; this app changes no Windows setting.',
    'The result is NOT "verified": it shows the project builds and its unit tests pass inside a VM' + (wantEmulator ? ', and that the app installs and starts.' : '.')].join('\n');
}

module.exports = { createBuildSession, get ipc() { return require('./session-ipc'); } };

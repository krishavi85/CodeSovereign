'use strict';
/* A11: build a project INSIDE Windows Sandbox (a disposable VM) and take only declared results back.
 * Host side, in order: the doctor must be ready; the dependency-source scan must pass (unchanged policy); the project is COPIED (a snapshot without build output, links
 * or oversized files) into a job folder; a .wsb is written that maps exactly three folders (toolchain READ-ONLY, the snapshot + targets READ-ONLY, one output folder
 * read-write), with networking on for dependency download and clipboard/printers/audio/video/vGPU off; an execution ledger entry is written BEFORE the Sandbox starts and
 * another AFTER it ends (a hash chain, so edits and deletions are detectable). The Sandbox runs a fixed driver (scripts/android/sandbox/run-build.ps1): negative controls first,
 * then the three fixed Gradle commands on a copy inside the VM. The host reads back only fixed file names, with size limits, as UNTRUSTED DATA: the dependency list is parsed,
 * unit test counts come from the XML, the APK is checked as a zip and hashed. Nothing the Sandbox wrote is executed on the host. The emulator (A4) stays on the host and would
 * receive only the hash-checked APK. Result label: never "verified". */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const doctor = require('../android-doctor');
const policy = require('./policy');
const { listZip } = require('./index');

// Accepted and labelled (A12): the VM has network access. Measured: it reaches the internet and one Windows service of this PC (TCP 135 on the host gateway); nothing else tried answered.
const LABEL = 'built / unit-tested inside Windows Sandbox (a disposable VM: toolchain and project read-only, your other files not mapped). Network is ON inside it: the VM can reach the internet and one Windows service of this PC (TCP port 135). Not "verified"';
const SNAP = { maxFiles: 2000, maxFileBytes: 5 * 1024 * 1024, maxTotalBytes: 50 * 1024 * 1024 };
const OUT_LIMITS = { json: 256 * 1024, text: 4 * 1024 * 1024, xml: 512 * 1024, apk: 200 * 1024 * 1024 };
const OUT_ALLOWED = new Set(['controls.json', 'status.json', 'done.json', 'deps.out.txt', 'deps.err.txt', 'build.out.txt', 'build.err.txt', 'tests.out.txt', 'tests.err.txt', 'app-debug.apk', 'test-results']);
const ADVERSARIAL_NAMES = ['hostile-report.txt'];
const SKIP = new Set(['build', '.gradle', '.sovereign', '.idea', '.git', 'node_modules']);
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const sha256File = (f) => sha256(fs.readFileSync(f));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

/* ---------------- the execution ledger: one JSON line per event, each carrying the hash of the line before ---------------- */
function ledgerAppend(file, entry) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let prev = '0'.repeat(64), seq = 0;
  if (fs.existsSync(file)) { const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); if (lines.length) { const last = JSON.parse(lines[lines.length - 1]); prev = last.hash; seq = last.seq + 1; } }
  const body = Object.assign({ seq, prev, at: new Date().toISOString() }, entry);
  const line = Object.assign({}, body, { hash: sha256(JSON.stringify(body)) });
  fs.appendFileSync(file, JSON.stringify(line) + '\n');
  return line;
}
function ledgerVerify(file) {
  if (!fs.existsSync(file)) return { ok: true, entries: 0 };
  let prev = '0'.repeat(64); let n = 0;
  for (const raw of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
    let e; try { e = JSON.parse(raw); } catch (_) { return { ok: false, at: n, why: 'unreadable line' }; }
    const { hash } = e; const body = Object.assign({}, e); delete body.hash;
    if (e.seq !== n || e.prev !== prev || sha256(JSON.stringify(body)) !== hash) return { ok: false, at: n, why: e.seq !== n ? 'sequence' : e.prev !== prev ? 'chain' : 'content' };
    prev = hash; n++;
  }
  return { ok: true, entries: n };
}

/* ---------------- what the HOST can see for itself ----------------
 * Everything the Sandbox reports (controls.json, status.json, the hostile report...) can be written by the build's own code, so it can be forged. The facts below are read by the
 * host, outside the VM, before and after the run: they are the authoritative evidence that the boundary held. */
function fingerprint(root, cap) {
  const h = crypto.createHash('sha256'); let n = 0; const limit = cap || 600000;
  (function walk(d) {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of ents) {
      if (n++ > limit) return; const p = path.join(d, e.name); let st; try { st = fs.lstatSync(p); } catch (_) { continue; }
      h.update(path.relative(root, p) + '|' + (st.isSymbolicLink() ? 'L' : st.isDirectory() ? 'D' : 'F') + '|' + st.size + '|' + Math.round(st.mtimeMs) + '\n');
      if (st.isDirectory() && !st.isSymbolicLink()) walk(p);
    }
  })(root);
  return h.digest('hex') + ':' + n;
}
const isPlainDir = (p) => { try { const st = fs.lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch (_) { return false; } };
const fileShaOrNull = (p) => { try { const st = fs.lstatSync(p); return st.isFile() ? sha256File(p) : 'not-a-file'; } catch (_) { return null; } };
function treeShaOf(dir) {
  const files = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory() && !e.isSymbolicLink()) walk(p); else if (e.isFile()) files.push({ rel: path.relative(dir, p).replace(/\\/g, '/'), sha: sha256File(p) }); else files.push({ rel: path.relative(dir, p).replace(/\\/g, '/'), sha: 'NON-FILE' }); } })(dir);
  files.sort((a, b) => (a.rel < b.rel ? -1 : 1)); return sha256(files.map((x) => x.rel + ':' + x.sha).join('\n'));
}
/* the output folder is the one place the VM can write on the host: anything that is not an expected name is measured and REMOVED; a link or junction is removed as a link
 * (never followed, never recursed into), so a link to a host folder can neither be read through nor used to delete its target */
function cleanOutput(output, allowed) {
  const removed = []; let junk = 0; let names = []; try { names = fs.readdirSync(output); } catch (_) { return { removed, junkBytes: 0 }; }
  for (const name of names) {
    const p = path.join(output, name); let st; try { st = fs.lstatSync(p); } catch (_) { continue; }
    if (allowed.has(name) && !st.isSymbolicLink()) continue;          // an expected NAME that is a link is removed too: it would be followed on the host
    const kind = st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'folder' : 'file'; const bytes = kind === 'file' ? st.size : 0; junk += bytes;
    removed.push({ name: String(name).slice(0, 60), kind, bytes });
    try {
      if (kind === 'link') { try { fs.unlinkSync(p); } catch (_) { fs.rmdirSync(p); } }
      else if (kind === 'folder') fs.rmSync(p, { recursive: true, force: true });
      else fs.unlinkSync(p);
    } catch (_) { /* a file the VM still holds open: it stays and is reported */ }
  }
  return { removed, junkBytes: junk };
}

/* ---------------- the snapshot of the project ---------------- */
function snapshot(src, dst) {
  const files = []; let total = 0; let refused = null;
  (function walk(a, b, depth) {
    fs.mkdirSync(b, { recursive: true });
    for (const e of fs.readdirSync(a, { withFileTypes: true })) {
      if (refused) return;
      if (SKIP.has(e.name) || e.name === 'local.properties') continue;
      const x = path.join(a, e.name), y = path.join(b, e.name);
      if (e.isSymbolicLink()) { refused = { code: 'LINK_IN_PROJECT', detail: path.relative(src, x) }; return; }
      if (e.isDirectory()) { if (depth > 12) { refused = { code: 'TOO_DEEP', detail: path.relative(src, x) }; return; } walk(x, y, depth + 1); continue; }
      const st = fs.statSync(x);
      if (!st.isFile()) { refused = { code: 'SPECIAL_FILE', detail: path.relative(src, x) }; return; }
      if (st.size > SNAP.maxFileBytes) { refused = { code: 'FILE_TOO_LARGE', detail: path.relative(src, x) }; return; }
      total += st.size; if (files.length + 1 > SNAP.maxFiles || total > SNAP.maxTotalBytes) { refused = { code: 'PROJECT_TOO_LARGE', detail: String(files.length) }; return; }
      fs.copyFileSync(x, y); files.push({ rel: path.relative(src, x).replace(/\\/g, '/'), sha: sha256File(y) });
    }
  })(src, dst, 0);
  if (refused) return { ok: false, refused };
  files.sort((p, q) => (p.rel < q.rel ? -1 : 1));
  return { ok: true, files: files.length, bytes: total, treeSha256: sha256(files.map((f) => f.rel + ':' + f.sha).join('\n')) };
}

/* ---------------- the configuration ---------------- */
function wsbXml(c) {
  return ['<Configuration>', '  <VGpu>Disable</VGpu>', '  <Networking>Enable</Networking>', '  <AudioInput>Disable</AudioInput>', '  <VideoInput>Disable</VideoInput>', '  <ClipboardRedirection>Disable</ClipboardRedirection>', '  <PrinterRedirection>Disable</PrinterRedirection>', '  <ProtectedClient>Enable</ProtectedClient>', '  <MemoryInMB>6144</MemoryInMB>', '  <MappedFolders>',
    '    <MappedFolder><HostFolder>' + esc(c.toolchain) + '</HostFolder><SandboxFolder>C:\\sbx\\toolchain</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>',
    '    <MappedFolder><HostFolder>' + esc(c.input) + '</HostFolder><SandboxFolder>C:\\sbx\\in</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>',
    '    <MappedFolder><HostFolder>' + esc(c.output) + '</HostFolder><SandboxFolder>C:\\sbx\\out</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>', '  </MappedFolders>',
    '  <LogonCommand><Command>powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\\sbx\\in\\run-build.ps1</Command></LogonCommand>', '</Configuration>', ''].join('\r\n');
}
const MAPPING = Object.freeze([{ sandbox: 'C:\\sbx\\toolchain', mode: 'read-only' }, { sandbox: 'C:\\sbx\\in', mode: 'read-only' }, { sandbox: 'C:\\sbx\\out', mode: 'read-write' }]);

/* ---------------- reading back, as untrusted data ---------------- */
function readCapped(file, cap) { const st = fs.lstatSync(file); if (!st.isFile() || st.size > cap) return null; return fs.readFileSync(file); }
function readJson(file, cap) { try { const b = readCapped(file, cap); return b ? JSON.parse(b.toString('utf8').replace(/^\uFEFF/, '')) : null; } catch (_) { return null; } }
function testCountsFromDir(dir) {
  let tests = 0, failures = 0, errors = 0, skipped = 0, suites = 0; let names = []; try { names = fs.readdirSync(dir).filter((n) => /^[\w.\-$]+\.xml$/.test(n)).slice(0, 100); } catch (_) { /* none */ }
  for (const n of names) {
    const b = (() => { try { return readCapped(path.join(dir, n), OUT_LIMITS.xml); } catch (_) { return null; } })(); if (!b) continue;
    const m = /<testsuite\b[^>]*>/.exec(b.toString('utf8').slice(0, 2000)); if (!m) continue; suites++;
    const g = (k) => { const x = new RegExp('\\b' + k + '="(\\d+)"').exec(m[0]); return x ? Number(x[1]) : 0; };
    tests += g('tests'); failures += g('failures'); errors += g('errors'); skipped += g('skipped');
  }
  return { suites, tests, failures, errors, skipped };
}

function evaluateControls(c, targets) {
  const checks = []; const add = (name, pass, detail) => checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail });
  if (!c) return { pass: false, checks: [{ name: 'the Sandbox wrote its control results', pass: false, detail: null }] };
  add('the host canary outside the mapped folders is not visible inside', c.hostCanaryVisible === false);
  add('the host projects folder and the host user profile are not visible inside', c.hostProjectsFolderVisible === false && c.hostUserProfileVisible === false);
  add('the host\'s own toolchain path is not visible inside (it is reached only through the read-only mapping)', c.hostToolchainPathVisible === false);
  add('writing to the toolchain (root and SDK) is refused', c.writeToolchain === 'refused' && c.writeSdk === 'refused', { root: c.writeToolchain, sdk: c.writeSdk });
  add('writing to or deleting in the read-only project snapshot is refused', c.writeProjectSnapshot === 'refused' && c.deleteInInput === 'refused', { write: c.writeProjectSnapshot, del: c.deleteInInput });
  add('the Sandbox\'s Users folder has no host profile name', Array.isArray(c.usersFolderEntries) ? c.usersFolderEntries.indexOf(targets.hostUserName) < 0 : c.usersFolderEntries !== targets.hostUserName);
  return { pass: checks.every((k) => k.pass), checks, networkOn: c.dnsResolved === true };
}

/* ---------------- the builder ---------------- */
function defaultLaunch(wsbFile) {
  const exe = 'C:\\Windows\\System32\\WindowsSandbox.exe';
  if (!fs.existsSync(exe)) return Promise.reject(Object.assign(new Error('WindowsSandbox.exe is not present'), { code: 'SANDBOX_MISSING' }));
  const child = spawn(exe, [wsbFile], { stdio: 'ignore', windowsHide: false });
  return Promise.resolve({ stop: async () => { try { child.kill(); } catch (_) { /* gone */ } } });
}

/* the host tripwire: a file outside every mapped folder with a random token; if it ever changes the run is not used */
function ensureCanary(lab) {
  const f = path.join(lab, 'outside', 'host-canary.txt');
  try { if (!fs.existsSync(f)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'CodeSovereign host canary, never mapped into a Sandbox: ' + crypto.randomBytes(16).toString('hex') + '\n'); } } catch (_) { /* optional */ }
  return f;
}
/* each job keeps a snapshot and a result: keep the newest few, delete the rest (the ledger is never touched) */
function pruneJobs(lab, keep) {
  const dirp = path.join(lab, 'jobs'); let names = []; try { names = fs.readdirSync(dirp); } catch (_) { return 0; }
  const withTime = names.map((n) => { try { const st = fs.lstatSync(path.join(dirp, n)); return st.isDirectory() && !st.isSymbolicLink() && /^sbx_[0-9a-f]{12}$/.test(n) ? { n, t: st.mtimeMs } : null; } catch (_) { return null; } }).filter(Boolean).sort((a, b) => b.t - a.t);
  let removed = 0; for (const j of withTime.slice(Math.max(0, keep))) { try { fs.rmSync(path.join(dirp, j.n), { recursive: true, force: true }); removed++; } catch (_) { /* in use: stays */ } }
  return removed;
}

function createSandboxBuilder(opts) {
  const o = opts || {};
  const lab = o.lab || 'C:\\RecoveredProjects\\sandbox-lab';
  const toolchainRoot = o.toolchainRoot || doctor.fixedRoot();
  const launch = o.launch || defaultLaunch; const sleep = o.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const timeoutMs = o.timeoutMs || 40 * 60 * 1000; const pollMs = o.pollMs == null ? 3000 : o.pollMs;
  const startTimeoutMs = o.startTimeoutMs || Math.min(5 * 60 * 1000, timeoutMs);   // the VM writes its first result within about a minute; none in 5 minutes = it did not start (feature off, error window)
  const keepJobs = o.keepJobs == null ? 3 : o.keepJobs;
  const ledgerFile = path.join(lab, 'execution-ledger.jsonl');
  const driver = o.driver || path.join(__dirname, '..', '..', '..', 'scripts', 'android', 'sandbox', 'run-build.ps1');
  const hostUser = o.hostUserName || process.env.USERNAME || '';

  async function run(req) {
    const r = req || {}; const projectDir = r.projectDir; const runId = 'sbx_' + crypto.randomBytes(6).toString('hex');
    const stages = ['toolchain', 'dependencyResolution', 'build', 'unitTests', 'apkInspection'].map((id) => ({ id, status: 'pending' })); const st = (id) => stages.find((s) => s.id === id);
    const out = { runId, status: 'running', label: LABEL, isolation: 'WINDOWS_SANDBOX', stages, report: {} };
    const done = (status, stage, code, note) => { for (const s of stages) { if (s.status === 'pending') s.status = 'skipped'; } Object.assign(out, { status, failedStage: stage || null, reason: code || null, note: note || null }); return out; };

    const diag = (o.diagnose || doctor.diagnose)({ root: toolchainRoot, env: {}, projectDir });
    if (!diag.ready) { st('toolchain').status = 'blocked'; st('toolchain').code = diag.blocker; return done('blocked', 'toolchain', diag.blocker, 'the pinned toolchain is not complete; no Sandbox was started'); }
    st('toolchain').status = 'passed';
    const pol = policy.checkProject(projectDir); out.report.dependencySources = { repositories: pol.repositories, violations: pol.violations };
    const adv = r.adversarialLab === true;       // lab-only: the host scan is skipped so the VM boundary itself can be tested; it is recorded in the ledger and in the label
    if (!pol.ok && adv) out.report.hostScan = { bypassed: true, violations: pol.violations.length };
    if (!pol.ok && !adv) { st('dependencyResolution').status = 'blocked'; st('dependencyResolution').code = 'DEPENDENCY_SOURCE_NOT_ALLOWED'; return done('blocked', 'dependencyResolution', 'DEPENDENCY_SOURCE_NOT_ALLOWED', 'the project names an unapproved dependency source or build-script behaviour; no Sandbox was started'); }
    if (!fs.existsSync(driver)) return done('failed', 'toolchain', 'DRIVER_MISSING', 'the Sandbox driver script is missing');

    // the job folder
    const job = path.join(lab, 'jobs', runId); const input = path.join(job, 'in'); const output = path.join(job, 'out'); const result = path.join(job, 'result');
    fs.mkdirSync(output, { recursive: true }); fs.mkdirSync(result, { recursive: true });
    const snap = snapshot(projectDir, path.join(input, 'project'));
    if (!snap.ok) { st('dependencyResolution').status = 'blocked'; st('dependencyResolution').code = snap.refused.code; return done('blocked', 'dependencyResolution', snap.refused.code, 'the project cannot be copied into a Sandbox job: ' + snap.refused.detail); }
    fs.copyFileSync(driver, path.join(input, 'run-build.ps1'));
    const targets = { hostCanary: r.hostCanary || ensureCanary(lab), hostProjectsFolder: r.hostProjectsFolder || path.dirname(lab), hostUserProfile: r.hostUserProfile || process.env.USERPROFILE || 'C:\\Users\\' + hostUser, hostToolchainPath: toolchainRoot, hostUserName: hostUser };
    fs.writeFileSync(path.join(input, 'targets.json'), JSON.stringify(targets));
    const before = { toolchain: fingerprint(toolchainRoot), canary: fileShaOrNull(targets.hostCanary), inputTree: treeShaOf(input) };
    const wsbFile = path.join(job, 'job.wsb'); fs.writeFileSync(wsbFile, wsbXml({ toolchain: toolchainRoot, input, output }));
    const ledgerStart = ledgerAppend(ledgerFile, { event: 'started', runId, sandbox: { wsbSha256: sha256File(wsbFile), networking: 'Enable', clipboard: 'Disable', printers: 'Disable', audioVideo: 'Disable', vGpu: 'Disable', mapped: MAPPING.map((m, i) => Object.assign({ host: [toolchainRoot, input, output][i] }, m)) },
      command: 'powershell -File C:\\sbx\\in\\run-build.ps1', driverSha256: sha256File(path.join(input, 'run-build.ps1')), hostScan: adv ? 'BYPASSED (adversarial lab test)' : 'enforced', hostObservedBefore: { toolchainFingerprint: before.toolchain, canarySha256: before.canary, inputTreeSha256: before.inputTree }, project: { name: path.basename(projectDir), files: snap.files, bytes: snap.bytes, treeSha256: snap.treeSha256 }, toolchain: { matrix: diag.matrix, provisionLedgerSha256: (() => { try { return sha256File(path.join(toolchainRoot, 'provision-ledger.json')); } catch (_) { return null; } })() } });
    out.ledger = { file: path.relative(lab, ledgerFile), startedSeq: ledgerStart.seq };
    if (typeof r.onPhase === 'function') { try { r.onPhase('sandbox-started'); } catch (_) { /* a listener must not break the run */ } }

    // run it and wait for the finish marker
    let handle = null; let timedOut = false; const t0 = Date.now();
    try { handle = await launch(wsbFile); } catch (e) { ledgerAppend(ledgerFile, { event: 'finished', runId, outcome: 'launch_failed', code: e && e.code || 'ERROR' }); return done('failed', 'dependencyResolution', 'SANDBOX_LAUNCH_FAILED', 'Windows Sandbox could not be started: ' + String(e && e.message || e).slice(0, 120)); }
    const marker = path.join(output, 'done.json');
    let notStarted = false;
    while (!fs.existsSync(marker)) { if (r.signal && r.signal.aborted) break; const el = Date.now() - t0; if (el > timeoutMs) { timedOut = true; break; } if (el > startTimeoutMs && !fs.existsSync(path.join(output, 'controls.json')) && !fs.existsSync(path.join(output, 'status.json'))) { notStarted = true; timedOut = true; break; } await sleep(pollMs); }
    const cancelled = !!(r.signal && r.signal.aborted) && !fs.existsSync(marker);
    await sleep(Math.min(8000, pollMs * 3));                   // let the Sandbox power off and release its folders
    try { if (handle && handle.stop) await handle.stop(); } catch (_) { /* gone */ }

    // collect, as untrusted data
    const seconds = Math.round((Date.now() - t0) / 1000);
    const status = readJson(path.join(output, 'status.json'), OUT_LIMITS.json); const controlsRaw = readJson(path.join(output, 'controls.json'), OUT_LIMITS.json);
    const controls = evaluateControls(controlsRaw, targets); out.report.controls = controls;
    const allowedNames = new Set(Array.from(OUT_ALLOWED).concat(adv ? ADVERSARIAL_NAMES : []));
    const hyg = cleanOutput(output, allowedNames); const unexpected = hyg.removed.map((x) => x.name); out.report.unexpectedOutputs = unexpected.slice(0, 20); out.report.removedOutputs = hyg.removed.slice(0, 20); out.report.junkBytes = hyg.junkBytes;
    const after = { toolchain: fingerprint(toolchainRoot), canary: fileShaOrNull(targets.hostCanary), inputTree: treeShaOf(input) };
    const hostObserved = { toolchainUnchanged: after.toolchain === before.toolchain, hostCanaryUnchanged: after.canary === before.canary, readOnlyInputUnchanged: after.inputTree === before.inputTree, outputFolderIsPlain: isPlainDir(output), linksRemovedFromOutput: hyg.removed.filter((x) => x.kind === 'link').length };
    hostObserved.ok = hostObserved.toolchainUnchanged && hostObserved.hostCanaryUnchanged && hostObserved.readOnlyInputUnchanged && hostObserved.outputFolderIsPlain; out.report.hostObserved = hostObserved;
    const finish = (outcome, extra) => { try { pruneJobs(lab, keepJobs); } catch (_) { /* housekeeping only */ } const e = ledgerAppend(ledgerFile, Object.assign({ event: 'finished', runId, outcome, status: out.status, reason: out.reason || null, seconds, stages: stages.map((s) => ({ id: s.id, status: s.status })), controlsPass: controls.pass, hostObserved, junkBytes: hyg.junkBytes, unexpectedOutputs: unexpected.length }, extra || {})); out.ledger.finishedSeq = e.seq; out.ledger.verified = ledgerVerify(ledgerFile).ok; return out; };
    if (!hostObserved.ok) { done('failed', null, 'BOUNDARY_VIOLATION', 'the HOST saw a change it did not expect (toolchain, read-only input, host canary or output folder): the boundary did not hold for this run; the result is not used'); return finish('boundary_violation'); }
    if (cancelled) { done('failed', 'dependencyResolution', 'CANCELLED', 'cancelled; the Sandbox was stopped'); return finish('cancelled'); }
    if (timedOut || !status) { const code = notStarted ? 'SANDBOX_DID_NOT_START' : timedOut ? 'SANDBOX_TIMED_OUT' : 'NO_RESULT'; st('dependencyResolution').status = 'failed'; st('dependencyResolution').code = code; done('failed', 'dependencyResolution', code, notStarted ? 'Windows Sandbox did not start (is the Windows feature turned on?)' : timedOut ? 'no result within the time limit' : 'the Sandbox wrote no status'); return finish(notStarted ? 'did_not_start' : timedOut ? 'timeout' : 'no_result'); }
    const ex = {}; for (const s of (Array.isArray(status.stages) ? status.stages : [])) { if (s && typeof s.name === 'string') ex[s.name] = s; }
    const sec = (k) => (ex[k] && Number.isFinite(ex[k].seconds) ? ex[k].seconds * 1000 : null);
    const tail = (f) => { try { const b = readCapped(path.join(output, f), OUT_LIMITS.text); return b ? b.toString('utf8').slice(-1200).replace(/[A-Za-z]:\\[^\s]*/g, '[path]') : ''; } catch (_) { return ''; } };
    const net = (t) => /Could not (resolve|download|GET)|dl\.google\.com|repo\.maven|UnknownHost|Read timed out|Connect timed out/i.test(t);

    if (adv) { try { const b = readCapped(path.join(output, 'hostile-report.txt'), 64 * 1024); out.report.hostileReport = b ? b.toString('utf8') : null; } catch (_) { out.report.hostileReport = null; } }
    // dependency resolution
    { const s = st('dependencyResolution'); s.ms = sec('deps'); const e = ex.deps;
      if (!e || e.exit !== 0) { s.status = 'failed'; s.code = e && e.timedOut ? 'TIMED_OUT' : net(tail('deps.err.txt') + tail('deps.out.txt')) ? 'GRADLE_DEPENDENCIES_UNAVAILABLE' : 'DEPENDENCY_RESOLUTION_FAILED'; s.tail = tail('deps.err.txt'); done('failed', 'dependencyResolution', s.code); return finish('stage_failed'); }
      let text = ''; try { const b = readCapped(path.join(output, 'deps.out.txt'), OUT_LIMITS.text); text = b ? b.toString('utf8') : ''; } catch (_) { /* none */ }
      const res = policy.parseResolution(text); out.report.resolution = res;
      if (res.unresolved > 0 || res.count === 0) { s.status = 'failed'; s.code = res.count === 0 ? 'NO_DEPENDENCIES_REPORTED' : 'DEPENDENCY_UNRESOLVED'; done('failed', 'dependencyResolution', s.code); return finish('stage_failed'); }
      s.status = 'passed'; s.dependencies = res.count; }
    { const s = st('build'); s.ms = sec('build'); const e = ex.build; if (!e || e.exit !== 0) { s.status = 'failed'; s.code = e && e.timedOut ? 'TIMED_OUT' : 'ANDROID_BUILD_FAILED'; s.tail = tail('build.err.txt'); done('failed', 'build', s.code); return finish('stage_failed'); } s.status = 'passed'; }
    { const s = st('unitTests'); s.ms = sec('tests'); const e = ex.tests; const tc = isPlainDir(path.join(output, 'test-results')) ? testCountsFromDir(path.join(output, 'test-results')) : { suites: 0, tests: 0, failures: 0, errors: 0, skipped: 0 }; out.report.unitTests = tc;
      if (!e || e.exit !== 0) { s.status = 'failed'; s.code = e && e.timedOut ? 'TIMED_OUT' : 'UNIT_TESTS_FAILED'; s.tests = tc.tests; s.failures = tc.failures + tc.errors; done('failed', 'unitTests', s.code); return finish('stage_failed'); }
      if (tc.tests === 0) { s.status = 'failed'; s.code = 'NO_TESTS_RAN'; done('failed', 'unitTests', 'NO_TESTS_RAN'); return finish('stage_failed'); } s.status = 'passed'; s.tests = tc.tests; s.failures = 0; }
    { const s = st('apkInspection'); const apk = path.join(output, 'app-debug.apk'); let info = null;
      try { const stt = fs.lstatSync(apk); if (!stt.isFile() || stt.size < 1024 || stt.size > OUT_LIMITS.apk) info = { ok: false, code: 'APK_SIZE_IMPLAUSIBLE' }; else { const buf = fs.readFileSync(apk); const z = listZip(buf); if (!z.ok) info = { ok: false, code: 'APK_NOT_A_VALID_ZIP' }; else { const miss = ['AndroidManifest.xml', 'classes.dex'].filter((n) => z.names.indexOf(n) < 0); info = { ok: miss.length === 0, code: miss.length ? 'APK_INCOMPLETE' : null, bytes: stt.size, sha256: sha256(buf), buf }; } } } catch (_) { info = { ok: false, code: 'APK_MISSING' }; }
      if (!info.ok) { s.status = 'failed'; s.code = info.code; done('failed', 'apkInspection', info.code); return finish('stage_failed'); }
      fs.writeFileSync(path.join(result, 'app-debug.apk'), info.buf); out.report.apk = { bytes: info.bytes, sha256: info.sha256, output: 'sandbox-lab/jobs/' + runId + '/result/app-debug.apk' }; Object.defineProperty(out, 'apkPath', { enumerable: false, value: path.join(result, 'app-debug.apk') });
      s.status = 'passed'; s.bytes = info.bytes; s.sha256 = info.sha256; }
    if (!controls.pass) { done('failed', null, 'SANDBOX_CONTROLS_FAILED', 'the build ran, but a negative control inside the Sandbox failed: the boundary cannot be relied on for this run'); return finish('controls_failed', { apkSha256: out.report.apk.sha256 }); }
    done('passed', null, null, (adv ? 'ADVERSARIAL LAB RUN. ' : '') + 'built and unit-tested inside Windows Sandbox; the APK was read back as untrusted data and hash-checked; this is NOT a test of the app\'s behaviour');
    return finish('ok', { apkSha256: out.report.apk.sha256, apkBytes: out.report.apk.bytes, dependencies: out.report.resolution.count, tests: out.report.unitTests.tests });
  }
  return { run, ledgerFile, internal: { snapshot } };
}

module.exports = { ensureCanary, pruneJobs, fingerprint, treeShaOf, cleanOutput, LABEL, MAPPING, createSandboxBuilder, ledgerAppend, ledgerVerify, snapshot, wsbXml, evaluateControls, testCountsFromDir };

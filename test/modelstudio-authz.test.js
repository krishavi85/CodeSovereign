'use strict';
/* PR 3.1: authorization hardening and operational stability of the training control plane.
 *   1. the native approval dialog fails CLOSED (fake dialog, every way it can go wrong),
 *   2. every decision leaves evidence (who/what/when/how) and nothing but a real "Approve + checkbox + plausible delay" grants,
 *   3. what executes is bound to what was approved (spec, dataset, output location, budget) and recorded,
 *   4. output verification after the fact, 5. concurrency, repeated cancel and restart behaviour.
 * Real mock-worker processes; throwaway folders; no real training, no weights, no network. */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const crypto = require('crypto');
const { tmp, rm, genCode, makeRepo, makeStudio, DEV_HOST } = require('./modelstudio-common');
const { createNativeConfirm, DEFAULT_TIMEOUT_MS, CHECKBOX } = require('../electron/lib/modelstudio/native-confirm');
const ipc = require('../electron/lib/modelstudio/ipc');
const adapters = require('../electron/lib/modelstudio/worker-adapters');
const K = require('../electron/lib/modelstudio/constants');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
async function until(fn, ms, what) { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await sleep(25); } }
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };

function forkLauncher(stats) {
  return ({ script, env }) => {
    const c = cp.fork(script, [], { env: Object.assign({}, env), stdio: 'ignore' });
    if (stats) { stats.launched++; stats.alive++; stats.max = Math.max(stats.max, stats.alive); c.on('exit', () => { stats.alive--; }); }
    return { pid: c.pid, send: (m) => c.send(m), onMessage: (cb) => c.on('message', cb), onExit: (cb) => c.on('exit', (code, sig) => cb(code, sig)), kill: () => { try { c.kill(); } catch (_) { /* gone */ } } };
  };
}

module.exports = async function (t) {
  /* ============ 1. the native dialog fails closed ============ */
  {
    const win = (o) => Object.assign({ isDestroyed: () => false, isVisible: () => true, isMinimized: () => false }, o || {});
    const mk = (dialogImpl, over) => { const shown = []; const d = { showMessageBox: (w, opts) => { shown.push(opts); return dialogImpl(w, opts); } }; return { shown, confirm: createNativeConfirm(Object.assign({ dialog: d, getWindow: () => win(), timeoutMs: 1000, minDwellMs: 60 }, over || {})) }; };
    const after = (ms, v) => new Promise((res) => setTimeout(() => res(v), ms));
    const ask = (c) => c.confirm({ title: 'T', message: 'M', detail: 'D-secret-text' });

    const ok = mk(() => after(120, { response: 0, checkboxChecked: true }));
    const g = await ask(ok);
    t.ok('Approve + checkbox ticked + a plausible delay is the ONLY way to a grant', g.granted === true && g.evidence.outcome === 'approved' && g.evidence.response === 0 && g.evidence.checkbox === true && g.evidence.elapsedMs >= 60);
    t.ok('the dialog is built fail-safe: Deny is the default and cancel button, the checkbox starts unticked, an abort signal is attached', ok.shown[0].defaultId === 1 && ok.shown[0].cancelId === 1 && ok.shown[0].checkboxChecked === false && ok.shown[0].checkboxLabel === CHECKBOX && ok.shown[0].buttons.join() === 'Approve,Deny' && !!ok.shown[0].signal);
    t.ok('evidence names the dialog, times, button and checkbox but never the dialog text', /^dlg_[0-9a-f]{12}$/.test(g.evidence.dialogId) && !JSON.stringify(g).includes('D-secret-text') && g.evidence.source === 'native_dialog' && !!g.evidence.shownAt && !!g.evidence.answeredAt);

    const cases = [
      ['Deny', () => after(100, { response: 1, checkboxChecked: true }), 'denied_or_closed'],
      ['Esc / the window close button (both map to the cancel index)', () => after(100, { response: 1, checkboxChecked: false }), 'denied_or_closed'],
      ['Approve WITHOUT the read-it checkbox (e.g. a script pressing the button)', () => after(100, { response: 0, checkboxChecked: false }), 'no_checkbox'],
      ['an instant Approve (faster than anyone can read)', () => Promise.resolve({ response: 0, checkboxChecked: true }), 'too_fast'],
      ['the dialog throwing', () => Promise.reject(new Error('boom')), 'error'],
      ['a synchronous throw from the dialog API', () => { throw new Error('sync boom'); }, 'error'],
      ['a null result', () => after(100, null), 'bad_result'],
      ['a result without the checkbox field', () => after(100, { response: 0 }), 'bad_result'],
      ['a result whose response is not an integer ("0")', () => after(100, { response: '0', checkboxChecked: true }), 'bad_result'],
      ['an out-of-range response (2)', () => after(100, { response: 2, checkboxChecked: true }), 'denied_or_closed']
    ];
    for (const [label, impl, outcome] of cases) {
      const r = await ask(mk(impl));
      t.ok(label + ' => denied (' + outcome + ')', r.granted === false && r.evidence.outcome === outcome);
    }
    // timeout: a dialog that honours the abort signal, and one that IGNORES it (hangs forever): both end in a denial
    const honours = await ask(mk((w, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('aborted'))))));
    t.ok('an unanswered dialog is denied after the timeout (dialog honours the abort signal)', honours.granted === false && honours.evidence.outcome === 'timeout' && honours.evidence.elapsedMs >= 900);
    const ignores = await ask(mk(() => new Promise(() => {})));
    t.ok('an unanswered dialog is denied after the timeout EVEN IF the dialog ignores the abort signal and never returns', ignores.granted === false && ignores.evidence.outcome === 'timeout');
    // a late approval after the timeout must not count
    const late = await ask(mk(() => after(1300, { response: 0, checkboxChecked: true })));
    t.ok('an Approve that arrives after the timeout is a denial', late.granted === false && late.evidence.outcome === 'timeout');
    // window states: the dialog is not even shown
    for (const [label, w] of [['no window', null], ['a destroyed window', win({ isDestroyed: () => true })], ['a hidden window', win({ isVisible: () => false })], ['a minimised window', win({ isMinimized: () => true })], ['a window that throws', { isDestroyed() { throw new Error('x'); } }]]) {
      const m = mk(() => after(100, { response: 0, checkboxChecked: true }), { getWindow: () => w });
      const r = await ask(m);
      t.ok('an unobserved dialog (' + label + ') is denied and never shown', r.granted === false && r.evidence.outcome === 'window_unavailable' && m.shown.length === 0);
    }
    t.equal('the timeout can only be made SHORTER than the default: a request for 10 minutes is clamped', (await ask(mk(() => after(100, { response: 0, checkboxChecked: true }), { timeoutMs: 600000 }))).evidence.timeoutMs, DEFAULT_TIMEOUT_MS);
    t.equal('no environment variable, flag or global can approve: native-confirm.js reads none', /process\.env|global\./.test(fs.readFileSync(path.join(__dirname, '..', 'electron', 'lib', 'modelstudio', 'native-confirm.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')), false);
    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
    const envUses = (mainSrc.slice(mainSrc.indexOf('const modelStudio = require'), mainSrc.indexOf("ipc.register((channel, fn) => ipcMain.handle(channel, fn), modelStudio)")).match(/process\.env\.[A-Z_]+/g) || []);
    t.deepEqual('main.js reads exactly one environment variable around Model Studio, and it can only shorten the dialog timeout', envUses, ['process.env.CODESOVEREIGN_MS_DIALOG_TIMEOUT_MS']);
  }

  /* ---------- shared fixtures for the rest ---------- */
  const base = tmp('sms-authz-');
  let n = 0; const studios = [];
  async function fresh(over, stats) {
    const w = path.join(base, 's' + (++n)); fs.mkdirSync(w, { recursive: true });
    const hwRef = { v: DEV_HOST };
    const c = makeStudio(w, Object.assign({ hardwareProbe: async () => hwRef.v, launchWorker: forkLauncher(stats), confirm: async () => true, trainingOpts: { heartbeatMs: 2500, graceMs: 500, startMs: 8000, minuteMs: 60000, stepDelayMs: 15 } }, over || {}));
    const repo = makeRepo(w, 'proj', { license: 'MIT', files: { 'a.js': genCode('authzset', 20) } });
    const imp = await c.datasetImport({ name: 'authz-set', role: 'train', sources: [{ sourceId: c.internal.approveSourcePath(repo).sourceId, ownership: 'third_party', attested: false }] });
    const x = { c, w, ds: imp.datasetId, hwRef, dir: () => c.internal.ensure().store.root, db: () => c.internal.ensure().db };
    x.req = (o) => Object.assign({ experimentName: 'authz run', baseModelId: 'qwen3.5-9b', datasetId: x.ds, device: 'auto', adapter: 'mock', outputLabel: 'run-' + (++n), workload: { steps: 20 } }, o || {});
    x.approve = async (req) => { const p = await c.jobPrepare(req); return { p, d: await c.approvalDecide(p.paramsHash, 'granted') }; };
    x.state = (id) => c.jobGet(id).job.state;
    x.wait = (id, states, ms) => until(() => { const j = c.jobGet(id).job; return states.includes(j.state) ? j : null; }, ms || 20000, id + ' to reach ' + states.join('/'));
    studios.push(x); return x;
  }

  try {
    /* ============ 2. decisions leave evidence; every failure mode is a denial end to end ============ */
    {
      const dialogs = []; let behave = 'approve';
      const dialog = { showMessageBox: (w, o) => { dialogs.push(o); if (behave === 'approve') return sleep(120).then(() => ({ response: 0, checkboxChecked: true })); if (behave === 'close') return sleep(60).then(() => ({ response: 1, checkboxChecked: false })); if (behave === 'hang') return new Promise(() => {}); if (behave === 'throw') return Promise.reject(new Error('x')); return sleep(60).then(() => ({ response: 0, checkboxChecked: false })); } };
      const confirm = createNativeConfirm({ dialog, getWindow: () => ({ isDestroyed: () => false, isVisible: () => true, isMinimized: () => false }), timeoutMs: 1000, minDwellMs: 50 });
      const x = await fresh({ confirm });
      const req = x.req({ outputLabel: 'ev-1' });
      for (const mode of ['close', 'hang', 'throw', 'nobox']) {
        behave = mode;
        const p = await x.c.jobPrepare(req); const d = await x.c.approvalDecide(p.paramsHash, 'granted');
        const j = await x.c.jobCreate(req);
        t.ok('end to end, a dialog that is ' + mode + ' leaves the approvals pending and the job BLOCKED_PERMISSION', d.decided === 'declined' && j.state === 'BLOCKED' && j.code === K.BLOCK.PERMISSION);
      }
      const rows = x.c.approvalList().decisions;
      t.deepEqual('every failed attempt was recorded as a declined native-dialog decision with its outcome', rows.filter((r) => r.decision === 'declined').map((r) => r.outcome).sort(), ['denied_or_closed', 'error', 'no_checkbox', 'timeout']);
      behave = 'approve';
      const p = await x.c.jobPrepare(req); const d = await x.c.approvalDecide(p.paramsHash, 'granted');
      const job = await x.c.jobCreate(req);
      t.equal('only then is the job accepted', d.decided === 'granted' && d.source === 'native_dialog' && job.state === 'QUEUED', true);
      const dec = x.c.approvalList().decisions.find((r) => r.decision === 'granted');
      t.ok('the grant is on record: params hash, source, dialog id, button, checkbox, elapsed time, scopes', dec && dec.source === 'native_dialog' && /^dlg_/.test(dec.dialog_id) && dec.response === 0 && dec.checkbox === 1 && dec.elapsed_ms >= 50 && JSON.parse(dec.scopes).length === 4 && dec.params === p.paramsHash.slice(0, 16));
      t.ok('the audit chain also holds it (and verifies)', x.c.audit(300).events.some((e) => e.action === 'approval.granted' && e.detail.source === 'native_dialog' && /^dlg_/.test(e.detail.dialog)) && x.c.audit(300).chain.ok);
      t.equal('every approval of the grant is bound to the job it was consumed by', x.db().all('SELECT consumed_job_id FROM approvals WHERE state = ?', 'granted').every((r) => r.consumed_job_id === job.jobId), true);
      await x.wait(job.jobId, ['COMPLETED']);
      // a double click: two dialogs for the same settings are not opened
      const req2 = x.req({ outputLabel: 'ev-2' }); const p2 = await x.c.jobPrepare(req2); behave = 'approve';
      const both = await Promise.allSettled([x.c.approvalDecide(p2.paramsHash, 'granted'), x.c.approvalDecide(p2.paramsHash, 'granted')]);
      t.equal('a second dialog for the same settings while one is open is refused', both.filter((r) => r.status === 'rejected' && r.reason.code === 'DIALOG_ALREADY_OPEN').length, 1);
      // decisions made without the native dialog are labelled as such
      const y = await fresh({ confirm: async () => true }); const py = await y.c.jobPrepare(y.req({ outputLabel: 'inj-1' })); await y.c.approvalDecide(py.paramsHash, 'granted');
      t.equal('a decision made through an injected (test) confirmation is recorded as "injected_confirm", never as a native dialog', y.c.approvalList().decisions[0].source, 'injected_confirm');
      const z = await fresh({ confirm: undefined }); const pz = await z.c.jobPrepare(z.req({ outputLabel: 'none-1' }));
      let code = null; try { await z.c.approvalDecide(pz.paramsHash, 'granted'); } catch (e) { code = e.code; }
      t.ok('with no confirmation available nothing is granted, and that is on record too', code === 'NO_CONFIRMATION' && z.c.approvalList().decisions[0].source === 'no_confirmation' && z.c.approvalList().decisions[0].decision === 'declined');
      await z.c.approvalDecide(pz.paramsHash, 'denied');
      t.equal('a denial through the page is recorded as a user denial', z.c.approvalList().decisions[0].source, 'user_denial');
      const refuses = (sql) => { try { x.db().run(sql); return false; } catch (e) { return /append-only/.test(e.message); } };
      t.equal('decisions are append-only in the database', refuses("UPDATE approval_decisions SET decision = 'granted'") && refuses('DELETE FROM approval_decisions'), true);
    }

    /* ============ 3. what executes is bound to what was approved ============ */
    {
      const stats = { launched: 0, alive: 0, max: 0 };
      const x = await fresh({ trainingOpts: { heartbeatMs: 2500, graceMs: 500, startMs: 8000, minuteMs: 60000, stepDelayMs: 20 } }, stats); const { c } = x; const db = x.db();
      const req = x.req({ outputLabel: 'bind-1', workload: { steps: 20 } }); await x.approve(req);
      const j = await c.jobCreate(req); await x.wait(j.jobId, ['COMPLETED']);
      const att = db.get('SELECT * FROM job_attempts WHERE job_id = ?', j.jobId); const job = db.get('SELECT * FROM training_jobs WHERE job_id = ?', j.jobId); const cfg = JSON.parse(job.config_json);
      const spec = { jobId: j.jobId, outputRel: cfg.outputRel, steps: cfg.workload.steps, startStep: 0, attemptNo: 1, seed: parseInt(sha(j.jobId).slice(0, 6), 16), mode: 'normal', modeAt: 0, stepDelayMs: 20, maxBytes: cfg.budget.maxDiskMB * 1048576 };
      const expected = sha(JSON.stringify(Object.keys(spec).sort().map((k) => [k, spec[k]])));
      t.equal('the attempt records the hash of the exact specification that was sent to the worker (re-derived here from the approved job)', att.spec_hash, expected);
      t.equal('the attempt records the sha256 of the worker program file that was launched', att.program_sha256, sha(fs.readFileSync(adapters.ADAPTERS.mock.script)));
      const exec = c.jobLogs(j.jobId, 100).logs.find((l) => /^executing:/.test(l.message));
      t.ok('an "executing" log entry says what ran: spec hash, program hash, output folder, steps, zero environment variables', !!exec && /executing/.test(exec.message) && JSON.parse(db.get("SELECT detail_json FROM job_logs WHERE job_id = ? AND message LIKE 'executing:%'", j.jobId).detail_json).environmentVariables === 0);
      const refuses = (sql, ...p) => { try { db.run(sql, ...p); return false; } catch (e) { return /fixed/.test(e.message); } };
      t.equal('the approved specification cannot be edited: config, output location and adapter are fixed by trigger', refuses("UPDATE training_jobs SET config_json = '{}' WHERE job_id = ?", j.jobId) && refuses("UPDATE training_jobs SET output_rel = 'outputs/other' WHERE job_id = ?", j.jobId) && refuses("UPDATE training_jobs SET adapter = 'lora-bf16' WHERE job_id = ?", j.jobId), true);

      // what the worker is TOLD is exactly the approved settings (captured with a fake worker)
      const seen = [];
      const y = await fresh({ launchWorker: () => { const l = {}; return { pid: 0, send: (m) => { seen.push(m); }, onMessage: (cb) => { l.m = cb; setImmediate(() => cb({ type: 'ready' })); }, onExit: (cb) => { l.x = cb; }, kill: () => {} }; } });
      const yr = y.req({ outputLabel: 'told-1', workload: { steps: 12 }, budget: { maxDiskMB: 5, maxMinutes: 3 } }); await y.approve(yr);
      const yj = await y.c.jobCreate(yr); await until(() => seen.length, 5000, 'start message');
      const sp = seen[0].spec;
      t.ok('the start message carries only the approved steps, budget bytes and output folder (outputs/<approved label>)', seen[0].type === 'start' && sp.steps === 12 && sp.maxBytes === 5 * 1048576 && sp.outDir.endsWith(path.join('outputs', 'told-1')) && sp.outputRel === 'outputs/told-1' && sp.startStep === 0);
      // a worker that reports things outside the approved specification is stopped
      const cfgy = JSON.parse(y.db().get('SELECT config_json FROM training_jobs WHERE job_id = ?', yj.jobId).config_json);
      const forged = await fresh({ launchWorker: () => { const l = {}; return { pid: 0, send: (m) => { if (m.type === 'start') setImmediate(() => l.m({ type: 'checkpoint', step: 99, name: 'ckpt-99.safetensors', sha256: 'x', bytes: 1 })); }, onMessage: (cb) => { l.m = cb; setImmediate(() => cb({ type: 'ready' })); }, onExit: () => {}, kill: () => {} }; } });
      const fr = forged.req({ outputLabel: 'range-1', workload: { steps: 20 } }); await forged.approve(fr); const fj = await forged.c.jobCreate(fr);
      const ff = await forged.wait(fj.jobId, ['FAILED']);
      t.ok('a checkpoint outside the approved step range (99 of 20) fails the job: the worker cannot widen what was approved', ff.block_code === 'OUTPUT_INVALID' && /outside the approved range/.test(ff.block_reason));
      t.equal('...and nothing from it was registered', forged.c.jobGet(fj.jobId).job.checkpoints.length, 0);

      // substituting the dataset after approval, while the job waits in the queue
      const z = await fresh({ trainingOpts: { heartbeatMs: 2500, graceMs: 300, startMs: 8000, minuteMs: 60000, stepDelayMs: 25 } }, stats);
      const rA = z.req({ outputLabel: 'sub-a', workload: { steps: 300 }, budget: { maxSteps: 300 } }), rB = z.req({ outputLabel: 'sub-b' });
      await z.approve(rA); await z.approve(rB);
      const a = await z.c.jobCreate(rA), b = await z.c.jobCreate(rB); await z.wait(a.jobId, ['RUNNING']);
      const launchedBefore = stats.launched;
      const tf = path.join(z.dir(), 'datasets', z.ds, 'examples.train.jsonl'); fs.chmodSync(tf, 0o666); fs.appendFileSync(tf, '{"swapped":1}\n');     // the dataset is changed AFTER approval, before job B starts
      await z.c.jobCancel(a.jobId); await z.wait(a.jobId, ['CANCELLED']);
      const bf = await z.wait(b.jobId, ['FAILED']);
      t.ok('a job whose dataset was modified after approval is refused at start: FAILED / DATASET_CHANGED', bf.block_code === 'DATASET_CHANGED' && /integrity check|no longer/.test(bf.block_reason));
      t.equal('...and no worker process was started for it', stats.launched, launchedBefore);
      t.ok('...with an evidence log entry and an audit event', z.c.jobLogs(b.jobId, 50).logs.some((l) => l.level === 'evidence' && /refused to start/.test(l.message)) && z.c.audit(300).events.some((e) => e.action === 'job.start_refused'));

      // someone with database access tampers with the approval binding or the budget: the start-time check still refuses
      const w2 = await fresh({ trainingOpts: { heartbeatMs: 2500, graceMs: 300, startMs: 8000, minuteMs: 60000, stepDelayMs: 25 } }, stats);
      const sA = w2.req({ outputLabel: 'tam-a', workload: { steps: 300 }, budget: { maxSteps: 300 } }), sB = w2.req({ outputLabel: 'tam-b' }), sC = w2.req({ outputLabel: 'tam-c' });
      await w2.approve(sA); await w2.approve(sB); await w2.approve(sC);
      const ja = await w2.c.jobCreate(sA), jb = await w2.c.jobCreate(sB), jc = await w2.c.jobCreate(sC); await w2.wait(ja.jobId, ['RUNNING']);
      const d2 = w2.db(); const before2 = stats.launched;
      d2.raw.exec('DROP TRIGGER approvals_params_fixed; DROP TRIGGER jobs_spec_fixed;');       // the tamperer removes the guards first
      d2.run("UPDATE approvals SET params_hash = ? WHERE consumed_job_id = ? AND action = 'resource_budget'", 'f'.repeat(64), jb.jobId);
      const cfgC = JSON.parse(d2.get('SELECT config_json FROM training_jobs WHERE job_id = ?', jc.jobId).config_json); cfgC.budget.maxDiskMB = 500000;
      d2.run('UPDATE training_jobs SET config_json = ? WHERE job_id = ?', JSON.stringify(cfgC), jc.jobId);
      await w2.c.jobCancel(ja.jobId); await w2.wait(ja.jobId, ['CANCELLED']);
      const fb = await w2.wait(jb.jobId, ['FAILED']); const fc = await w2.wait(jc.jobId, ['FAILED']);
      t.ok('an approval whose binding was altered in the database is refused at start: AUTHORIZATION_MISMATCH', fb.block_code === 'AUTHORIZATION_MISMATCH' && /resource_budget/.test(fb.block_reason));
      t.ok('a job whose budget was edited after approval is refused at start: AUTHORIZATION_MISMATCH', fc.block_code === 'AUTHORIZATION_MISMATCH');
      t.equal('...and neither started a worker', stats.launched, before2);
      t.equal('the migration-4 guards exist in a normal registry (the test removed them only in its own copy)', fresh && !!x.db().get("SELECT 1 x FROM sqlite_master WHERE type='trigger' AND name='jobs_spec_fixed'"), true);
    }

    /* ============ 4. output verification after the fact ============ */
    {
      const x = await fresh(); const { c } = x;
      const req = x.req({ outputLabel: 'ver-1' }); await x.approve(req); const j = await c.jobCreate(req); await x.wait(j.jobId, ['COMPLETED']);
      const good = await c.jobVerify(j.jobId);
      t.ok('a finished job\'s outputs verify: 4 checkpoints, intact', good.intact === true && good.checked === 4 && good.problems.length === 0);
      const out = path.join(x.dir(), 'outputs', 'ver-1'); const f5 = path.join(out, 'ckpt-5.safetensors');
      const orig = fs.readFileSync(f5); const flipped = Buffer.from(orig); flipped[flipped.length - 1] ^= 0xff;
      fs.writeFileSync(f5, flipped);
      const bad = await c.jobVerify(j.jobId);
      t.ok('one flipped byte in a checkpoint is detected (sha256 no longer matches)', bad.intact === false && /step 5: the file no longer matches/.test(bad.problems.join()));
      fs.writeFileSync(f5, orig); fs.writeFileSync(path.join(out, 'planted.bin'), 'x');
      t.ok('a planted file in the output folder is reported', /unregistered file.*planted\.bin/.test((await c.jobVerify(j.jobId)).problems.join()));
      fs.rmSync(path.join(out, 'planted.bin')); fs.rmSync(path.join(out, 'ckpt-10.safetensors'));
      t.ok('a deleted checkpoint is reported', /step 10: the file is missing/.test((await c.jobVerify(j.jobId)).problems.join()));
      t.ok('a failed verification is logged as evidence', c.jobLogs(j.jobId, 50).logs.some((l) => l.level === 'evidence' && /verification FAILED/.test(l.message)));
      const h = (name, p) => ipc.makeHandler(name, c, false)({ senderFrame: { url: 'x', parent: null } }, p);
      t.equal('jobVerify over IPC', (await h('jobVerify', { jobId: j.jobId })).intact, false);
      t.equal('...and rejects a malformed id', (await h('jobVerify', { jobId: '../x' })).code, 'BAD_REQUEST');
    }

    /* ============ 5. concurrency, repeated cancel, shutdown and restart ============ */
    {
      const stats = { launched: 0, alive: 0, max: 0 };
      const x = await fresh({ trainingOpts: { heartbeatMs: 3000, graceMs: 500, startMs: 8000, minuteMs: 60000, stepDelayMs: 10 } }, stats); const { c } = x;
      const reqs = []; for (let i = 0; i < 6; i++) { const r = x.req({ outputLabel: 'conc-' + i, workload: { steps: 10 } }); await x.approve(r); reqs.push(r); }
      const res = await Promise.all(reqs.map((r) => c.jobCreate(r)));
      t.equal('six simultaneous submissions are all accepted', res.every((r) => r.state === 'QUEUED'), true);
      await Promise.all(res.map((r) => x.wait(r.jobId, ['COMPLETED'], 40000)));
      t.ok('...all six complete, and never more than ONE worker process was alive at any moment (max ' + stats.max + ')', stats.launched === 6 && stats.max === 1);
      t.equal('...each wrote only inside its own output folder', reqs.every((r) => fs.readdirSync(path.join(x.dir(), 'outputs', r.outputLabel)).length === 5), true);   // 10 steps: a checkpoint every 2 steps

      // the same approved request submitted twice at the same instant: exactly one wins, none is left half-created
      const r1 = x.req({ outputLabel: 'race-1' }); await x.approve(r1);
      const pair = await Promise.all([c.jobCreate(r1), c.jobCreate(r1)]);
      t.ok('a double submit of one approved request: exactly one QUEUED, the other BLOCKED', pair.filter((p) => p.state === 'QUEUED').length === 1 && pair.filter((p) => p.state === 'BLOCKED').length === 1);
      const stuck = x.db().all("SELECT job_id, state FROM training_jobs WHERE state IN ('CREATED','PREFLIGHT')");
      t.deepEqual('...and no job is left stuck in CREATED/PREFLIGHT (the losing submission ended BLOCKED, not abandoned)', stuck, []);
      await x.wait(pair.find((p) => p.state === 'QUEUED').jobId, ['COMPLETED']);

      // same label, different settings, approved separately, submitted at the same instant: one folder owner
      const q1 = x.req({ outputLabel: 'same-1', workload: { steps: 10 } }), q2 = x.req({ outputLabel: 'same-1', workload: { steps: 15 } });
      await x.approve(q1); await x.approve(q2);
      const two = await Promise.all([c.jobCreate(q1), c.jobCreate(q2)]);
      t.ok('two jobs asking for the same output folder at once: only one gets it, the other is BLOCKED_POLICY', two.filter((p) => p.state === 'QUEUED').length === 1 && two.some((p) => p.state === 'BLOCKED' && p.codes.includes(K.BLOCK.POLICY)));
      t.equal('...and nothing is stuck', x.db().all("SELECT 1 x FROM training_jobs WHERE state IN ('CREATED','PREFLIGHT')").length, 0);
      await x.wait(two.find((p) => p.state === 'QUEUED').jobId, ['COMPLETED']);

      // repeated cancellation
      const slow = x.req({ outputLabel: 'cancel-x', workload: { steps: 500 }, budget: { maxSteps: 500 } }); await x.approve(slow);
      const sj = await c.jobCreate(slow); await x.wait(sj.jobId, ['RUNNING']);
      const pid = x.db().get('SELECT pid FROM job_attempts WHERE job_id = ?', sj.jobId).pid;
      const cancels = await Promise.allSettled([c.jobCancel(sj.jobId), c.jobCancel(sj.jobId), c.jobCancel(sj.jobId)]);
      t.ok('three simultaneous cancels of a running job: none throws and the first moves it to CANCEL_REQUESTED', cancels.every((r) => r.status === 'fulfilled') && cancels.some((r) => r.value.state === 'CANCEL_REQUESTED'));
      await x.wait(sj.jobId, ['CANCELLED']); await until(() => !alive(pid), 5000, 'worker exit');
      t.ok('it ends CANCELLED once, the worker process is gone, and only verified checkpoints are registered', x.state(sj.jobId) === 'CANCELLED' && x.db().all('SELECT status FROM checkpoints WHERE job_id = ?', sj.jobId).every((r) => r.status === 'valid') && x.db().get("SELECT COUNT(*) n FROM job_attempts WHERE job_id = ?", sj.jobId).n === 1);
      let code = null; try { await c.jobCancel(sj.jobId); } catch (e) { code = e.code; }
      t.equal('cancelling after it is CANCELLED is a clear error, not a state change', code, 'ILLEGAL_TRANSITION');

      // shutdown and restart twice in a row during one job
      const long = x.req({ outputLabel: 'restart-x', workload: { steps: 60 }, budget: { maxSteps: 60 } }); await x.approve(long);
      const lj = await c.jobCreate(long); await x.wait(lj.jobId, ['RUNNING']); await until(() => c.jobGet(lj.jobId).job.checkpoints.length >= 1, 8000, 'checkpoint');
      c.internal.abandonWorkers(); await sleep(150); c.internal.close();
      const again = makeStudio(x.w, { hardwareProbe: async () => DEV_HOST, launchWorker: forkLauncher(stats), confirm: async () => true, trainingOpts: { heartbeatMs: 3000, graceMs: 500, startMs: 8000, minuteMs: 60000, stepDelayMs: 25 } });
      again.internal.ensure();
      t.equal('after restart 1 the job is RECOVERABLE (APP_RESTART)', again.jobGet(lj.jobId).job.state + '/' + again.jobGet(lj.jobId).job.block_code, 'RECOVERABLE/APP_RESTART');
      await again.jobResume(lj.jobId); await until(() => again.jobGet(lj.jobId).job.state === 'RUNNING', 10000, 'running again');
      again.internal.abandonWorkers(); await sleep(150); again.internal.close();
      const third = makeStudio(x.w, { hardwareProbe: async () => DEV_HOST, launchWorker: forkLauncher(stats), confirm: async () => true, trainingOpts: { heartbeatMs: 3000, graceMs: 500, startMs: 8000, minuteMs: 60000, stepDelayMs: 10 } });
      third.internal.ensure();
      const g3 = third.jobGet(lj.jobId).job;
      t.ok('after restart 2 it is RECOVERABLE again, with two crashed attempts on record and two recovery evidence rows', g3.state === 'RECOVERABLE' && g3.attempts.length === 2 && third.internal.ensure().db.get("SELECT COUNT(*) n FROM job_logs WHERE job_id = ? AND source = 'recovery'", lj.jobId).n === 2);
      await third.jobResume(lj.jobId);
      const done = await until(() => { const j = third.jobGet(lj.jobId).job; return j.state === 'COMPLETED' ? j : null; }, 40000, 'final completion');
      t.ok('the third attempt completes; every checkpoint is verified and appears once', done.attempts.length === 3 && done.checkpoints.map((k) => k.step).join() === '15,30,45,60' && (await third.jobVerify(lj.jobId)).intact === true);
      third.internal.close();
    }
  } finally {
    for (const x of studios) { try { x.c.internal.close(); } catch (_) { /* */ } }
    await sleep(300); rm(base);
  }
};

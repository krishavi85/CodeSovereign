'use strict';
/* Sovereign Model Studio, PR 3: the training job CONTROL PLANE, exercised with the deterministic mock worker (a real separate process).
 * No real training, no model weights, no network. Everything runs on throwaway folders. */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { tmp, rm, genCode, makeRepo, makeStudio, DEV_HOST } = require('./modelstudio-common');
const ipc = require('../electron/lib/modelstudio/ipc');
const adapters = require('../electron/lib/modelstudio/worker-adapters');
const K = require('../electron/lib/modelstudio/constants');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MOCK = adapters.ADAPTERS.mock.script;

function forkLauncher(spy) {
  return ({ script, env }) => {
    if (spy) spy.push({ script, env });
    const c = cp.fork(script, [], { env: Object.assign({}, env), stdio: 'ignore' });
    return { pid: c.pid, send: (m) => c.send(m), onMessage: (cb) => c.on('message', cb), onExit: (cb) => c.on('exit', (code, sig) => cb(code, sig)), kill: () => { try { c.kill(); } catch (_) { /* gone */ } } };
  };
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };

async function until(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await sleep(25); }
}

module.exports = async function (t) {
  const base = tmp('sms-jobs-');
  let n = 0;
  const studios = [];
  // a studio with a ready training dataset, a worker launcher, and a native-confirmation stub
  async function fresh(over) {
    const w = path.join(base, 's' + (++n)); fs.mkdirSync(w, { recursive: true });
    const spy = []; const confirms = [];
    const confirmAnswer = { v: true }; const hwRef = { v: DEV_HOST };
    const c = makeStudio(w, Object.assign({
      hardwareProbe: async () => hwRef.v, launchWorker: forkLauncher(spy), confirm: async (o) => { confirms.push(o); return confirmAnswer.v; },
      trainingOpts: { heartbeatMs: 2500, graceMs: 500, startMs: 8000, minuteMs: 60000, stepDelayMs: 15 }
    }, over || {}));
    const repo = makeRepo(w, 'proj', { license: 'MIT', files: { 'a.js': genCode('trainset', 20) } });
    const imp = await c.datasetImport({ name: 'jobs-set', role: 'train', sources: [{ sourceId: c.internal.approveSourcePath(repo).sourceId, ownership: 'third_party', attested: false }] });
    const x = { c, w, spy, confirms, confirmAnswer, hwRef, ds: imp.datasetId, dsHash: imp.manifestHash, dir: () => path.join(c.internal.ensure().store.root) };
    x.req = (o) => Object.assign({ experimentName: 'mock run', baseModelId: 'qwen3.5-9b', datasetId: x.ds, device: 'auto', adapter: 'mock', outputLabel: 'run-' + (++n), workload: { steps: 20 } }, o || {});
    x.approve = async (req) => { const p = await c.jobPrepare(req); const d = await c.approvalDecide(p.paramsHash, 'granted'); return { p, d }; };
    x.state = (id) => c.jobGet(id).job.state;
    x.wait = (id, states, ms) => until(() => { const j = c.jobGet(id).job; return states.includes(j.state) ? j : null; }, ms || 15000, id + ' to reach ' + states.join('/'));
    studios.push(x);
    return x;
  }

  try {
    /* ============ 1. prepare: exact parameters, resource verdict, pending approvals ============ */
    {
      const x = await fresh(); const { c } = x;
      const req = x.req();
      const p = await c.jobPrepare(req);
      t.ok('prepare returns the exact normalised parameters, the estimate and the resource verdict', p.params.adapter === 'mock' && p.params.workload.steps === 20 && p.params.datasetManifestHash === x.dsHash && /^outputs\/run-/.test(p.params.outputRel) && p.estimate.ramGB > 0 && p.resource.ok === true);
      t.deepEqual('...and one pending approval per scope the mock adapter needs (no model download: the mock has no weights)', p.approvals.map((a) => a.scope).sort(), ['output_location', 'resource_budget', 'subprocess_execution', 'training_data_access']);
      t.ok('...every approval state is pending and each carries a plain-language summary built by the main process', p.approvals.every((a) => a.state === 'pending' && a.summary.length > 20) && /fixed inside the application/.test(p.approvals.find((a) => a.scope === 'subprocess_execution').summary));
      const again = await c.jobPrepare(req);
      t.deepEqual('preparing the same request twice reuses the same approvals', again.approvals.map((a) => a.approvalId).sort(), p.approvals.map((a) => a.approvalId).sort());
      t.equal('preparing started nothing', x.spy.length, 0);
      const lora = await c.jobPrepare(x.req({ adapter: 'lora-bf16', outputLabel: 'lora-1' }));
      t.ok('the real LoRA adapter on this host: resource check fails, says why in plain words, and creates NO approvals to give', lora.resource.ok === false && /not practical here/.test(lora.resource.reasons.join(' ')) && /Ryzen 7 CPU with 32 GB RAM is not a substitute/.test(lora.resource.reasons.join(' ')) && lora.approvals.length === 0 && lora.adapter.available === false);
      t.deepEqual('...and requires the model-download approval as well', lora.required.includes('model_download'), true);
    }

    /* ============ 2. approvals gate every privileged operation ============ */
    {
      const x = await fresh(); const { c } = x;
      const req = x.req({ outputLabel: 'perm-1' });
      const b = await c.jobCreate(req);
      t.ok('no approval: BLOCKED_PERMISSION, job parked at BLOCKED, no process started', b.state === 'BLOCKED' && b.code === K.BLOCK.PERMISSION && x.spy.length === 0 && /missing approval for: .*subprocess_execution/.test(b.reason));
      t.ok('...the remediation says what to do', b.remediation.some((r) => /approve the permissions for these exact settings/.test(r)));
      const p = await c.jobPrepare(req);
      const den = await c.approvalDecide(p.paramsHash, 'denied');
      t.equal('a denial needs no dialog and is recorded', den.decided === 'denied' && x.confirms.length === 0, true);
      t.equal('a denied approval does not allow the job', (await c.jobCreate(req)).code, K.BLOCK.PERMISSION);

      x.confirmAnswer.v = false;
      const p2 = await c.jobPrepare(req);
      const dec = await c.approvalDecide(p2.paramsHash, 'granted');
      t.ok('the user declining the native dialog grants nothing', dec.decided === 'declined' && (await c.jobCreate(req)).code === K.BLOCK.PERMISSION && x.spy.length === 0);
      t.ok('the dialog text is built from the STORED parameters (dataset, output location, fixed program, budget)', x.confirms.length === 1 && /jobs-set/.test(x.confirms[0].detail) && /outputs\/perm-1/.test(x.confirms[0].detail) && /fixed inside the application/.test(x.confirms[0].detail) && /steps/.test(x.confirms[0].detail) && /exactly these settings/.test(x.confirms[0].message));
      t.equal('the page cannot name anything in the dialog: the request schema has no free-text field for it', Object.keys(ipc.REQ.approvalDecide.properties).sort().join(), 'decision,paramsHash');

      // no confirmation function at all (no native UI): nothing can be approved
      const y = await fresh({ confirm: undefined }); const py = await y.c.jobPrepare(y.req());
      let code = null; try { await y.c.approvalDecide(py.paramsHash, 'granted'); } catch (e) { code = e.code; }
      t.equal('without a native confirmation available, granting is impossible', code, 'NO_CONFIRMATION');
      // over IPC the page can only send {paramsHash, decision}
      const good = { senderFrame: { url: 'file:///x', parent: null } };
      const h = (name) => ipc.makeHandler(name, y.c, false);
      t.equal('a page cannot add a "confirmed:true" or other field to skip the dialog', (await h('approvalDecide')(good, { paramsHash: py.paramsHash, decision: 'granted', confirmed: true })).code, 'BAD_REQUEST');
      t.equal('a decision for parameters nobody asked about is refused', (await h('approvalDecide')(good, { paramsHash: 'a'.repeat(64), decision: 'denied' })).code, 'NO_PENDING_APPROVAL');
    }

    /* ============ 3. approvals are bound to the exact parameters, single use, time limited ============ */
    {
      const x = await fresh({ approvalTtlMs: 60000 }); const { c } = x;
      const req = x.req({ outputLabel: 'bound-1', workload: { steps: 10 } });
      await x.approve(req);
      t.equal('changing the number of steps invalidates the approval', (await c.jobCreate(Object.assign({}, req, { workload: { steps: 11 } }))).code, K.BLOCK.PERMISSION);
      t.equal('changing the budget invalidates it', (await c.jobCreate(Object.assign({}, req, { budget: { maxMinutes: 9 } }))).code, K.BLOCK.PERMISSION);
      t.equal('changing the output location invalidates it', (await c.jobCreate(Object.assign({}, req, { outputLabel: 'bound-2' }))).code, K.BLOCK.PERMISSION);
      const j = await c.jobCreate(req);
      t.equal('the exact parameters are accepted', j.state, 'QUEUED');
      await x.wait(j.jobId, ['COMPLETED']);
      const second = await c.jobCreate(req);
      t.ok('an approval works once: the same request again is blocked for permission (and the output location now exists)', second.state === 'BLOCKED' && second.codes.includes(K.BLOCK.PERMISSION) && second.codes.includes(K.BLOCK.POLICY));
      const db = c.internal.ensure().db;
      const used = db.all('SELECT consumed_job_id FROM approvals WHERE consumed_job_id IS NOT NULL');
      t.equal('the four approvals are recorded as consumed by that job', used.length === 4 && used.every((r) => r.consumed_job_id === j.jobId), true);
      const refuses = (sql, ...p) => { try { db.run(sql, ...p); return false; } catch (e) { return /bound|decided once|single-use|kept as evidence|append-only/.test(e.message) ? true : e.message; } };
      t.equal('the database refuses to edit an approval\'s parameters', refuses("UPDATE approvals SET params_json = '{}' WHERE 1=1"), true);
      t.equal('...to decide it twice', refuses("UPDATE approvals SET state = 'denied' WHERE state = 'granted'"), true);
      t.equal('...to re-use a consumed approval', refuses("UPDATE approvals SET consumed_job_id = 'job_x' WHERE consumed_job_id IS NOT NULL"), true);
      t.equal('...to delete an approval', refuses('DELETE FROM approvals'), true);
      t.equal('...and job logs are append-only', refuses("UPDATE job_logs SET message = 'x'") === true && refuses('DELETE FROM job_logs') === true, true);

      const y = await fresh({ approvalTtlMs: 40 });
      const rq = y.req({ outputLabel: 'exp-1' }); await y.approve(rq); await sleep(120);
      const ex = await y.c.jobCreate(rq);
      t.ok('an expired approval does not work', ex.code === K.BLOCK.PERMISSION && /expired/.test(ex.remediation.join(' ')) && y.spy.length === 0);
    }

    /* ============ 4. a full mock job: approval -> queue -> worker -> verified outputs -> COMPLETED ============ */
    {
      const x = await fresh(); const { c } = x;
      const req = x.req({ outputLabel: 'full-1' });
      await x.approve(req);
      const r = await c.jobCreate(req);
      t.equal('submission with matching approvals is queued', r.state, 'QUEUED');
      const done = await x.wait(r.jobId, ['COMPLETED']);
      const full = c.jobGet(r.jobId).job;
      t.ok('the job reaches COMPLETED with progress 1 and a single attempt', done.state === 'COMPLETED' && full.progress === 1 && full.attempts.length === 1);
      t.equal('the worker was started exactly once, with an EMPTY environment and the fixed adapter script', x.spy.length === 1 && x.spy[0].script === MOCK && Object.keys(x.spy[0].env).length === 0, true);
      const outDir = path.join(x.dir(), 'outputs', 'full-1');
      t.deepEqual('four checkpoints (every 5th step) were verified and registered', full.checkpoints.map((k) => k.step), [5, 10, 15, 20]);
      const crypto = require('crypto');
      t.equal('each registered hash equals the sha256 of the file on disk', full.checkpoints.every((k) => crypto.createHash('sha256').update(fs.readFileSync(path.join(outDir, k.name))).digest('hex') === k.sha256), true);
      t.deepEqual('nothing but those four files is in the output folder', fs.readdirSync(outDir).sort(), full.checkpoints.map((k) => k.name).sort());
      const buf = fs.readFileSync(path.join(outDir, 'ckpt-20.safetensors')); const len = Number(buf.readBigUInt64LE(0)); const hdr = JSON.parse(buf.subarray(8, 8 + len).toString());
      t.ok('the outputs are valid safetensors files that say so: __metadata__.mock = "true" (they are NOT model weights)', hdr.__metadata__.mock === 'true' && hdr.w.dtype === 'F32');
      const logs = c.jobLogs(r.jobId, 100).logs;
      t.ok('structured logs: supervisor and worker lines with levels and timestamps', logs.some((l) => l.source === 'worker' && /no training is performed/.test(l.message)) && logs.some((l) => l.source === 'supervisor' && /verified and registered/.test(l.message)) && logs.every((l) => l.ts && ['info', 'warn', 'error', 'evidence'].includes(l.level)));
      const db = c.internal.ensure().db;
      t.ok('metrics: a deterministic loss was recorded per step', db.get("SELECT COUNT(*) n FROM metrics WHERE job_id = ? AND name = 'loss'", r.jobId).n === 20);
      t.equal('the mock produced NO model version and NO deployment (it is not a model)', db.get('SELECT COUNT(*) n FROM model_versions').n + db.get('SELECT COUNT(*) n FROM deployments').n, 0);
      t.ok('the audit chain records create, approvals, consume and the transitions, and verifies', c.audit(200).chain.ok && c.audit(200).events.some((e) => e.action === 'approval.granted') && c.audit(200).events.filter((e) => e.action === 'job.transition').length >= 6);
      // the job is COMPLETED as soon as the supervisor says so; the worker it then kills takes a moment to be gone
      const donePid = db.get('SELECT pid FROM job_attempts WHERE job_id = ?', r.jobId).pid;
      await until(() => !alive(donePid), 5000, 'worker exit').catch(() => { /* reported by the check below */ });
      t.equal('the worker process is gone', alive(donePid), false);
      let again = null; try { await c.jobResume(r.jobId); } catch (e) { again = e.code; }
      t.equal('a COMPLETED job cannot be resumed (terminal states never return to RUNNING)', again, 'ILLEGAL_TRANSITION');
    }

    /* ============ 5. queueing and cancellation ============ */
    {
      const x = await fresh({ trainingOpts: { heartbeatMs: 2500, graceMs: 500, startMs: 8000, minuteMs: 60000, stepDelayMs: 20 } }); const { c } = x;
      const slow = x.req({ outputLabel: 'cancel-1', workload: { steps: 400 }, budget: { maxSteps: 400 } }); await x.approve(slow);
      const quick = x.req({ outputLabel: 'cancel-2', workload: { steps: 10 } }); await x.approve(quick);
      const a = await c.jobCreate(slow); const b = await c.jobCreate(quick);
      await x.wait(a.jobId, ['RUNNING']); await until(() => c.jobGet(a.jobId).job.progress > 0, 8000, 'progress');
      t.equal('only one worker runs at a time: the second job waits in QUEUED', x.state(b.jobId), 'QUEUED');
      t.equal('...and the second worker has not been started', x.spy.length, 1);
      const pid = c.internal.ensure().db.get('SELECT pid FROM job_attempts WHERE job_id = ?', a.jobId).pid;
      t.equal('progress is reported while running (0 < progress < 1)', c.jobGet(a.jobId).job.progress > 0 && c.jobGet(a.jobId).job.progress < 1, true);
      const cn = await c.jobCancel(a.jobId);
      t.equal('cancel moves a running job to CANCEL_REQUESTED', cn.state, 'CANCEL_REQUESTED');
      await x.wait(a.jobId, ['CANCELLED']);
      await until(() => !alive(pid), 5000, 'worker exit');
      t.equal('the running job ends CANCELLED and its worker process is gone', x.state(a.jobId), 'CANCELLED');
      const part = c.jobGet(a.jobId).job;
      t.ok('...only verified checkpoints are registered; the partial run is kept as evidence', part.checkpoints.every((k) => k.status === 'valid') && c.jobLogs(a.jobId, 50).logs.some((l) => /cancel/.test(l.message)));
      await x.wait(b.jobId, ['COMPLETED']);
      t.equal('the queued job then ran to COMPLETED', x.state(b.jobId), 'COMPLETED');
      // cancelling something that is still queued never starts a process
      const q1 = x.req({ outputLabel: 'cancel-3', workload: { steps: 300 }, budget: { maxSteps: 300 } }), q2 = x.req({ outputLabel: 'cancel-4' }); await x.approve(q1); await x.approve(q2);
      const j1 = await c.jobCreate(q1), j2 = await c.jobCreate(q2);
      await x.wait(j1.jobId, ['RUNNING']);
      const before = x.spy.length;      // taken once j1's worker is up: j1 may legitimately wait for the previous worker's process to exit first
      await c.jobCancel(j2.jobId);
      t.ok('cancelling a QUEUED job is immediate and no worker was ever started for it', x.state(j2.jobId) === 'CANCELLED' && x.spy.length === before);
      await c.jobCancel(j1.jobId); await x.wait(j1.jobId, ['CANCELLED']);
      let code = null; try { await c.jobCancel(j1.jobId); } catch (e) { code = e.code; }
      t.equal('a finished job cannot be cancelled again', code, 'ILLEGAL_TRANSITION');
    }

    /* ============ 6. worker crash: evidence, RECOVERABLE, linked resume from the last verified checkpoint ============ */
    {
      const x = await fresh(); const { c } = x;
      const req = x.req({ outputLabel: 'crash-1' }); await x.approve(req);
      const j = await c.internal.submitWithTestMode(req, { mode: 'crash-at-step', modeAt: 7 });
      const rec = await x.wait(j.jobId, ['RECOVERABLE']);
      t.ok('a worker crash (exit 3) ends in RECOVERABLE with the reason recorded', rec.block_code === 'WORKER_CRASH' && /resume from step 5/.test(rec.block_reason));
      const ev = c.jobLogs(j.jobId, 100).logs.find((l) => l.level === 'evidence');
      t.ok('crash evidence was preserved as a log entry', !!ev && /ended unexpectedly/.test(ev.message));
      const db = c.internal.ensure().db;
      const detail = JSON.parse(db.get("SELECT detail_json FROM job_logs WHERE job_id = ? AND level = 'evidence'", j.jobId).detail_json);
      t.ok('...with exit code, last step, last heartbeat and the number of verified checkpoints', detail.exitCode === 3 && detail.lastStep >= 5 && detail.lastStep <= 7 && detail.verifiedCheckpoints === 1 && !!detail.lastHeartbeat);
      t.equal('only the checkpoint written before the crash is registered (step 5)', c.jobGet(j.jobId).job.checkpoints.map((k) => k.step).join(), '5');
      x.hwRef.v = Object.assign({}, DEV_HOST, { ram: { totalGB: 32, freeGB: 0.05 } });
      const refused = await c.jobResume(j.jobId);
      t.ok('a resume re-checks resources: on a starved host the job stays RECOVERABLE with BLOCKED_RESOURCE and no worker is started', refused.state === 'RECOVERABLE' && refused.code === K.BLOCK.RESOURCE && x.state(j.jobId) === 'RECOVERABLE' && x.spy.length === 1);
      x.hwRef.v = DEV_HOST;
      const rs = await c.jobResume(j.jobId);
      t.equal('resume queues a new attempt', rs.state, 'QUEUED');
      await x.wait(j.jobId, ['COMPLETED']);
      const full = c.jobGet(j.jobId).job;
      t.ok('the resume is a NEW attempt linked to the crashed one and starts after the verified checkpoint', full.attempts.length === 2 && full.attempts[1].resumes_attempt_id === full.attempts[0].attempt_id && full.attempts[1].start_step === 5 && full.attempts[0].error_code === 'WORKER_CRASH');
      t.deepEqual('the finished job holds each checkpoint once (5, 10, 15, 20)', full.checkpoints.map((k) => k.step), [5, 10, 15, 20]);
      t.equal('the first attempt row was not reopened (it keeps its crash state)', full.attempts[0].state, 'RECOVERABLE');

      // a worker that crashes every time is given up on after MAX_ATTEMPTS
      const y = await fresh(); const rq = y.req({ outputLabel: 'crash-2' }); await y.approve(rq);
      const k = await y.c.internal.submitWithTestMode(rq, { mode: 'crash-always', modeAt: 3 });
      for (let i = 0; i < 2; i++) { await y.wait(k.jobId, ['RECOVERABLE']); await y.c.jobResume(k.jobId); await until(() => y.c.jobGet(k.jobId).job.attempts.length === i + 2, 5000, 'attempt'); }
      const fin = await y.wait(k.jobId, ['FAILED']);
      t.ok('after 3 failed attempts the job is FAILED (not endlessly recoverable) with the code recorded', fin.block_code === 'WORKER_CRASH' && y.c.jobGet(k.jobId).job.attempts.length === 3);
    }

    /* ============ 7. hang, timeout, invalid output, budget overrun, escape attempts ============ */
    {
      const h = await fresh({ trainingOpts: { heartbeatMs: 500, graceMs: 300, startMs: 8000, minuteMs: 60000, stepDelayMs: 15 } });
      const hr = h.req({ outputLabel: 'hang-1' }); await h.approve(hr);
      const hj = await h.c.internal.submitWithTestMode(hr, { mode: 'hang', modeAt: 4 });
      const hrec = await h.wait(hj.jobId, ['RECOVERABLE'], 20000);
      const hd = JSON.parse(h.c.internal.ensure().db.get("SELECT detail_json FROM job_logs WHERE job_id = ? AND level = 'evidence'", hj.jobId).detail_json);
      t.ok('a worker that stops reporting is killed after the heartbeat limit and the job becomes RECOVERABLE (HEARTBEAT_LOST)', hrec.block_code === 'HEARTBEAT_LOST' && hd.killReason === 'HEARTBEAT');

      const to = await fresh({ trainingOpts: { heartbeatMs: 5000, graceMs: 300, startMs: 8000, minuteMs: 150, stepDelayMs: 15 } });
      const tr = to.req({ outputLabel: 'time-1', workload: { steps: 500 }, budget: { maxSteps: 500, maxMinutes: 1 } }); await to.approve(tr);
      const tj = await to.c.jobCreate(tr);
      const tf = await to.wait(tj.jobId, ['FAILED'], 20000);
      t.ok('exceeding the time budget stops the worker: FAILED / TIMEOUT (not recoverable)', tf.block_code === 'TIMEOUT' && /time budget/.test(tf.block_reason));

      const modes = [['corrupt-output', 5, 'OUTPUT_INVALID', /hash the worker reported|not a valid safetensors/], ['extra-file', 5, 'OUTPUT_INVALID', /not verified checkpoints/], ['overflow-output', 5, 'BUDGET_DISK', /disk budget/]];
      for (const [mode, at, code, why] of modes) {
        const x = await fresh(); const rq = x.req({ outputLabel: mode, budget: mode === 'overflow-output' ? { maxDiskMB: 1 } : undefined }); await x.approve(rq);
        const j = await x.c.internal.submitWithTestMode(rq, { mode, modeAt: at });
        const f = await x.wait(j.jobId, ['FAILED']);
        t.ok(mode + ': the supervisor rejects the output itself: FAILED / ' + code, f.block_code === code && why.test(f.block_reason));
        if (mode === 'corrupt-output') t.equal('...the corrupt checkpoint was never registered', x.c.jobGet(j.jobId).job.checkpoints.some((k) => k.step === 5), false);
        t.equal(mode + ': nothing was registered as a model', x.c.internal.ensure().db.get('SELECT COUNT(*) n FROM model_versions').n, 0);
      }
      const e = await fresh(); const er = e.req({ outputLabel: 'escape-1' }); await e.approve(er);
      const ej = await e.c.internal.submitWithTestMode(er, { mode: 'escape-write', modeAt: 3 });
      await e.wait(ej.jobId, ['COMPLETED']);
      t.ok('a worker trying to write outside its output folder is stopped by its own confinement (logged) and nothing escaped', e.c.jobLogs(ej.jobId, 100).logs.some((l) => /confinement held/.test(l.message)) && !fs.existsSync(path.join(e.dir(), 'outputs', 'escape.txt')) && !fs.existsSync(path.join(e.dir(), 'escape.txt')));

      // forged messages from a (fake) worker are treated as data
      const fakeLog = [];
      const forged = await fresh({ launchWorker: () => { const listeners = {}; const h2 = { pid: 0, send: (m) => { if (m.type === 'start') setImmediate(() => { listeners.m({ type: 'log', level: 'info', message: 'token AKIA' + 'IOSFODNN7EXAMPLE leaked' }); listeners.m({ type: 'progress', step: 1e12, total: 5 }); listeners.m({ type: 'checkpoint', step: 1, name: '..\\..\\evil.safetensors', sha256: 'x', bytes: 1 }); }); }, onMessage: (cb) => { listeners.m = cb; setImmediate(() => cb({ type: 'ready' })); }, onExit: (cb) => { listeners.x = cb; }, kill: () => { fakeLog.push('killed'); } }; return h2; } });
      const fr = forged.req({ outputLabel: 'forged-1' }); await forged.approve(fr);
      const fj = await forged.c.jobCreate(fr);
      const ff = await forged.wait(fj.jobId, ['FAILED']);
      t.ok('a forged checkpoint name (traversal) is refused: FAILED / OUTPUT_INVALID and the worker is killed', ff.block_code === 'OUTPUT_INVALID' && fakeLog.includes('killed'));
      t.equal('an out-of-range progress value is ignored, and a secret in a worker log line is redacted before it is stored', forged.c.jobGet(fj.jobId).job.progress === 0 && !forged.c.jobLogs(fj.jobId, 50).logs.some((l) => /AKIA/.test(l.message)), true);
    }

    /* ============ 8. application restart: crash evidence and recovery ============ */
    {
      const x = await fresh({ trainingOpts: { heartbeatMs: 5000, graceMs: 300, startMs: 8000, minuteMs: 60000, stepDelayMs: 40 } });
      const r1 = x.req({ outputLabel: 'restart-1', workload: { steps: 40 } }), r2 = x.req({ outputLabel: 'restart-2', workload: { steps: 10 } });
      await x.approve(r1); await x.approve(r2);
      const j1 = await x.c.jobCreate(r1), j2 = await x.c.jobCreate(r2);
      await x.wait(j1.jobId, ['RUNNING']); await until(() => x.c.jobGet(j1.jobId).job.checkpoints.length >= 1, 8000, 'first checkpoint');
      t.equal('before the "crash": job 1 RUNNING with a verified checkpoint, job 2 waiting', x.state(j1.jobId) + '/' + x.state(j2.jobId), 'RUNNING/QUEUED');
      x.c.internal.abandonWorkers();                         // the application dies: the worker is killed and NOTHING is written
      await sleep(200);
      t.equal('the database still says RUNNING (the application never got to write anything)', x.state(j1.jobId), 'RUNNING');
      x.c.internal.close();
      const again = makeStudio(x.w, { launchWorker: forkLauncher(), confirm: async () => true, trainingOpts: { heartbeatMs: 5000, graceMs: 300, startMs: 8000, minuteMs: 60000, stepDelayMs: 15 } });
      again.status(); again.internal.ensure();
      const after = again.jobGet(j1.jobId).job;
      t.ok('after the restart the orphaned job is RECOVERABLE with reason APP_RESTART', after.state === 'RECOVERABLE' && after.block_code === 'APP_RESTART' && /resume from step/.test(after.block_reason));
      const ev = again.jobLogs(j1.jobId, 100).logs.find((l) => l.source === 'recovery');
      const evd = JSON.parse(again.internal.ensure().db.get("SELECT detail_json FROM job_logs WHERE job_id = ? AND source = 'recovery'", j1.jobId).detail_json);
      t.ok('recovery evidence records the state it was found in and refuses to trust the stored process id', !!ev && evd.state === 'RUNNING' && evd.progress > 0 && /not trusted/.test(evd.pidNotTouched));
      t.ok('the verified checkpoints survived', again.jobGet(j1.jobId).job.checkpoints.length >= 1);
      await until(() => again.jobGet(j2.jobId).job.state === 'COMPLETED', 20000, 'the queued job to run after the restart');
      t.equal('the job that was only QUEUED was started by the restarted application and completed', again.jobGet(j2.jobId).job.state, 'COMPLETED');
      await again.jobResume(j1.jobId);
      const fin = await until(() => { const j = again.jobGet(j1.jobId).job; return j.state === 'COMPLETED' ? j : null; }, 30000, 'the resumed job');
      t.ok('resuming after the restart continues from the last verified checkpoint as a linked second attempt', fin.attempts.length === 2 && fin.attempts[1].start_step > 0 && fin.checkpoints.map((k) => k.step).join() === '10,20,30,40');
      // a job that was being cancelled when the application died ends CANCELLED
      const rq = x.req({ outputLabel: 'restart-3', workload: { steps: 300 }, budget: { maxSteps: 300 } }); const ap = await again.jobPrepare(rq); await again.approvalDecide(ap.paramsHash, 'granted');
      const j3 = await again.jobCreate(rq); await until(() => again.jobGet(j3.jobId).job.state === 'RUNNING', 8000, 'running');
      again.internal.ensure().db.run("UPDATE training_jobs SET state = 'CANCEL_REQUESTED' WHERE job_id = ?", j3.jobId); again.internal.abandonWorkers(); await sleep(150); again.internal.close();
      const third = makeStudio(x.w, { launchWorker: forkLauncher(), confirm: async () => true }); third.internal.ensure();
      t.equal('a job that was CANCEL_REQUESTED when the application stopped ends CANCELLED after the restart', third.jobGet(j3.jobId).job.state, 'CANCELLED');
      third.internal.close();
    }

    /* ============ 9. resource limits ============ */
    {
      const x = await fresh(); const { c } = x;
      // a request that already fails the resource check has nothing to approve (prepare creates no approvals), so approving is best effort here
      const run = async (label, over) => { const req = x.req(Object.assign({ outputLabel: label }, over)); try { await x.approve(req); } catch (_) { /* nothing to approve */ } return c.jobCreate(req); };
      const big = await run('res-1', { budget: { maxRamGB: 900 } });
      t.ok('a RAM budget above the computer\'s memory is BLOCKED_RESOURCE (and no approval can even be requested for it)', big.state === 'BLOCKED' && big.code === K.BLOCK.RESOURCE && /RAM budget/.test(big.reason) && x.spy.length === 0);
      const steps = await run('res-2', { workload: { steps: 50 }, budget: { maxSteps: 10 } });
      t.ok('a workload above the step budget is BLOCKED_RESOURCE', steps.code === K.BLOCK.RESOURCE && /step budget/.test(steps.remediation.join(' ')));
      const realStat = fs.statfsSync; fs.statfsSync = () => ({ bavail: 1000, bsize: 4096 });
      let low; try { low = await run('res-3', {}); } finally { fs.statfsSync = realStat; }
      t.ok('too little free disk space is BLOCKED_RESOURCE and no worker starts', low.code === K.BLOCK.RESOURCE && /free disk|disk/.test(low.remediation.join(' ')) && x.spy.length === 0);
      const starved = await fresh({ hardwareProbe: async () => Object.assign({}, DEV_HOST, { ram: { totalGB: 32, freeGB: 0.05 } }) });
      const sr = starved.req({ outputLabel: "res-4" }); try { await starved.approve(sr); } catch (_) { /* nothing to approve */ }
      t.ok('too little free memory is BLOCKED_RESOURCE', (await starved.c.jobCreate(sr)).code === K.BLOCK.RESOURCE && starved.spy.length === 0);
      const real = await c.jobCreate(x.req({ adapter: 'lora-bf16', outputLabel: 'res-5' }));
      t.ok('the real LoRA adapter: BLOCKED_RESOURCE first (this Ryzen 7 / 32 GB / integrated GPU host is not capable), then permission, model and "no implementation" blockers; nothing starts', real.code === K.BLOCK.RESOURCE && ['BLOCKED_RESOURCE', 'BLOCKED_PERMISSION', 'BLOCKED_MODEL', 'BLOCKED_NOT_IMPLEMENTED'].every((k) => real.codes.includes(k)) && x.spy.length === 0 && /not practical here/.test(real.reason));
      const perm = await c.jobCreate(x.req({ outputLabel: 'res-6' }));
      const kinds = c.jobs().jobs.map((j) => j.state + '/' + j.block_code);
      t.ok('BLOCKED_RESOURCE and BLOCKED_PERMISSION are different codes on different jobs (both state BLOCKED), so the UI can tell them apart', perm.code === K.BLOCK.PERMISSION && kinds.includes('BLOCKED/BLOCKED_RESOURCE') && kinds.includes('BLOCKED/BLOCKED_PERMISSION'));
    }

    /* ============ 10. invalid datasets, unauthorised destinations, forbidden options ============ */
    {
      const x = await fresh(); const { c } = x; const db = c.internal.ensure().db;
      const jobsBefore = c.jobs().jobs.length;
      const codeOf = async (o) => { try { await c.jobCreate(x.req(o)); return 'created'; } catch (e) { return e.code; } };
      t.equal('an unknown dataset is refused (no job is created)', await codeOf({ datasetId: 'ds_0000000000000000' }), 'NO_SUCH_DATASET');
      t.equal('an unknown base model is refused', await codeOf({ baseModelId: 'nope-model' }), 'NO_SUCH_MODEL');
      t.equal('an unknown adapter is refused', await codeOf({ adapter: 'python' }), 'NO_SUCH_ADAPTER');
      const sealedRepo = makeRepo(x.w, 'sealedrepo', { license: 'MIT', files: { 'a.js': genCode('sealedjobs', 20) } });
      const sealed = await c.datasetImport({ name: 'sealed-j', role: 'sealed_eval', sources: [{ sourceId: c.internal.approveSourcePath(sealedRepo).sourceId, ownership: 'third_party', attested: false }] });
      t.equal('a sealed evaluation collection is refused for training', await codeOf({ datasetId: sealed.datasetId }), 'SEALED_NOT_FOR_TRAINING');
      const dsDir = path.join(x.dir(), 'datasets', x.ds); const tf = path.join(dsDir, 'examples.train.jsonl');
      fs.chmodSync(tf, 0o666); fs.appendFileSync(tf, '{"x":1}\n');
      t.equal('a dataset that fails its integrity check is refused', await codeOf({}), 'DATASET_INTEGRITY');
      t.equal('...and none of those refusals created a job', c.jobs().jobs.length, jobsBefore);
      t.equal('...and no process was started', x.spy.length, 0);

      const y = await fresh();
      for (const bad of ['../x', '..', 'a/b', 'a\\b', 'C:/x', 'UPPER', '-lead', 'a'.repeat(41), '']) {
        let code = null; try { await y.c.jobCreate(y.req({ outputLabel: bad })); } catch (e) { code = e.code; }
        const via = await ipc.makeHandler('jobCreate', y.c, false)({ senderFrame: { url: 'x', parent: null } }, y.req({ outputLabel: bad }));
        t.ok('output label ' + JSON.stringify(bad) + ' is refused by the controller (' + code + ') and by the IPC schema (' + via.code + ')', (code === 'BAD_OUTPUT_LABEL' || (bad === '' && code == null)) && via.ok === false);
      }
      const forbidden = await y.c.jobCreate(Object.assign(y.req({ outputLabel: 'forb-1' }), { trust_remote_code: true }));
      t.ok('a forbidden option (trust_remote_code) is BLOCKED_POLICY even if everything else is approved', forbidden.state === 'BLOCKED' && forbidden.codes.includes(K.BLOCK.POLICY) && y.spy.length === 0);
      const existing = path.join(y.dir(), 'outputs', 'taken-1'); fs.mkdirSync(existing, { recursive: true });
      const taken = await y.c.jobCreate(y.req({ outputLabel: 'taken-1' }));
      t.ok('an existing output folder is never written into: BLOCKED_POLICY', taken.codes.includes(K.BLOCK.POLICY) && /already exists/.test(taken.reason + taken.remediation.join()));
      const good = { senderFrame: { url: 'x', parent: null } }; const hj = ipc.makeHandler('jobCreate', y.c, false);
      for (const [name, extra] of [['outputPath', { outputPath: 'C:/x' }], ['executable', { executable: 'python.exe' }], ['script', { script: 'x.py' }], ['command', { command: 'calc' }], ['env', { env: { A: 1 } }], ['cwd', { cwd: 'C:/' }]]) {
        t.equal('the page cannot supply ' + name, (await hj(good, Object.assign(y.req({ outputLabel: 'ok-' + name.toLowerCase() }), extra))).code, 'BAD_REQUEST');
      }
      t.equal('the page cannot name a program through the adapter field either', (await hj(good, y.req({ adapter: 'C:/evil/python.exe' }))).code, 'BAD_REQUEST');
      t.deepEqual('only the fixed adapter ids exist', adapters.list().map((a) => a.id + ':' + a.available), ['mock:true', 'lora-bf16:false']);
    }

    /* ============ 11. over IPC, and the views the UI needs ============ */
    {
      const x = await fresh(); const { c } = x;
      const good = { senderFrame: { url: 'x', parent: null } };
      const call = (name, p) => ipc.makeHandler(name, c, false)(good, p || {});
      const req = x.req({ outputLabel: 'ipc-1' });
      const prep = await call('jobPrepare', req);
      t.ok('jobPrepare over IPC returns parameters, estimate, resource verdict and pending approvals', prep.ok && prep.approvals.length === 4 && prep.resource.ok && prep.estimate.vramGB === 0);
      const dec = await call('approvalDecide', { paramsHash: prep.paramsHash, decision: 'granted' });
      t.equal('approvalDecide over IPC grants after the (stubbed) native confirmation', dec.ok && dec.decided === 'granted', true);
      const job = await call('jobCreate', req);
      t.equal('jobCreate over IPC queues the job', job.ok && job.state === 'QUEUED', true);
      await x.wait(job.jobId, ['COMPLETED']);
      const got = await call('jobGet', { jobId: job.jobId });
      t.ok('jobGet carries configuration, estimate, progress, attempts, checkpoints and logs', got.job.config.adapter === 'mock' && got.job.estimate && got.job.progress === 1 && got.job.attempts.length === 1 && got.job.checkpoints.length === 4 && got.job.logs.length > 3);
      t.equal('jobLogs over IPC works', (await call('jobLogs', { jobId: job.jobId, limit: 5 })).logs.length, 5);
      const res = await call('resources');
      t.ok('resources reports the measured host, the limits and the adapters (mock available, real not)', res.ok && res.host.ramTotalGB > 0 && res.host.diskFreeGB > 0 && res.limits.maxSteps === 100000 && res.adapters.find((a) => a.id === 'mock').available === true && res.adapters.find((a) => a.id === 'lora-bf16').available === false);
      const al = await call('approvalList');
      t.ok('approvalList shows the four approvals consumed by the job', al.approvals.filter((a) => a.consumed_job_id === job.jobId).length === 4);
      const everything = JSON.stringify([prep, dec, job, got, res, al]);
      t.equal('no response contains a drive-letter path or the temp folder', /[A-Za-z]:\\\\/.test(everything) || everything.includes(x.w.replace(/\\/g, '\\\\')), false);
      t.equal('cancel/resume over IPC reject a malformed id', (await call('jobCancel', { jobId: 'nope' })).code, 'BAD_REQUEST');
      const blocked = await call('jobCreate', x.req({ outputLabel: 'ipc-2' }));
      t.ok('BLOCKED_PERMISSION over IPC is a normal (ok:true) answer with state BLOCKED and a code the page can show', blocked.ok && blocked.state === 'BLOCKED' && blocked.code === 'BLOCKED_PERMISSION');
    }

    /* ============ 12. the control plane adds no reach for agents and no network ============ */
    {
      const root = path.join(__dirname, '..');
      const files = ['training-manager.js', 'approvals.js', 'resources.js', 'worker-adapters.js', 'worker-mock.js'].map((f) => fs.readFileSync(path.join(root, 'electron', 'lib', 'modelstudio', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''));
      t.equal('the control plane contains no network code (http, https, net, fetch, WebSocket, download)', files.some((f) => /require\(['"](?:http|https|net|tls|dgram)['"]\)|\bfetch\(|WebSocket|\bdownload\w*\(/.test(f)), false);
      t.equal('...and imports nothing that starts processes (the launcher is injected)', files.some((f) => /child_process|utilityProcess|\bspawn\(|\bfork\(|execFile/.test(f)), false);
      const agentish = ['agents', 'dist/app.chat.agent.js', 'electron/lib/sovereign-manager.js', 'electron/lib/builder-bridge.js'].map((p) => path.join(root, p));
      const hits = []; (function walk(p) { if (!fs.existsSync(p)) return; if (fs.statSync(p).isDirectory()) { for (const e of fs.readdirSync(p)) if (e !== 'node_modules' && e !== 'eval-data') walk(path.join(p, e)); } else if (/\.(js|json)$/.test(p) && /training-manager|jobCreate|modelStudio|modelstudio/.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(root, p)); })(agentish[0]);
      for (const p of agentish.slice(1)) walk2(p);
      function walk2(p) { if (fs.existsSync(p) && /training-manager|jobCreate|modelStudio|modelstudio/.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(root, p)); }
      t.deepEqual('SovereignMind, SovereignClaw and the coding agent have no reference to the job control plane or its approvals', hits, []);
      const mainSrc = fs.readFileSync(path.join(root, 'electron', 'main.js'), 'utf8');
      t.ok('main.js supplies the launcher as a utility process with an empty environment and the confirmation as a native dialog', /serviceName: 'sms-worker'/.test(mainSrc) && /env: env \|\| \{\}/.test(mainSrc) && /createNativeConfirm\(\{ dialog, getWindow/.test(mainSrc) && /buttons: \['Approve', 'Deny'\]/.test(fs.readFileSync(path.join(root, 'electron', 'lib', 'modelstudio', 'native-confirm.js'), 'utf8')));
    }
  } finally {
    for (const x of studios) { try { x.c.internal.close(); } catch (_) { /* */ } }
    await sleep(300);
    rm(base);
  }
};

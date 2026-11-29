'use strict';
/* Training job control plane (PR 3). Framework-neutral: it creates and validates jobs, checks resources and approvals, schedules one
 * worker at a time, supervises it, records structured logs and crash evidence, verifies every output itself, registers verified
 * checkpoints, and survives an application restart. It never trains anything: the only available adapter is the deterministic MOCK
 * worker. It has no network code and does not import child_process: processes are started through the injected `launch` function
 * (main.js supplies Electron's utilityProcess; the tests supply child_process.fork).
 *
 * launch({ script, env }) -> { pid, send(msg), onMessage(cb), onExit(cb(code, signal)), kill() }
 *
 * States follow state-machine.js. A worker crash, a lost heartbeat and an application restart all end in RECOVERABLE (a new linked
 * attempt can resume from the last VERIFIED checkpoint) until MAX_ATTEMPTS is reached; invalid output, a timeout and a budget
 * overrun end in FAILED. BLOCKED_* are decided at submission and never start a process.
 *
 * Isolation statement: the worker is a separate OS process started with a minimal environment and a main-chosen output folder, and
 * the supervisor verifies its output independently. That is application-level supervision, NOT an operating-system sandbox: a worker
 * could in principle touch anything the signed-in Windows user can. Do not read "isolated" as more than that. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { BLOCK } = require('./constants');
const policy = require('./policy');
const resources = require('./resources');
const adapters = require('./worker-adapters');
const { redact } = require('../builder-bridge');

const MAX_ATTEMPTS = 3;
const MAX_LOGS_PER_JOB = 2000;
const NAME_RE = /^ckpt-(\d{1,9})\.safetensors$/;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const rid = (p) => p + '_' + crypto.randomBytes(8).toString('hex');
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'run';

const DEFAULT_BUDGET = { maxSteps: 1000, maxMinutes: 10, maxDiskMB: 64, maxRamGB: 1 };

function createTrainingManager({ db, audit, store, datasets, approvals, experiments, hardwareProbe, launch, opts, leases }) {
  const o = Object.assign({ heartbeatMs: 15000, graceMs: 2000, startMs: 10000, minuteMs: 60000, stepDelayMs: 100, maxConcurrent: 1 }, opts || {});
  const active = new Map();             // jobId -> live attempt state
  let stopped = false;

  /* ---------- logging ---------- */
  function log(jobId, attemptId, level, source, message, detail) {
    const n = db.get('SELECT COUNT(*) n FROM job_logs WHERE job_id = ?', jobId).n;
    if (n >= MAX_LOGS_PER_JOB && level !== 'evidence') return;
    db.run('INSERT INTO job_logs(job_id, attempt_id, ts, level, source, message, detail_json) VALUES (?,?,?,?,?,?,?)', jobId, attemptId || null, db.now(), level, source, redact(String(message)).replace(/[\u0000-\u001f]+/g, ' ').slice(0, 300), JSON.stringify(detail || {}).slice(0, 1000));
  }

  /* ---------- request -> normalised, hashed parameters ---------- */
  function resolve(req) {
    const adapter = adapters.get(req.adapter || 'lora-bf16');
    if (!adapter) throw policy.err('NO_SUCH_ADAPTER', 'unknown adapter');
    const baseModel = db.get('SELECT * FROM base_models WHERE base_model_id = ?', String(req.baseModelId));
    if (!baseModel) throw policy.err('NO_SUCH_MODEL', 'unknown base model');
    const ds = datasets.resolveTrainingManifest(String(req.datasetId));           // NO_SUCH_DATASET / SEALED_NOT_FOR_TRAINING / DATASET_INTEGRITY
    const dsInfo = datasets.get(ds.datasetId);
    const steps = req.workload && req.workload.steps ? req.workload.steps : 20;
    const budget = Object.assign({}, DEFAULT_BUDGET, req.budget || {});
    const label = req.outputLabel ? String(req.outputLabel) : slug(req.experimentName) + '-' + sha(String(req.experimentName) + ds.manifestHash).slice(0, 6);
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(label)) throw policy.err('BAD_OUTPUT_LABEL', 'the output label must be lowercase letters, digits and dashes');
    const params = { adapter: adapter.id, baseModelId: baseModel.base_model_id, datasetId: ds.datasetId, datasetName: dsInfo ? dsInfo.name : '', datasetExamples: dsInfo ? dsInfo.example_count : 0, datasetManifestHash: ds.manifestHash, device: req.device || 'auto', budget, workload: { steps }, outputRel: 'outputs/' + label };
    return { adapter, baseModel, ds, params, hash: approvals.paramsHashOf(params), label };
  }

  async function assess(r) {
    const host = await resources.measure({ hardwareProbe, dir: store.root });
    const estimate = r.adapter.estimate(r.params);
    const check = resources.check(host, estimate, r.params.budget, r.adapter);
    if (r.params.workload.steps > r.params.budget.maxSteps) check.reasons.push('the workload (' + r.params.workload.steps + ' steps) exceeds the step budget (' + r.params.budget.maxSteps + ')'), check.ok = false;
    return { host, estimate, check };
  }

  // what the page may show before asking the user: exact parameters, resource verdict, and the approvals waiting for a decision
  async function prepare(req) {
    const r = resolve(req);
    const a = await assess(r);
    const out = { paramsHash: r.hash, adapter: { id: r.adapter.id, label: r.adapter.label, available: r.adapter.available, real: r.adapter.real }, params: r.params, estimate: a.estimate, resource: { ok: a.check.ok, reasons: a.check.reasons, host: a.host }, required: r.adapter.requires.slice(), approvals: [] };
    if (a.check.ok && r.adapter.available) out.approvals = approvals.prepare(r.params, r.adapter.requires).approvals;
    return out;
  }

  /* ---------- submission ---------- */
  async function submit(req, internal) {
    const r = resolve(req);
    const test = internal && internal.test ? internal.test : null;
    const forbidden = policy.findForbidden(req);
    const jobId = rid('job'), expId = rid('exp'), now = db.now();
    const config = Object.assign({}, r.params, test ? { test } : {});
    db.tx(() => {
      db.run('INSERT INTO experiments(experiment_id, name, base_model_id, dataset_id, hypothesis, config_json, config_hash, created_at) VALUES (?,?,?,?,?,?,?,?)', expId, String(req.experimentName).slice(0, 80), r.baseModel.base_model_id, r.ds.datasetId, null, JSON.stringify(r.params), r.hash, now);
      db.run('INSERT INTO training_jobs(job_id, experiment_id, state, device_request, method, dataset_manifest_hash, base_model_id, created_at, updated_at, adapter, config_json, output_rel) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', jobId, expId, 'CREATED', r.params.device, r.adapter.real ? 'lora-bf16' : 'mock', r.ds.manifestHash, r.baseModel.base_model_id, now, now, r.adapter.id, JSON.stringify(config), r.params.outputRel);
      audit.append('user', 'job.create', 'job', jobId, { adapter: r.adapter.id, dataset: r.ds.datasetId, params: r.hash.slice(0, 16) });
    });
    experiments.transition(jobId, 'PREFLIGHT');
    const a = await assess(r);
    db.run('UPDATE training_jobs SET resource_json = ? WHERE job_id = ?', JSON.stringify({ estimate: a.estimate, host: a.host, reasons: a.check.reasons }), jobId);

    const blockers = [];
    if (forbidden) blockers.push({ code: BLOCK.POLICY, reason: 'a forbidden option was supplied (' + forbidden + ')', fix: ['Remove it: executables, paths, URLs and trust_remote_code are never accepted from the page.'] });
    if (store.exists(r.params.outputRel)) blockers.push({ code: BLOCK.POLICY, reason: 'the output location "' + r.params.outputRel + '" already exists; a job never writes into an existing folder', fix: ['Choose another output label.'] });
    if (!a.check.ok) blockers.push({ code: BLOCK.RESOURCE, reason: a.check.reasons[0] + (a.check.reasons.length > 1 ? ' (+' + (a.check.reasons.length - 1) + ' more)' : ''), fix: a.check.reasons.concat(['Prepare datasets here; train on a machine that meets the requirement (remote training is not implemented).']) });
    const miss = approvals.missing(r.hash, r.adapter.requires);
    if (miss.length) blockers.push({ code: BLOCK.PERMISSION, reason: 'missing approval for: ' + miss.map((m) => m.scope).join(', '), fix: ['Review and approve the permissions for these exact settings, then submit again.'].concat(miss.map((m) => m.scope + ': ' + m.why)) });
    if (r.adapter.real && (r.baseModel.status !== 'approved' || !r.baseModel.revision || r.baseModel.license_status !== 'verified')) blockers.push({ code: BLOCK.MODEL, reason: 'the base model is not approved (pinned revision, verified license)', fix: ['Pin, verify and approve the model first (not available in this build).'] });
    if (!r.adapter.available) blockers.push({ code: BLOCK.NOT_IMPLEMENTED, reason: 'the "' + r.adapter.id + '" adapter has no implementation in this build', fix: ['No real training framework is integrated yet; nothing was started.'] });

    if (blockers.length) {
      const v = { code: blockers[0].code, codes: blockers.map((b) => b.code), reason: blockers[0].reason + (blockers.length > 1 ? ' (also: ' + blockers.slice(1).map((b) => b.code).join(', ') + ')' : '') };
      experiments.transition(jobId, 'BLOCKED', { code: v.code, reason: v.reason });
      log(jobId, null, 'warn', 'supervisor', 'blocked: ' + v.reason, { codes: v.codes });
      audit.append('system', 'job.preflight', 'job', jobId, { code: v.code, codes: v.codes });
      return Object.assign({ jobId, state: 'BLOCKED', remediation: [].concat(...blockers.map((b) => b.fix)), estimate: a.estimate, resource: { ok: a.check.ok, reasons: a.check.reasons } }, v);
    }

    try {
      db.tx(() => {
        approvals.consume(r.hash, r.adapter.requires, jobId);
        fs.mkdirSync(path.dirname(store.abs(r.params.outputRel)), { recursive: true });
        fs.mkdirSync(store.abs(r.params.outputRel));                       // NOT recursive: an existing folder (a concurrent job with the same label) fails here
      });
    } catch (e) {
      const code = e.code === 'EEXIST' ? BLOCK.POLICY : BLOCK.PERMISSION;
      const reason = e.code === 'EEXIST' ? 'the output location was taken by another job at the same moment' : 'the approvals were used by another job at the same moment';
      experiments.transition(jobId, 'BLOCKED', { code, reason });
      log(jobId, null, 'warn', 'supervisor', 'blocked at the last step: ' + reason, { code });
      return { jobId, state: 'BLOCKED', code, codes: [code], reason, remediation: ['Prepare and approve again for these settings.'], estimate: a.estimate, resource: { ok: a.check.ok, reasons: a.check.reasons } };
    }
    experiments.transition(jobId, 'QUEUED');
    log(jobId, null, 'info', 'supervisor', 'queued (all approvals matched these exact settings and were used up)', { params: r.hash.slice(0, 16) });
    schedule();
    return { jobId, state: 'QUEUED', code: null, codes: [], reason: 'queued', remediation: [], estimate: a.estimate, resource: { ok: true, reasons: [] } };
  }

  /* ---------- scheduling and supervision ---------- */
  const deferred = new Set();
  const dropLease = (st) => { if (st && st.lease && leases) { try { leases.release(st.lease.leaseId, 'training job ended'); } catch (_) { /* database closed */ } st.lease = null; } };
  const drop = (jobId) => { const st = active.get(jobId); dropLease(st); active.delete(jobId); };
  function schedule() {
    if (stopped) return;
    while (active.size < o.maxConcurrent) {
      const next = db.get("SELECT job_id FROM training_jobs WHERE state = 'QUEUED' ORDER BY updated_at, created_at LIMIT 1");
      if (!next || active.has(next.job_id)) return;
      if (startAttempt(next.job_id) === false) return;          // the compute lease is busy: try again shortly
    }
  }

  function lastCheckpointStep(jobId) { const r = db.get("SELECT MAX(step) s FROM checkpoints WHERE job_id = ? AND status = 'valid'", jobId); return (r && r.s) || 0; }
  const row = (jobId) => db.get('SELECT * FROM training_jobs WHERE job_id = ?', jobId);

  /* Before any process exists: is what is about to run still exactly what was approved? The job's specification is immutable in the
   * database (trigger); this re-derives the parameter hash from it and compares it with the approvals consumed for THIS job, re-verifies
   * the dataset (a different or modified dataset after approval is refused) and re-checks the output location binding. */
  function authorizationProblem(job, adapter, cfg) {
    const params = Object.assign({}, cfg); delete params.test;
    const hash = approvals.paramsHashOf(params);
    const used = db.all('SELECT action, params_hash FROM approvals WHERE consumed_job_id = ?', job.job_id);
    for (const scope of adapter.requires) {
      const a = used.find((u) => u.action === scope);
      if (!a || a.params_hash !== hash) return { code: 'AUTHORIZATION_MISMATCH', reason: 'the approval for ' + scope + ' does not match this job\'s exact settings' };
    }
    if (params.datasetManifestHash !== job.dataset_manifest_hash) return { code: 'DATASET_CHANGED', reason: 'the dataset manifest in the job specification differs from the one the job was bound to' };
    try { const ds = datasets.resolveTrainingManifest(params.datasetId); if (ds.manifestHash !== job.dataset_manifest_hash) return { code: 'DATASET_CHANGED', reason: 'the dataset is no longer the one that was approved' }; }
    catch (e) { return { code: 'DATASET_CHANGED', reason: 'the approved dataset no longer passes its integrity check (' + e.code + ')' }; }
    if (params.outputRel !== job.output_rel || !/^outputs\/[a-z0-9][a-z0-9-]{0,39}$/.test(params.outputRel)) return { code: 'AUTHORIZATION_MISMATCH', reason: 'the output location differs from the approved one' };
    return null;
  }

  function startAttempt(jobId) {
    const job = row(jobId); const adapter = adapters.get(job.adapter); const cfg = JSON.parse(job.config_json);
    const bad = adapter ? authorizationProblem(job, adapter, cfg) : { code: 'AUTHORIZATION_MISMATCH', reason: 'unknown adapter' };
    if (bad) {
      try { experiments.transition(jobId, 'FAILED', { code: bad.code, reason: bad.reason }); } catch (_) { /* */ }
      log(jobId, job.current_attempt_id, 'evidence', 'supervisor', 'refused to start: ' + bad.reason, { code: bad.code });
      audit.append('system', 'job.start_refused', 'job', jobId, { code: bad.code });
      return;
    }
    // a training job and a model generation never overlap: both go through the one compute lease
    let lease = null;
    if (leases) {
      try { lease = leases.claimSync({ kind: 'training', ownerId: jobId, estMb: 0 }); }
      catch (e) { if (e.code === 'LEASE_BUSY') { if (!deferred.has(jobId)) { deferred.add(jobId); log(jobId, null, 'info', 'supervisor', 'waiting for the compute lease: ' + e.message); } const w = setTimeout(schedule, 500); if (w.unref) w.unref(); return false; } throw e; }
      deferred.delete(jobId);
    }
    experiments.transition(jobId, 'STARTING');
    const attemptId = row(jobId).current_attempt_id; const startStep = lastCheckpointStep(jobId);
    db.run('UPDATE job_attempts SET start_step = ?, started_at = ?, heartbeat_at = ? WHERE attempt_id = ?', startStep, db.now(), db.now(), attemptId);
    const st = { lease, attemptId, handle: null, cancelRequested: false, finalized: false, killReason: null, lastStep: startStep, startStep, timers: [] };
    active.set(jobId, st);
    log(jobId, attemptId, 'info', 'supervisor', 'starting attempt (resume from step ' + startStep + ')', { startStep });
    let handle;
    try {
      if (typeof launch !== 'function') throw new Error('no worker launcher is available');
      if (!adapter || !adapter.available || !adapter.script) throw new Error('adapter unavailable');
      st.programSha = sha256buf(fs.readFileSync(adapter.script));
      handle = launch({ script: adapter.script, env: {} });
    } catch (e) { return finish(jobId, st, 'FAILED', 'LAUNCH_FAILED', 'the worker could not be started: ' + e.message); }
    st.handle = handle;
    db.run('UPDATE job_attempts SET pid = ? WHERE attempt_id = ?', handle.pid || null, attemptId);
    handle.onMessage((m) => { try { onMessage(jobId, st, m, cfg, startStep); } catch (e) { log(jobId, attemptId, 'error', 'supervisor', 'internal error handling a worker message: ' + e.message); } });
    handle.onExit((code, signal) => onExit(jobId, st, code, signal));
    st.timers.push(setTimeout(() => { if (!st.ready && !st.finalized) { st.killReason = 'NO_READY'; safeKill(st); } }, o.startMs));
    st.timers.push(setInterval(() => { if (!st.finalized && Date.now() - (st.lastBeat || Date.now()) > o.heartbeatMs && st.ready) { st.killReason = 'HEARTBEAT'; safeKill(st); } }, Math.max(20, Math.floor(o.heartbeatMs / 4))));
    st.timers.push(setTimeout(() => { if (!st.finalized) { st.killReason = 'TIMEOUT'; safeKill(st); } }, cfg.budget.maxMinutes * o.minuteMs));
  }
  function safeKill(st) { try { if (st.handle) st.handle.kill(); } catch (_) { /* gone */ } }
  function clearTimers(st) { for (const t of st.timers) { clearTimeout(t); clearInterval(t); } st.timers = []; }

  function onMessage(jobId, st, m, cfg, startStep) {
    if (st.finalized || !m || typeof m !== 'object') return;
    st.lastBeat = Date.now(); db.run('UPDATE job_attempts SET heartbeat_at = ? WHERE attempt_id = ?', db.now(), st.attemptId);
    const intIn = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
    switch (m.type) {
      case 'ready': {
        if (st.ready) return; st.ready = true;
        try { db.run('UPDATE job_attempts SET pid = ? WHERE attempt_id = ?', st.handle.pid || null, st.attemptId); } catch (_) { /* best effort evidence */ }   // the pid is only known once the process is up
        experiments.transition(jobId, 'RUNNING');
        const test = cfg.test || {};
        const spec = { jobId, outputRel: cfg.outputRel, steps: cfg.workload.steps, startStep, attemptNo: db.get('SELECT COUNT(*) n FROM job_attempts WHERE job_id = ?', jobId).n, seed: parseInt(sha(jobId).slice(0, 6), 16), mode: test.mode || 'normal', modeAt: test.modeAt || 0, stepDelayMs: test.stepDelayMs == null ? o.stepDelayMs : test.stepDelayMs, maxBytes: cfg.budget.maxDiskMB * 1048576 };
        st.specHash = sha(JSON.stringify(Object.keys(spec).sort().map((k) => [k, spec[k]])));
        db.run('UPDATE job_attempts SET spec_hash = ?, program_sha256 = ? WHERE attempt_id = ?', st.specHash, st.programSha, st.attemptId);
        log(jobId, st.attemptId, 'info', 'supervisor', 'executing: the specification and the program that were sent to the worker', { specHash: st.specHash.slice(0, 16), programSha256: st.programSha.slice(0, 16), outputRel: cfg.outputRel, steps: spec.steps, environmentVariables: 0 });
        st.handle.send({ type: 'start', spec: Object.assign({}, spec, { outDir: store.abs(cfg.outputRel) }) });
        return;
      }
      case 'log': log(jobId, st.attemptId, ['info', 'warn', 'error'].includes(m.level) ? m.level : 'info', 'worker', m.message); return;
      case 'progress': {
        const step = intIn(m.step, 0, cfg.workload.steps), total = intIn(m.total, 1, cfg.workload.steps);
        if (step == null || total == null) return;
        st.lastStep = step; db.run('UPDATE training_jobs SET progress = ? WHERE job_id = ?', Math.min(1, step / total), jobId);
        if (typeof m.loss === 'number' && isFinite(m.loss)) db.run('INSERT INTO metrics(job_id, attempt_id, step, name, value, created_at) VALUES (?,?,?,?,?,?)', jobId, st.attemptId, step, 'loss', m.loss, db.now());
        return;
      }
      case 'checkpoint': {
        const why = verifyAndRegister(jobId, st, m, cfg);
        if (why) finish(jobId, st, 'FAILED', why.code, why.reason);
        return;
      }
      case 'done': {
        experiments.transition(jobId, 'VALIDATING');
        const why = validateFinal(jobId, cfg);
        if (why) return finish(jobId, st, 'FAILED', why.code, why.reason);
        return finish(jobId, st, 'COMPLETED', null, 'completed: ' + cfg.workload.steps + ' mock steps, outputs verified');
      }
      case 'cancelled': return; // the exit handler completes the cancellation
      case 'error': log(jobId, st.attemptId, 'error', 'worker', 'worker error: ' + m.message); return;
      default: return;
    }
  }

  // The worker's claims are data. Re-open the file, recompute the hash, parse the header, and apply the disk budget ourselves.
  function verifyAndRegister(jobId, st, m, cfg) {
    const mm = NAME_RE.exec(String(m.name));
    if (!mm) return { code: 'OUTPUT_INVALID', reason: 'the worker reported a checkpoint with an unacceptable name' };
    const step = Number(mm[1]);
    if (step < 1 || step > cfg.workload.steps || step <= st.startStep) return { code: 'OUTPUT_INVALID', reason: 'the worker reported a checkpoint at step ' + step + ', outside the approved range (' + (st.startStep + 1) + ' to ' + cfg.workload.steps + ')' };
    let buf;
    try { buf = fs.readFileSync(policy.resolveInside(store.root, cfg.outputRel + '/' + m.name)); } catch (_) { return { code: 'OUTPUT_INVALID', reason: 'a reported checkpoint file does not exist' }; }
    const total = (db.get('SELECT COALESCE(SUM(size_bytes),0) s FROM checkpoints WHERE job_id = ?', jobId).s) + buf.length;
    if (total > cfg.budget.maxDiskMB * 1048576) return { code: 'BUDGET_DISK', reason: 'outputs exceed the disk budget (' + cfg.budget.maxDiskMB + ' MB)' };
    const hash = sha256buf(buf);
    if (m.sha256 !== hash) return { code: 'OUTPUT_INVALID', reason: 'checkpoint ' + m.name + ' does not match the hash the worker reported' };
    const bad = safetensorsProblem(buf);
    if (bad) return { code: 'OUTPUT_INVALID', reason: 'checkpoint ' + m.name + ' is not a valid safetensors file (' + bad + ')' };
    if (!db.get('SELECT 1 x FROM checkpoints WHERE job_id = ? AND step = ?', jobId, step)) {
      db.run('INSERT INTO checkpoints(checkpoint_id, job_id, attempt_id, step, rel_path, sha256, size_bytes, format, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', rid('ckpt'), jobId, st.attemptId, step, cfg.outputRel + '/' + m.name, hash, buf.length, 'safetensors', 'valid', db.now());
      log(jobId, st.attemptId, 'info', 'supervisor', 'checkpoint ' + m.name + ' verified and registered', { step, sha256: hash.slice(0, 16), bytes: buf.length });
    }
    return null;
  }
  const sha256buf = (b) => crypto.createHash('sha256').update(b).digest('hex');
  function safetensorsProblem(buf) {
    if (buf.length < 8) return 'too short';
    const len = Number(buf.readBigUInt64LE(0));
    if (len < 2 || len > 1 << 20 || 8 + len > buf.length) return 'bad header length';
    let h; try { h = JSON.parse(buf.subarray(8, 8 + len).toString('utf8')); } catch (_) { return 'header is not JSON'; }
    let end = 0; for (const k of Object.keys(h)) { if (k === '__metadata__') continue; const t = h[k]; if (!t || !Array.isArray(t.data_offsets) || t.data_offsets.length !== 2) return 'bad tensor entry'; end = Math.max(end, t.data_offsets[1]); }
    if (8 + len + end !== buf.length) return 'file size does not match the declared tensors';
    return null;
  }
  function validateFinal(jobId, cfg) {
    let names; try { names = fs.readdirSync(store.abs(cfg.outputRel)); } catch (_) { return { code: 'OUTPUT_INVALID', reason: 'the output folder is missing' }; }
    const known = new Set(db.all('SELECT rel_path FROM checkpoints WHERE job_id = ?', jobId).map((r) => r.rel_path.split('/').pop()));
    const extra = names.filter((n) => !known.has(n));
    if (extra.length) return { code: 'OUTPUT_INVALID', reason: 'the output folder contains files that were not verified checkpoints (' + extra.slice(0, 3).join(', ') + ')' };
    if (!known.has('ckpt-' + cfg.workload.steps + '.safetensors')) return { code: 'OUTPUT_INVALID', reason: 'the final checkpoint was never produced' };
    return null;
  }

  // end the attempt in a state we choose (COMPLETED, or FAILED with a code); ignores the worker's later exit
  function finish(jobId, st, to, code, reason) {
    if (st.finalized) return; st.finalized = true; clearTimers(st);
    try { experiments.transition(jobId, to, { code, reason }); } catch (e) { log(jobId, st.attemptId, 'error', 'supervisor', 'could not move to ' + to + ': ' + e.message); }
    log(jobId, st.attemptId, to === 'COMPLETED' ? 'info' : 'error', 'supervisor', reason, code ? { code } : {});
    if (to === 'FAILED') db.run('UPDATE job_attempts SET error_code = ?, error_text = ? WHERE attempt_id = ?', code, String(reason).slice(0, 300), st.attemptId);
    // Single concurrency is about PROCESSES, not just job states: the next job starts only after this worker has really exited.
    // (A launcher that never reports an exit is released after a bounded wait so the queue cannot stall forever.)
    safeKill(st);
    st.reap = () => { if (active.get(jobId) === st) { drop(jobId); setImmediate(schedule); } };
    setTimeout(st.reap, Math.max(500, o.graceMs * 2));
  }

  function onExit(jobId, st, code, signal) {
    if (st.finalized) { if (st.reap) st.reap(); else drop(jobId); return; }
    clearTimers(st);
    const cur = row(jobId);
    if (st.cancelRequested || cur.state === 'CANCEL_REQUESTED') {
      st.finalized = true;
      try { experiments.transition(jobId, 'CANCELLED'); } catch (e) { /* already moved */ }
      log(jobId, st.attemptId, 'info', 'supervisor', 'cancelled; the worker exited (' + (signal || code) + ')');
      drop(jobId); setImmediate(schedule); return;
    }
    if (st.killReason === 'TIMEOUT') return finish(jobId, st, 'FAILED', 'TIMEOUT', 'the job exceeded its time budget and was stopped');
    st.finalized = true;
    const evidence = { exitCode: code, signal: signal || null, killReason: st.killReason, lastStep: st.lastStep, lastHeartbeat: st.lastBeat ? new Date(st.lastBeat).toISOString() : null, verifiedCheckpoints: db.get('SELECT COUNT(*) n FROM checkpoints WHERE job_id = ?', jobId).n, state: cur.state };
    log(jobId, st.attemptId, 'evidence', 'supervisor', 'worker ended unexpectedly', evidence);
    const attempts = db.get('SELECT COUNT(*) n FROM job_attempts WHERE job_id = ?', jobId).n;
    const why = st.killReason === 'HEARTBEAT' ? 'HEARTBEAT_LOST' : st.killReason === 'NO_READY' ? 'WORKER_NOT_READY' : 'WORKER_CRASH';
    db.run('UPDATE job_attempts SET error_code = ?, error_text = ?, ended_at = ?, exit_code = ? WHERE attempt_id = ?', why, 'worker ended unexpectedly', db.now(), typeof code === 'number' ? code : null, st.attemptId);
    try {
      if (attempts >= MAX_ATTEMPTS) experiments.transition(jobId, 'FAILED', { code: why, reason: 'the worker failed ' + attempts + ' times; giving up' });
      else experiments.transition(jobId, 'RECOVERABLE', { code: why, reason: 'the worker ended unexpectedly; the job can resume from step ' + lastCheckpointStep(jobId) });
    } catch (e) { log(jobId, st.attemptId, 'error', 'supervisor', 'could not record the crash: ' + e.message); }
    drop(jobId); setImmediate(schedule);
  }

  /* ---------- user actions ---------- */
  function cancel(jobId) {
    const job = row(jobId); if (!job) throw policy.err('NO_SUCH_JOB', 'no such job');
    const st = active.get(jobId);
    if (job.state === 'CANCEL_REQUESTED') return { jobId, state: 'CANCEL_REQUESTED' };                // repeated cancel is harmless
    if (['QUEUED', 'RECOVERABLE', 'PAUSED'].includes(job.state)) { experiments.transition(jobId, 'CANCELLED'); log(jobId, job.current_attempt_id, 'info', 'supervisor', 'cancelled while ' + job.state); return { jobId, state: 'CANCELLED' }; }
    if (['STARTING', 'RUNNING', 'VALIDATING', 'PAUSE_REQUESTED'].includes(job.state)) {
      experiments.transition(jobId, 'CANCEL_REQUESTED');
      if (!st) { experiments.transition(jobId, 'CANCELLED'); return { jobId, state: 'CANCELLED' }; }   // an orphan (no live process): nothing to wait for
      st.cancelRequested = true; try { st.handle.send({ type: 'cancel' }); } catch (_) { /* */ }
      st.timers.push(setTimeout(() => { if (!st.finalized) safeKill(st); }, o.graceMs));
      log(jobId, st.attemptId, 'info', 'supervisor', 'cancel requested; the worker was asked to stop');
      return { jobId, state: 'CANCEL_REQUESTED' };
    }
    throw policy.err('ILLEGAL_TRANSITION', 'a ' + job.state + ' job cannot be cancelled');
  }

  async function resume(jobId) {
    const job = row(jobId); if (!job) throw policy.err('NO_SUCH_JOB', 'no such job');
    if (job.state !== 'RECOVERABLE') throw policy.err('ILLEGAL_TRANSITION', 'only a RECOVERABLE job can be resumed (this one is ' + job.state + ')');
    const adapter = adapters.get(job.adapter); const cfg = JSON.parse(job.config_json);
    const host = await resources.measure({ hardwareProbe, dir: store.root });
    const chk = resources.check(host, adapter.estimate(cfg), cfg.budget, adapter);
    if (!chk.ok) { log(jobId, job.current_attempt_id, 'warn', 'supervisor', 'resume refused: ' + chk.reasons[0]); return { jobId, state: 'RECOVERABLE', code: BLOCK.RESOURCE, reason: chk.reasons[0] }; }
    experiments.transition(jobId, 'QUEUED');
    log(jobId, row(jobId).current_attempt_id, 'info', 'supervisor', 'resuming as a new attempt linked to the previous one');
    schedule();
    return { jobId, state: 'QUEUED', code: null, reason: 'queued' };
  }

  // after an application restart: anything that was in flight has no live process; keep the evidence and make it resumable
  function recover() {
    const out = { recovered: [], cancelled: [] };
    for (const j of db.all("SELECT * FROM training_jobs WHERE state IN ('STARTING','RUNNING','VALIDATING','PAUSE_REQUESTED','CANCEL_REQUESTED')")) {
      if (active.has(j.job_id)) continue;
      const att = j.current_attempt_id ? db.get('SELECT * FROM job_attempts WHERE attempt_id = ?', j.current_attempt_id) : null;
      log(j.job_id, j.current_attempt_id, 'evidence', 'recovery', 'found in state ' + j.state + ' after an application start: no live worker', { state: j.state, progress: j.progress, lastHeartbeat: att ? att.heartbeat_at : null, previousPid: att ? att.pid : null, pidNotTouched: 'a stored process id is not trusted: it may belong to another program now' });
      try {
        if (j.state === 'CANCEL_REQUESTED') { experiments.transition(j.job_id, 'CANCELLED'); out.cancelled.push(j.job_id); }
        else { experiments.transition(j.job_id, 'RECOVERABLE', { code: 'APP_RESTART', reason: 'the application stopped while this job was ' + j.state + '; it can resume from step ' + lastCheckpointStep(j.job_id) }); if (att) db.run('UPDATE job_attempts SET error_code = ?, ended_at = ? WHERE attempt_id = ?', 'APP_RESTART', db.now(), att.attempt_id); out.recovered.push(j.job_id); }
      } catch (e) { log(j.job_id, null, 'error', 'recovery', 'recovery failed: ' + e.message); }
    }
    audit.append('system', 'job.recover', 'jobs', null, { recovered: out.recovered.length, cancelled: out.cancelled.length });
    schedule();
    return out;
  }

  /* Re-check, now, what the registry says about a job's outputs: every registered checkpoint must exist inside the approved output
   * folder with the recorded hash and a valid header, and nothing else may be in that folder. Read-only; writes only an evidence row. */
  function verifyOutputs(jobId) {
    const job = row(jobId); if (!job) throw policy.err('NO_SUCH_JOB', 'no such job');
    const problems = []; let checked = 0;
    for (const c of db.all('SELECT * FROM checkpoints WHERE job_id = ? ORDER BY step', jobId)) {
      checked++;
      let buf; try { buf = fs.readFileSync(policy.resolveInside(store.root, c.rel_path)); } catch (_) { problems.push('step ' + c.step + ': the file is missing'); continue; }
      if (c.rel_path.indexOf(job.output_rel + '/') !== 0) problems.push('step ' + c.step + ': registered outside the approved output folder');
      if (sha256buf(buf) !== c.sha256) problems.push('step ' + c.step + ': the file no longer matches its recorded sha256');
      else if (buf.length !== c.size_bytes) problems.push('step ' + c.step + ': the size changed');
      const bad = safetensorsProblem(buf); if (bad) problems.push('step ' + c.step + ': ' + bad);
    }
    if (job.output_rel) {
      let names = []; try { names = fs.readdirSync(store.abs(job.output_rel)); } catch (_) { if (checked) problems.push('the output folder is missing'); }
      const known = new Set(db.all('SELECT rel_path FROM checkpoints WHERE job_id = ?', jobId).map((r) => r.rel_path.split('/').pop()));
      for (const n of names) if (!known.has(n)) problems.push('an unregistered file is in the output folder: ' + n);
    }
    log(jobId, null, problems.length ? 'evidence' : 'info', 'supervisor', problems.length ? 'output verification FAILED: ' + problems[0] : 'output verification passed (' + checked + ' checkpoints)', { checked, problems: problems.length });
    return { intact: problems.length === 0, problems: problems.slice(0, 20), checked };
  }

  // stop supervising without writing anything (used by shutdown and by tests that simulate a crash of the application itself)
  function abandon() { stopped = true; for (const [, st] of active) { st.finalized = true; clearTimers(st); safeKill(st); dropLease(st); } active.clear(); }

  /* ---------- reading ---------- */
  const parse = (s) => { try { return JSON.parse(s); } catch (_) { return {}; } };
  function view(j) {
    const cfg = parse(j.config_json); delete cfg.test;
    const res = parse(j.resource_json);
    return { job_id: j.job_id, state: j.state, block_code: j.block_code, block_reason: j.block_reason, adapter: j.adapter, progress: j.progress, device_request: j.device_request, base_model_id: j.base_model_id, dataset_manifest_hash: j.dataset_manifest_hash, output_rel: j.output_rel, created_at: j.created_at, updated_at: j.updated_at, config: cfg, estimate: res.estimate || null, resource_reasons: res.reasons || [] };
  }
  const list = () => db.all('SELECT * FROM training_jobs ORDER BY created_at DESC LIMIT 100').map(view);
  function get(jobId, logLimit) {
    const j = row(jobId); if (!j) return null;
    return Object.assign(view(j), {
      attempts: db.all('SELECT attempt_id, attempt_no, resumes_attempt_id, state, start_step, started_at, ended_at, error_code, exit_code FROM job_attempts WHERE job_id = ? ORDER BY attempt_no', jobId),
      checkpoints: db.all('SELECT step, rel_path AS name, sha256, size_bytes, status FROM checkpoints WHERE job_id = ? ORDER BY step', jobId).map((c) => Object.assign(c, { name: c.name.split('/').pop() })),
      logs: logs(jobId, logLimit || 40)
    });
  }
  function logs(jobId, limit) { const n = Math.max(1, Math.min(500, Number(limit) | 0 || 100)); return db.all('SELECT log_id, ts, level, source, message FROM job_logs WHERE job_id = ? ORDER BY log_id DESC LIMIT ?', jobId, n).reverse(); }

  return { prepare, submit, cancel, resume, recover, abandon, verifyOutputs, list, get, logs, schedule, MAX_ATTEMPTS, active };
}

module.exports = { createTrainingManager, MAX_ATTEMPTS, DEFAULT_BUDGET };

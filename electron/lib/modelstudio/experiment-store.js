'use strict';
/* Experiments, training jobs and attempts. Job creation runs preflight and persists the outcome. No code path in this build can
 * start a worker: a job whose preflight passes is parked at BLOCKED (BLOCKED_NOT_IMPLEMENTED), because the training worker is a
 * later PR. Every job is bound to an immutable dataset manifest hash and to an APPROVED, revision-pinned base model. */
const crypto = require('crypto');
const { BLOCK } = require('./constants');
const sm = require('./state-machine');
const policy = require('./policy');
const capability = require('./capability');

const id = (p) => p + '_' + crypto.randomBytes(8).toString('hex');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function createExperimentStore({ db, audit, datasets, hardwareProbe, workerAvailable }) {
  function transition(jobId, to, info) {
    return db.tx(() => {
      const job = db.get('SELECT * FROM training_jobs WHERE job_id = ?', jobId);
      if (!job) throw policy.err('NO_SUCH_JOB', 'no such job');
      sm.assertTransition(job.state, to);
      const resume = sm.isResume(job.state, to);
      db.run('UPDATE training_jobs SET state = ?, block_code = ?, block_reason = ?, updated_at = ? WHERE job_id = ?', to, (info && info.code) || null, (info && info.reason) || null, db.now(), jobId);
      let attemptId = job.current_attempt_id;
      if (resume || (to === 'QUEUED' && !attemptId)) attemptId = newAttempt(job, resume ? attemptId : null);
      else if (attemptId) db.run('UPDATE job_attempts SET state = ?, ended_at = CASE WHEN ? IN (\'COMPLETED\',\'CANCELLED\',\'FAILED\',\'BLOCKED\') THEN ? ELSE ended_at END WHERE attempt_id = ?', to, to, db.now(), attemptId);
      audit.append('system', 'job.transition', 'job', jobId, { from: job.state, to, code: (info && info.code) || null, resumedAttempt: resume ? attemptId : null });
      return { jobId, from: job.state, to, attemptId };
    });
  }
  // a resume is a NEW attempt linked to the one it continues; the old attempt row is not reopened
  function newAttempt(job, previousAttemptId) {
    const n = (db.get('SELECT COALESCE(MAX(attempt_no),0) n FROM job_attempts WHERE job_id = ?', job.job_id).n) + 1;
    const attemptId = id('att');
    db.run('INSERT INTO job_attempts(attempt_id, job_id, attempt_no, resumes_attempt_id, state, started_at) VALUES (?,?,?,?,?,?)', attemptId, job.job_id, n, previousAttemptId || null, 'QUEUED', db.now());
    db.run('UPDATE training_jobs SET current_attempt_id = ? WHERE job_id = ?', attemptId, job.job_id);
    return attemptId;
  }

  async function createJob(req) {
    const bad = policy.findForbidden(req);
    const now = db.now();
    const baseModel = db.get('SELECT * FROM base_models WHERE base_model_id = ?', String(req.baseModelId));
    if (!baseModel) throw policy.err('NO_SUCH_MODEL', 'unknown base model');
    const ds = datasets.resolveTrainingManifest(String(req.datasetId));   // throws NO_SUCH_DATASET / SEALED_NOT_FOR_TRAINING / DATASET_NOT_READY / DATASET_INTEGRITY

    const config = { method: 'lora-bf16', device: req.device || 'auto' };
    const jobId = id('job'), expId = id('exp');
    db.tx(() => {
      db.run('INSERT INTO experiments(experiment_id, name, base_model_id, dataset_id, hypothesis, config_json, config_hash, created_at) VALUES (?,?,?,?,?,?,?,?)', expId, String(req.experimentName).slice(0, 80), baseModel.base_model_id, ds.datasetId, null, JSON.stringify(config), sha(JSON.stringify(config)), now);
      db.run('INSERT INTO training_jobs(job_id, experiment_id, state, device_request, method, dataset_manifest_hash, base_model_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)', jobId, expId, 'CREATED', config.device, config.method, ds.manifestHash, baseModel.base_model_id, now, now);
      audit.append('user', 'job.create', 'job', jobId, { experiment: expId, baseModel: baseModel.base_model_id, dataset: ds.datasetId, device: config.device });
    });
    return preflightJob(jobId, baseModel, hardwareProbe, bad);
  }

  async function preflightJob(jobId, baseModel, probe, forbiddenAt) {
    transition(jobId, 'PREFLIGHT');
    let hw = null; try { hw = await probe(); } catch (_) { /* unknown host = not capable */ }
    const job = db.get('SELECT * FROM training_jobs WHERE job_id = ?', jobId);
    // every blocker is collected; the primary code is the most fundamental one (policy, then hardware, then model, then "no worker")
    const blockers = [];
    if (forbiddenAt) blockers.push({ code: BLOCK.POLICY, reason: 'a forbidden option was supplied (' + forbiddenAt + ')', remediation: ['Remove the option. Executables, paths, URLs and trust_remote_code are never accepted from the page.'] });
    const p = capability.preflight(hw, { device: job.device_request });
    if (!p.allowed) blockers.push({ code: p.code, reason: 'this computer cannot fine-tune this model (' + p.host.gpuKind + ', ' + p.host.vramGB + ' GB GPU memory, ' + p.host.ramGB + ' GB RAM)', remediation: p.remediation });
    if (baseModel.status !== 'approved' || !baseModel.revision || baseModel.license_status !== 'verified') blockers.push({ code: BLOCK.MODEL, reason: 'the base model is not approved: it needs a pinned revision, a verified license and an explicit approval', remediation: ['Pin the model revision, verify its license, and approve it in the registry (not available in this build).'] });
    if (!(workerAvailable && workerAvailable())) blockers.push({ code: BLOCK.NOT_IMPLEMENTED, reason: 'this build has no training worker', remediation: ['The training worker is a later release; nothing was started.'] });
    const verdict = blockers.length ? { code: blockers[0].code, reason: blockers[0].reason + (blockers.length > 1 ? ' (also: ' + blockers.slice(1).map((x) => x.code).join(', ') + ')' : ''), remediation: [].concat(...blockers.map((x) => x.remediation)), codes: blockers.map((x) => x.code) } : null;
    if (!verdict) throw policy.err('NOT_REACHABLE', 'no worker exists in this build');   // a worker would QUEUE the job here
    transition(jobId, 'BLOCKED', { code: verdict.code, reason: verdict.reason });
    audit.append('system', 'job.preflight', 'job', jobId, { code: verdict.code, codes: verdict.codes });
    return { jobId, state: 'BLOCKED', code: verdict.code, codes: verdict.codes, reason: verdict.reason, remediation: verdict.remediation };
  }

  const list = () => db.all('SELECT job_id, experiment_id, state, block_code, block_reason, device_request, method, dataset_manifest_hash, base_model_id, created_at, updated_at FROM training_jobs ORDER BY created_at DESC LIMIT 200');
  const get = (jobId) => { const j = db.get('SELECT * FROM training_jobs WHERE job_id = ?', jobId); return j ? Object.assign(j, { attempts: db.all('SELECT * FROM job_attempts WHERE job_id = ? ORDER BY attempt_no', jobId) }) : null; };
  return { createJob, transition, list, get, newAttempt };
}

module.exports = { createExperimentStore };

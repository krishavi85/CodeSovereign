'use strict';
/* The Model Studio controller (main process). It owns the registry, the artifact store and the services, and is the only thing the
 * IPC layer talks to. Nothing is opened or written while the feature flag is OFF (the registry is created lazily on first use).
 * It exposes no agent tool: nothing here is reachable from SovereignMind, SovereignClaw or the coding agent. */
const path = require('path');
const registry = require('./model-registry');
const { createAudit } = require('./audit');
const { createArtifactStore } = require('./artifact-store');
const { createDatasetService } = require('./dataset-service');
const { createExperimentStore } = require('./experiment-store');
const capability = require('./capability');
const { FLAG_ENV } = require('./constants');
const { redact } = require('../builder-bridge');
const stubs = require('./stubs');
const { createApprovals } = require('./approvals');
const { createTrainingManager } = require('./training-manager');
const { createLeases } = require('./compute-lease');
const resources = require('./resources');
const adapters = require('./worker-adapters');

const PHASE = 'foundation + dataset factory + job control plane with a mock worker (NO real training, evaluation or deployment in this build)';

function createModelStudio(deps) {
  const flag = deps.flag || { get: () => false, set: () => {} };
  const env = deps.env || process.env;
  const clock = deps.clock;
  let ctx = null;

  const enabled = () => flag.get() === true || env[FLAG_ENV] === '1';

  function ensure() {
    if (ctx) return ctx;
    const dir = deps.dataDir;
    const db = registry.open(path.join(dir, 'registry.sqlite'), { now: clock });
    registry.seedBaseModels(db);
    const audit = createAudit(db, redact);
    const store = createArtifactStore(path.join(dir, 'store'));
    const datasets = createDatasetService({ db, audit, store, pickFolder: deps.pickFolder, clock });
    const hardwareProbe = deps.hardwareProbe || (async () => null);
    const experiments = createExperimentStore({ db, audit, datasets, hardwareProbe, workerAvailable: () => false });
    const approvals = createApprovals({ db, audit, confirm: deps.confirm, ttlMs: deps.approvalTtlMs });
    const leases = createLeases({ db, audit, clock });
    leases.recover();                        // a lease left by a previous process (a crash) must not block this one
    const manager = createTrainingManager({ db, audit, store, datasets, approvals, experiments, hardwareProbe, launch: deps.launchWorker, opts: deps.trainingOpts, leases });
    ctx = { db, audit, store, datasets, experiments, approvals, manager };
    manager.recover();                       // jobs that were in flight when the application last stopped keep their evidence and become resumable
    return ctx;
  }
  const requireEnabled = () => { if (!enabled()) { const e = new Error('Model Studio is turned off'); e.code = 'MODEL_STUDIO_DISABLED'; throw e; } return ensure(); };

  const hostSummary = (hw) => hw ? { cpu: hw.cpu && hw.cpu.model, cores: hw.cpu && hw.cpu.cores, ramGB: hw.ram && hw.ram.totalGB, gpu: hw.gpu && hw.gpu.name, gpuVendor: hw.gpu && hw.gpu.vendor, vramGB: hw.effectiveVramGB, platform: hw.platform } : null;

  return {
    enabled,
    status() {
      return { enabled: enabled(), phase: PHASE, capabilities: { datasets: true, jobControl: true, training: false, evaluation: false, deployment: false }, registryVersion: ctx ? ctx.db.version() : null };
    },
    setEnabled(on) {
      flag.set(on === true);
      if (on === true) ensure().audit.append('user', 'flag.set', 'flag', 'modelStudio', { enabled: true });
      else if (ctx) ctx.audit.append('user', 'flag.set', 'flag', 'modelStudio', { enabled: false });
      return { enabled: enabled() };
    },
    async capability(req) {
      requireEnabled();
      const hw = await (deps.hardwareProbe ? deps.hardwareProbe() : null);
      const pf = capability.preflight(hw, { device: (req && req.device) || 'auto' });
      return { host: hostSummary(hw), classification: pf.host, allowed: pf.allowed, code: pf.code, remediation: pf.remediation, matrix: capability.MATRIX.map((m) => ({ id: m.id, label: m.label, basis: m.basis })) };
    },
    baseModels() { return { models: requireEnabled().db.all('SELECT base_model_id, display_name, hf_repo_id, revision, license_id, license_status, context_tokens, context_status, status, source, notes FROM base_models ORDER BY base_model_id') }; },
    jobCreate: (req) => requireEnabled().manager.submit(req),
    jobPrepare: (req) => requireEnabled().manager.prepare(req),
    approvalDecide: (hash, decision) => requireEnabled().approvals.decide(hash, decision),
    approvalList() { const a = requireEnabled().approvals; return { approvals: a.list(), decisions: a.decisions() }; },
    jobCancel: async (jobId) => requireEnabled().manager.cancel(jobId),
    jobResume: (jobId) => requireEnabled().manager.resume(jobId),
    jobVerify: async (jobId) => requireEnabled().manager.verifyOutputs(jobId),
    jobLogs(jobId, limit) { const c = requireEnabled(); if (!c.manager.get(jobId, 1)) { const e = new Error('no such job'); e.code = 'NO_SUCH_JOB'; throw e; } return { logs: c.manager.logs(jobId, limit) }; },
    async resources() { const c = requireEnabled(); const host = await resources.measure({ hardwareProbe: deps.hardwareProbe, dir: c.store.root }); return { host, limits: resources.LIMITS, adapters: adapters.list() }; },
    jobs() { return { jobs: requireEnabled().manager.list() }; },
    jobGet(jobId) { const j = requireEnabled().manager.get(jobId); if (!j) { const e = new Error('no such job'); e.code = 'NO_SUCH_JOB'; throw e; } return { job: j }; },
    audit(limit) { const c = requireEnabled(); return { events: c.audit.tail(limit), chain: c.audit.verify() }; },
    datasetPickSource: () => requireEnabled().datasets.pickSource(),
    datasetSources() { return { sources: requireEnabled().datasets.listSources() }; },
    datasetImport: (req) => requireEnabled().datasets.importDataset(req),
    datasets() { return { datasets: requireEnabled().datasets.list() }; },
    datasetGet(id) { const d = requireEnabled().datasets.get(id); if (!d) { const e = new Error('no such dataset'); e.code = 'NO_SUCH_DATASET'; throw e; } return { dataset: d }; },
    datasetVerify: (id) => requireEnabled().datasets.verify(id),
    // main-process-only helpers (not reachable over IPC)
    internal: { ensure, approveSourcePath: (p) => requireEnabled().datasets.approveSource(p), submitWithTestMode: (req, test) => requireEnabled().manager.submit(req, { test }), abandonWorkers: () => { if (ctx) ctx.manager.abandon(); }, close: () => { if (ctx) { ctx.manager.abandon(); ctx.db.close(); ctx = null; } } },
    stubs
  };
}

module.exports = { createModelStudio, PHASE };

'use strict';
/* The Hosted GPU controller (main process): the only thing the IPC layer talks to. While the flag is OFF it creates no database, starts no
 * process and touches no network. Every upload needs its own single-use native approval bound to the exact bytes that are pushed. Nothing
 * downloaded is ever executed or written into a project. Application-level controls only; none of this is OS isolation. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { openStore, newJobId } = require('./store');
const { createApprovals } = require('../modelstudio/approvals');
const { createArtifactStore } = require('../modelstudio/artifact-store');
const { redact } = require('../builder-bridge');
const { parsePrompts, buildPayload, buildPackage } = require('./package');
const C = require('./constants');

const RUNNER = path.join(__dirname, 'runner.py');
const PHASE = 'batch prompts on Kaggle or on this PC (no live chat, no agent connections, a submitted job cannot be cancelled)';
const PACKAGE_FILES = ['kernel-metadata.json', 'runner.py'];

const err = (code, msg) => { const e = new Error(msg); e.code = code; return e; };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

function createHostedGpu(deps) {
  const flag = deps.flag || { get: () => false, set: () => {} };
  const cli = deps.cli;
  const sources = new Map();                 // sourceId -> { name, prompts }: picked files, in memory only
  const account = { signIn: 'unknown', cliVersion: null, owner: null, quota: null, readAt: null, problem: '' };
  let ctx = null;
  let submitting = false;

  const enabled = () => flag.get() === true;

  function ensure() {
    if (ctx) return ctx;
    const store = openStore(path.join(deps.dataDir, 'jobs.sqlite'), { now: deps.clock });
    const files = createArtifactStore(path.join(deps.dataDir, 'files'));
    const approvals = createApprovals({ db: store.db, audit: store.audit, confirm: deps.confirm, ttlMs: deps.approvalTtlMs });
    ctx = { store, files, approvals };
    return ctx;
  }
  const requireEnabled = () => { if (!enabled()) throw err('HOSTED_GPU_DISABLED', 'Hosted GPU is turned off'); return ensure(); };

  const rel = (jobId, ...parts) => ['jobs', jobId].concat(parts).join('/');
  const audit = (action, jobId, detail) => ctx.store.audit.append('user', action, 'job', jobId, detail || {});
  function need(jobId) { const j = ctx.store.get(jobId); if (!j) throw err('NO_SUCH_JOB', 'unknown job'); return j; }
  function move(jobId, to, patch) {
    const job = ctx.store.transition(jobId, to, patch);
    ctx.store.audit.append('system', 'hostedgpu.job.state', 'job', jobId, { state: to, error: job.error || undefined });
    return job;
  }
  function log(jobId, line) {
    const file = rel(jobId, 'log.txt');
    const before = ctx.files.exists(file) ? ctx.files.readText(file) : '';
    ctx.files.atomicWrite(file, (before + new Date().toISOString() + ' ' + redact(String(line)) + '\n').slice(-40000));
  }
  const promptsOf = (job) => JSON.parse(ctx.files.readVerified(rel(job.jobId, 'payload.json'), job.inputSha256).toString('utf8')).prompts;
  const activeKaggle = () => ctx.store.list().find((j) => j.target === 'kaggle' && C.ACTIVE_KAGGLE.includes(j.state)) || null;

  // every CLI error passes through here so that an expired sign-in is always noticed
  async function kaggle(fn) {
    try { const r = await fn(); return r; }
    catch (e) { if (e && e.code === 'SIGNED_OUT') account.signIn = 'needed'; throw e; }
  }

  async function readAccount() {
    account.problem = '';
    account.cliVersion = await kaggle(() => cli.version());
    account.owner = (await kaggle(() => cli.account())).owner;
    try { account.quota = await kaggle(() => cli.quota()); account.readAt = new Date().toISOString(); account.signIn = 'ok'; }
    catch (e) { account.quota = null; account.readAt = null; if (e.code === 'SIGNED_OUT') throw e; account.signIn = 'ok'; throw err('QUOTA', 'the GPU quota could not be read'); }
  }

  /* ---------- preparing ---------- */
  function savePayload({ jobId, prompts, model, maxOutputTokens, minutes, sourceName }) {
    const payload = buildPayload({ jobId, prompts, model, maxOutputTokens, minutes });
    ctx.files.writeOnce(rel(jobId, 'payload.json'), payload.bytes);
    const job = ctx.store.createJob({ jobId, model, minutes, maxOutputTokens, promptCount: prompts.length, sourceName, inputSha256: payload.sha256 });
    audit('hostedgpu.job.prepare', jobId, { model, prompts: prompts.length, minutes, input: payload.sha256.slice(0, 16) });
    return job;
  }

  function summary(job, owner, scriptSha, size, prompts) {
    const shown = prompts.slice(0, 3).map((p, i) => '  ' + (i + 1) + '. ' + p.replace(/\s+/g, ' ').slice(0, 120)).join('\n');
    return 'Upload to the Kaggle account "' + owner + '" and run on its GPU: model ' + job.model + ', ' + prompts.length + ' prompts (' + size + ' bytes of script, hash ' + scriptSha.slice(0, 12) + '), time cap ' + job.minutes + ' minutes, private notebook, internet on. It cannot be cancelled from this app.\nFirst prompts:\n' + shown;
  }

  function writePackage(job, owner) {
    const payload = { bytes: ctx.files.readVerified(rel(job.jobId, 'payload.json'), job.inputSha256), sha256: job.inputSha256 };
    const pkg = buildPackage({ template: fs.readFileSync(RUNNER, 'utf8'), payload, owner, jobId: job.jobId });
    fs.rmSync(ctx.files.abs(rel(job.jobId, 'package')), { recursive: true, force: true });
    ctx.files.atomicWrite(rel(job.jobId, 'package', 'runner.py'), pkg.script);
    ctx.files.atomicWrite(rel(job.jobId, 'package', 'kernel-metadata.json'), pkg.metadata);
    return pkg;
  }
  function packageUnchanged(job, pkg) {
    try {
      const dir = rel(job.jobId, 'package');
      return JSON.stringify(ctx.files.list(dir).sort()) === JSON.stringify(PACKAGE_FILES) &&
        ctx.files.hashOf(rel(job.jobId, 'package', 'runner.py')) === pkg.scriptSha256 &&
        ctx.files.hashOf(rel(job.jobId, 'package', 'kernel-metadata.json')) === pkg.metadataSha256;
    } catch (_) { return false; }
  }

  /* ---------- approve and submit ---------- */
  async function approveAndSubmit(jobId, decision) {
    const c = requireEnabled();
    let job = need(jobId);
    if (job.state !== 'PREPARED') throw err('ILLEGAL_STATE', 'a job in state ' + job.state + ' cannot be submitted');
    if (decision !== 'granted') return { decided: 'denied', state: job.state };
    if (submitting || activeKaggle()) throw err('JOB_ACTIVE', 'another Kaggle job is already being submitted or is running');
    submitting = true;
    try {
      await readAccount();
      const owner = account.owner;
      if (account.quota.remainingHours < job.minutes / 60) throw err('QUOTA', 'only ' + account.quota.remainingHours + ' GPU hours are left, less than the ' + job.minutes + ' minute time cap');
      const pkg = writePackage(job, owner);
      const prompts = promptsOf(job);
      const params = { purpose: 'gpu_upload', jobId, owner, model: job.model, minutes: job.minutes, scriptSha256: pkg.scriptSha256, metadataSha256: pkg.metadataSha256, summaries: { gpu_upload: summary(job, owner, pkg.scriptSha256, Buffer.byteLength(pkg.script), prompts) } };
      const asked = c.approvals.prepare(params, ['gpu_upload']);
      const answer = await c.approvals.decide(asked.paramsHash, 'granted');
      if (answer.decided !== 'granted') return { decided: answer.decided, state: 'PREPARED' };

      // the dialog may have been open for a while: everything it described is checked again
      requireEnabled();
      if ((await kaggle(() => cli.account())).owner !== owner) throw err('CHANGED', 'the Kaggle account changed after the approval was asked for');
      requireEnabled();
      if (!packageUnchanged(job, pkg)) throw err('CHANGED', 'the files to upload changed after the approval was asked for');
      job = need(jobId);
      if (job.state !== 'PREPARED' || activeKaggle()) throw err('ILLEGAL_STATE', 'the job can no longer be submitted');
      c.store.db.tx(() => {
        c.approvals.consume(asked.paramsHash, ['gpu_upload'], jobId);
        move(jobId, 'SUBMITTING', { target: 'kaggle', owner, slug: pkg.slug, testDouble: cli.isTestDouble === true, startedAt: c.store.db.now() });
        audit('hostedgpu.job.submit', jobId, { script: pkg.scriptSha256.slice(0, 16), minutes: job.minutes, model: job.model });
      });

      let result;
      try { result = await kaggle(() => cli.push(c.files.abs(rel(jobId, 'package')), job.minutes)); }
      catch (e) {
        // these two are raised before anything can have been sent; anything else leaves the outcome unknown
        result = { outcome: ['SIGNED_OUT', 'CLI_MISSING'].includes(e.code) ? 'rejected' : 'unknown', message: e.code === 'SIGNED_OUT' ? 'Kaggle sign-in is needed; nothing was uploaded' : String(e.message) };
      }
      log(jobId, 'push: ' + result.outcome + ' ' + result.message);
      const state = result.outcome === 'submitted' ? 'QUEUED' : result.outcome === 'rejected' ? 'FAILED' : 'SUBMIT_UNKNOWN';
      move(jobId, state, state === 'FAILED' ? { error: redact(result.message).slice(0, 300) } : undefined);
      return { decided: 'granted', state };
    } finally { submitting = false; }
  }

  return {
    enabled,
    status() {
      const base = { enabled: enabled(), phase: PHASE, signIn: account.signIn, cliVersion: account.cliVersion, owner: account.owner, quota: account.quota, quotaReadAt: account.readAt, problem: account.problem, activeJobId: null, limits: C.LIMITS, models: Object.entries(C.MODELS).map(([key, m]) => ({ key, enabled: m.enabled })) };
      if (base.enabled) { ensure(); const a = activeKaggle(); base.activeJobId = a ? a.jobId : null; }
      return base;
    },
    setEnabled(on) {
      flag.set(on === true);
      if (on === true) ensure().store.audit.append('user', 'hostedgpu.flag.set', 'flag', 'hostedGpu', { enabled: true });
      else if (ctx) ctx.store.audit.append('user', 'hostedgpu.flag.set', 'flag', 'hostedGpu', { enabled: false });
      return { enabled: enabled() };
    },
    async refreshAccount() {
      requireEnabled();
      try { await readAccount(); }
      catch (e) { account.problem = redact(String(e.message)).slice(0, 200); if (!['SIGNED_OUT', 'QUOTA', 'CLI_MISSING', 'CLI_TOO_OLD', 'CLI_FAILED'].includes(e.code)) throw e; }
      return this.status();
    },
    async pickPrompts() {
      requireEnabled();
      const file = await deps.pickFile();
      if (!file) return { cancelled: true };
      requireEnabled();
      let buf;
      try {
        const st = fs.statSync(file);
        if (!st.isFile() || st.size > C.LIMITS.maxTotalBytes * 7) throw err('TOO_LARGE', 'the prompts file is too large');
        buf = fs.readFileSync(file);
      } catch (e) { throw e.code === 'TOO_LARGE' ? e : err('BAD_PROMPTS', 'the prompts file could not be read'); }
      const prompts = parsePrompts(buf);
      const sourceId = 'gsrc_' + crypto.randomBytes(8).toString('hex');
      const sourceName = path.basename(file).slice(0, 120);
      sources.set(sourceId, { sourceName, prompts });
      while (sources.size > 5) sources.delete(sources.keys().next().value);
      return { sourceId, sourceName, prompts };
    },
    async prepare(req) {
      requireEnabled();
      const r = req || {};
      const m = C.MODELS[r.model];
      if (!m || !m.enabled) throw err('BAD_MODEL', 'that model is not available for Hosted GPU jobs');
      const minutes = r.minutes === undefined ? C.LIMITS.defaultMinutes : r.minutes;
      const maxOutputTokens = r.maxOutputTokens === undefined ? C.LIMITS.maxOutputTokens : r.maxOutputTokens;
      if (!isInt(minutes, C.LIMITS.minMinutes, C.LIMITS.maxMinutes)) throw err('BAD_REQUEST', 'the time cap must be ' + C.LIMITS.minMinutes + ' to ' + C.LIMITS.maxMinutes + ' minutes');
      if (!isInt(maxOutputTokens, 1, C.LIMITS.maxOutputTokens)) throw err('BAD_REQUEST', 'the output limit must be 1 to ' + C.LIMITS.maxOutputTokens + ' tokens');
      const source = sources.get(r.sourceId);
      if (!source) throw err('NO_SUCH_SOURCE', 'choose the prompts file again');
      const job = savePayload({ jobId: newJobId(), prompts: source.prompts, model: r.model, maxOutputTokens, minutes, sourceName: source.sourceName });
      return { jobId: job.jobId };
    },
    async approveAndSubmit(jobId, decision) { return approveAndSubmit(jobId, decision); },
    discard(jobId) {
      requireEnabled();
      if (need(jobId).state !== 'PREPARED') throw err('ILLEGAL_STATE', 'only a job that has not started can be discarded');
      return { jobId, state: move(jobId, 'DISCARDED').state };
    },
    jobs() { return { jobs: requireEnabled().store.list() }; },
    job(jobId) {
      const c = requireEnabled();
      const job = need(jobId);
      let prompts = [];
      try { prompts = promptsOf(job); } catch (_) { /* the stored file no longer matches: show none */ }
      const logFile = rel(jobId, 'log.txt');
      return { job: Object.assign({}, job, { prompts, log: c.files.exists(logFile) ? c.files.readText(logFile) : '' }) };
    },
    // main-process-only helpers (not reachable over IPC)
    internal: {
      store: () => ensure().store,
      close() { if (ctx) { ctx.store.close(); ctx = null; } }
    }
  };
}

module.exports = { createHostedGpu, PHASE };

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
const { readResults } = require('./results');
const { runLocal } = require('./local-run');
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
  let ticking = false;
  let timer = null;
  let local = null;                          // the one run on this PC: { jobId, ac, done }

  const enabled = () => flag.get() === true;

  function ensure() {
    if (ctx) return ctx;
    const store = openStore(path.join(deps.dataDir, 'jobs.sqlite'), { now: deps.clock });
    const files = createArtifactStore(path.join(deps.dataDir, 'files'));
    const approvals = createApprovals({ db: store.db, audit: store.audit, confirm: deps.confirm, ttlMs: deps.approvalTtlMs });
    ctx = { store, files, approvals };
    recover();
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

  // jobs that were in flight when the application last stopped: a submission is never repeated, only asked about
  function recover() {
    for (const job of ctx.store.list()) {
      if (job.state === 'SUBMITTING') move(job.jobId, 'SUBMIT_UNKNOWN');
      else if (job.target === 'local' && job.state === 'RUNNING') move(job.jobId, 'FAILED', { error: 'INTERRUPTED' });
    }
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
      // `attempt` makes every try ask again: an approval granted for a try that was then stopped is never reused and never blocks the next
      const params = { purpose: 'gpu_upload', jobId, attempt: crypto.randomBytes(8).toString('hex'), owner, model: job.model, minutes: job.minutes, scriptSha256: pkg.scriptSha256, metadataSha256: pkg.metadataSha256, summaries: { gpu_upload: summary(job, owner, pkg.scriptSha256, Buffer.byteLength(pkg.script), prompts) } };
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

  /* ---------- watching a submitted job ---------- */
  const refOf = (job) => job.owner + '/' + job.slug;
  const delay = deps.retryDelayMs === undefined ? 2000 : deps.retryDelayMs;

  // reading commands may be retried; a submission never is
  async function read(fn) {
    for (let attempt = 1; ; attempt++) {
      try { const r = await kaggle(fn); account.signIn = 'ok'; return r; }
      catch (e) {
        if (e.code !== 'CLI_FAILED' || attempt >= 3) throw e;
        await new Promise((resolve) => setTimeout(resolve, delay * attempt));
      }
    }
  }
  const live = (c) => ctx === c && enabled();

  async function keepLog(c, job) {
    try { const text = await read(() => cli.logs(refOf(job))); if (live(c)) log(job.jobId, 'Kaggle log:\n' + text); }
    catch (_) { /* the log is a convenience; its absence changes no result */ }
  }

  async function download(c, job) {
    const dir = rel(job.jobId, 'download');
    fs.rmSync(c.files.abs(dir), { recursive: true, force: true });
    fs.mkdirSync(c.files.abs(dir), { recursive: true });
    // a run Kaggle ended early may still have saved answers: they are fetched, and the job stays a failure whatever they hold
    const ended = ['ERROR', 'CANCEL_ACKNOWLEDGED'].includes(job.remoteStatus) ? 'Kaggle reported ' + job.remoteStatus : null;
    try { await read(() => cli.output(refOf(job), c.files.abs(dir))); }
    catch (e) {
      if (!ended || e.code === 'SIGNED_OUT') throw e;
      await keepLog(c, job);
      if (live(c)) move(job.jobId, 'FAILED', { error: ended + '; could not fetch any results' });
      return;
    }
    if (!live(c)) return;
    ctx.store.audit.append('system', 'hostedgpu.job.download', 'job', job.jobId, {});
    const checked = readResults(c.files.abs(dir), { jobId: job.jobId, inputSha256: job.inputSha256, digest: C.MODELS[job.model].digest, promptCount: job.promptCount });
    await keepLog(c, job);
    if (!live(c)) return;
    if (checked.results) c.files.atomicWrite(rel(job.jobId, 'results.json'), JSON.stringify(checked.results));
    ctx.store.audit.append('system', 'hostedgpu.job.validate', 'job', job.jobId, { ok: checked.ok, code: checked.code, partial: checked.partial });
    fs.rmSync(c.files.abs(dir), { recursive: true, force: true });
    if (ended) {
      const saved = checked.results ? checked.results.answers.length : 0;
      const what = checked.code === 'MISSING_RESULTS' ? 'Kaggle kept no results' : saved ? saved + ' of ' + job.promptCount + ' answers were saved' : 'no results could be used (' + (checked.code || 'empty') + ')';
      move(job.jobId, 'FAILED', { error: ended + '; ' + what, partial: saved > 0 && saved < job.promptCount });
    } else if (checked.ok) move(job.jobId, 'COMPLETED');
    else move(job.jobId, 'FAILED', { error: checked.code + (checked.results && checked.results.error ? ': ' + redact(checked.results.error) : ''), partial: checked.partial });
  }

  async function follow(c, job) {
    if (job.state === 'DOWNLOADING') return download(c, job);
    let r;
    try { r = await read(() => cli.status(refOf(job))); }
    catch (e) {
      // "not found" is shown only when Kaggle itself said so
      if (live(c) && job.state === 'SUBMIT_UNKNOWN' && e.code === 'CLI_FAILED') c.store.patch(job.jobId, { remoteStatus: e.notFound ? 'not found' : 'could not ask Kaggle' });
      throw e;
    }
    if (!live(c)) return undefined;
    const now = c.store.get(job.jobId);
    if (!now || now.state !== job.state) return undefined;
    c.store.patch(job.jobId, { remoteStatus: r.status || r.raw });
    if (r.status === 'QUEUED' && job.state === 'SUBMIT_UNKNOWN') move(job.jobId, 'QUEUED');
    else if (r.status === 'RUNNING' && job.state !== 'RUNNING') move(job.jobId, 'RUNNING');
    else if (r.status === 'COMPLETE') return download(c, move(job.jobId, 'DOWNLOADING'));
    else if (r.status === 'ERROR' || r.status === 'CANCEL_ACKNOWLEDGED') return download(c, move(job.jobId, 'DOWNLOADING'));
    return undefined;
  }

  async function tick() {
    if (!enabled() || ticking) return;
    ticking = true;
    try {
      const c = ensure();
      const job = activeKaggle();
      if (!job || job.state === 'SUBMITTING') return;
      await follow(c, job);
      account.problem = '';
    } catch (e) { account.problem = redact(String(e && e.message)).slice(0, 200); }
    finally { ticking = false; }
  }
  function startTimer() {
    if (timer || !enabled()) return;
    timer = setInterval(() => { tick().catch(() => {}); }, deps.pollMs || C.LIMITS.pollMs);
    if (timer.unref) timer.unref();
  }
  function stopTimer() { if (timer) clearInterval(timer); timer = null; }

  async function deleteRemote(jobId) {
    requireEnabled();
    const check = () => {
      const job = need(jobId);
      if (job.target !== 'kaggle' || !C.TERMINAL.includes(job.state) || !job.slug || job.remoteDeleted) throw err('ILLEGAL_STATE', 'only a finished Kaggle job that still has its notebook can be deleted');
      return job;
    };
    const job = check();
    const answer = await deps.confirm({ title: 'Delete the Kaggle notebook?', message: 'Delete this notebook from Kaggle? This cannot be undone.', detail: refOf(job) + '\nThe results already downloaded to this computer are kept.' });
    if (!(answer === true || (answer && answer.granted === true))) return { jobId, deleted: false };
    requireEnabled(); check();
    await kaggle(() => cli.remove(refOf(job)));
    ctx.store.patch(jobId, { remoteDeleted: true });
    audit('hostedgpu.job.delete', jobId, {});
    return { jobId, deleted: true };
  }

  /* ---------- running on this PC ---------- */
  function startLocal(jobId) {
    const c = requireEnabled();
    if (local) throw err('JOB_ACTIVE', 'a job is already running on this computer');
    if (!deps.ollama || !deps.getLeases) throw err('RUNTIME_UNAVAILABLE', 'no local model server is configured');
    let job = need(jobId);
    if (job.state !== 'PREPARED') {
      job = savePayload({ jobId: newJobId(), prompts: promptsOf(job), model: job.model, maxOutputTokens: job.maxOutputTokens, minutes: job.minutes, sourceName: job.sourceName });
    }
    const payload = JSON.parse(c.files.readVerified(rel(job.jobId, 'payload.json'), job.inputSha256).toString('utf8'));
    const leases = deps.getLeases();
    job = move(job.jobId, 'RUNNING', { target: 'local', testDouble: deps.ollama.isTestDouble === true, startedAt: c.store.db.now() });
    audit('hostedgpu.job.run', job.jobId, { model: job.model, where: 'local' });
    const ac = new AbortController();
    const mine = { jobId: job.jobId, ac, done: null };
    local = mine;
    const finish = (results, error) => {
      if (local === mine) local = null;
      if (ctx !== c || c.store.get(mine.jobId).state !== 'RUNNING') return;      // closed meanwhile: recovery handles it
      if (results) c.files.atomicWrite(rel(mine.jobId, 'results.json'), JSON.stringify(results));
      if (ac.signal.aborted) move(mine.jobId, 'DISCARDED');
      else if (error) { log(mine.jobId, error); move(mine.jobId, 'FAILED', { error, partial: !!(results && results.answers.length) }); }
      else move(mine.jobId, 'COMPLETED');
    };
    mine.done = runLocal({ ollama: deps.ollama, leases, job, payload, signal: ac.signal, waitMs: deps.leaseWaitMs, onAnswer: (n) => { if (ctx === c) log(mine.jobId, 'answered ' + n + ' of ' + payload.prompts.length); } })
      .then((results) => finish(results, null), (e) => finish(e.results && e.results.answers.length ? e.results : null, redact((e.code || 'ERROR') + ': ' + e.message).slice(0, 300)))
      .catch(() => { if (local === mine) local = null; });
    return { jobId: job.jobId };
  }
  const stopLocal = () => { if (local) local.ac.abort(); };

  return {
    enabled,
    status() {
      const base = { enabled: enabled(), phase: PHASE, signIn: account.signIn, cliVersion: account.cliVersion, owner: account.owner, quota: account.quota, quotaReadAt: account.readAt, problem: account.problem, activeJobId: null, limits: C.LIMITS, models: Object.entries(C.MODELS).map(([key, m]) => ({ key, enabled: m.enabled })) };
      if (base.enabled) { ensure(); const a = activeKaggle(); base.activeJobId = a ? a.jobId : null; }
      return base;
    },
    setEnabled(on) {
      flag.set(on === true);
      if (on !== true) { stopTimer(); stopLocal(); }
      if (on === true) ensure().store.audit.append('user', 'hostedgpu.flag.set', 'flag', 'hostedGpu', { enabled: true });
      else if (ctx) ctx.store.audit.append('user', 'hostedgpu.flag.set', 'flag', 'hostedGpu', { enabled: false });
      if (on === true) startTimer();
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
    tick,
    async runLocal(jobId) { return startLocal(jobId); },
    cancelLocal(jobId) {
      requireEnabled();
      if (!local || local.jobId !== jobId) throw err('ILLEGAL_STATE', 'only a job running on this computer can be cancelled');
      local.ac.abort();
      return { jobId, cancelling: true };
    },
    resolveUnknown(jobId) {
      requireEnabled();
      if (need(jobId).state !== 'SUBMIT_UNKNOWN') throw err('ILLEGAL_STATE', 'only a job whose submission is unclear can be marked failed');
      return { jobId, state: move(jobId, 'FAILED', { error: 'marked failed by the user' }).state };
    },
    deleteRemote,
    async pickCli() {
      requireEnabled();
      const file = await deps.pickExe();
      if (!file) return { cancelled: true, chosen: false };
      requireEnabled();
      if (!/^kaggle(\.exe)?$/i.test(path.basename(file))) throw err('BAD_REQUEST', 'choose the program named kaggle');
      deps.setCliPath(file);
      account.cliVersion = null; account.signIn = 'unknown';
      audit('hostedgpu.cli.chosen', null, {});
      return { chosen: true };
    },
    async exportResults(jobId) {
      const c = requireEnabled();
      const job = need(jobId);
      const file = rel(jobId, 'results.json');
      if (!c.files.exists(file)) throw err('NO_RESULTS', 'this job has no results to export');
      const body = { job, prompts: promptsOf(job), results: JSON.parse(c.files.readText(file)) };
      const target = await deps.pickSavePath(jobId + '.json');
      if (!target) return { saved: false };
      requireEnabled();
      fs.writeFileSync(target, JSON.stringify(body, null, 2));
      audit('hostedgpu.job.export', jobId, {});
      return { saved: true };
    },
    async openOnKaggle(jobId) {
      requireEnabled();
      const job = need(jobId);
      if (job.target !== 'kaggle' || !/^[A-Za-z0-9_-]{1,60}$/.test(job.owner || '') || !/^codesovereign-job-[0-9a-f]{8}$/.test(job.slug || '') || job.remoteDeleted) throw err('ILLEGAL_STATE', 'this job has no Kaggle notebook to open');
      await deps.openExternal('https://www.kaggle.com/code/' + job.owner + '/' + job.slug);
      return { opened: true };
    },
    results(jobId) {
      const c = requireEnabled();
      const job = need(jobId);
      const file = rel(jobId, 'results.json');
      return { jobId, partial: job.partial, results: c.files.exists(file) ? JSON.parse(c.files.readText(file)) : null };
    },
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
      start() { if (enabled()) { ensure(); startTimer(); } },
      stop() { stopTimer(); stopLocal(); },
      waitLocal: () => (local ? local.done : Promise.resolve()),
      close() { stopTimer(); stopLocal(); local = null; if (ctx) { ctx.store.close(); ctx = null; } }
    }
  };
}

module.exports = { createHostedGpu, PHASE };

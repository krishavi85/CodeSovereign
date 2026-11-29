'use strict';
/* Sovereign Autonomous Learning Engine, SALE-1 controller (main process): source registry, approvals, egress consent, the collector,
 * the persistent weekly schedule. It shares Model Studio's registry, audit chain, artifact store and fail-closed approval dialog.
 * SALE-2 adds provenance validation (knowledge.js): documents leave QUARANTINE only through the deterministic pipeline; nothing is embedded, summarised or given to any agent.
 * Nothing runs while the flag is off, and no network request is ever made until the user has approved BOTH the egress switch and a
 * specific source. */
const crypto = require('crypto');
const sources = require('./sources');
const schedule = require('./schedule');
const { createFetcher } = require('./fetcher');
const { createCollector } = require('./collector');
const { createKnowledge } = require('./knowledge');

const FLAG_ENV = 'CODESOVEREIGN_LEARNING';
const rid = (p) => p + '_' + crypto.randomBytes(8).toString('hex');
const err = (code, msg) => { const e = new Error(msg); e.code = code; return e; };
const DEFAULT_SCHEDULE = { enabled: false, paused: false, cron: '0 9 * * 0', timezone: 'America/Paramaribo', missedRun: 'once_on_next_start', overlapPolicy: 'skip_if_active', lookbackDays: 7, maxRuntimeMinutes: 120, maxNewDocuments: 120, maxDownloadMegabytes: 100, autoFineTune: false, autoDeployModel: false, validateAfterSync: false, publishAfterValidate: false };

function createLearning(deps) {
  const flag = deps.flag || { get: () => false, set() {} };
  const env = deps.env || process.env;
  const clock = deps.clock || Date.now;
  const testMode = deps.testMode === true;
  let ctx = null; let active = null;                     // { jobId, cancel, promise }
  let timer = null;

  const enabled = () => flag.get() === true || env[FLAG_ENV] === '1';
  const iso = () => new Date(clock()).toISOString();
  const setting = (k, d) => { const r = ctx.db.get('SELECT value_json FROM learning_settings WHERE key = ?', k); if (!r) return d; try { return JSON.parse(r.value_json); } catch (_) { return d; } };
  const save = (k, v) => ctx.db.run('INSERT INTO learning_settings(key, value_json, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at', k, JSON.stringify(v), iso());

  function ensure() {
    if (ctx) return ctx;
    const base = deps.modelStudio.internal.ensure();
    const fetcher = createFetcher({ resolver: deps.resolver, testMode, allowLoopback: testMode, tls: deps.tls, now: clock });
    ctx = { db: base.db, audit: base.audit, store: base.store, approvals: base.approvals, fetcher };
    ctx.knowledge = createKnowledge({ db: ctx.db, audit: ctx.audit, store: ctx.store, clock, hooks: deps.knowledgeHooks });
    ctx.collector = createCollector({ db: ctx.db, audit: ctx.audit, store: ctx.store, fetcher, clock, testMode });
    // jobs that were running when the application last stopped did not finish: keep their results, mark them, never resume them silently
    for (const j of ctx.db.all("SELECT job_id, stats_json FROM fetch_jobs WHERE status IN ('queued','running')")) {
      ctx.db.run("UPDATE fetch_jobs SET status = 'failed', ended_at = ?, refusal_code = 'APP_RESTART' WHERE job_id = ?", iso(), j.job_id);
      ctx.db.run('INSERT INTO learning_events(ts, job_id, kind, detail_json) VALUES (?,?,?,?)', iso(), j.job_id, 'job.recovered', JSON.stringify({ note: 'the application stopped during this job; partial results were kept' }));
    }
    return ctx;
  }
  const need = () => { if (!enabled()) throw err('LEARNING_DISABLED', 'the learning engine is turned off'); return ensure(); };

  const view = (r) => ({ source_id: r.source_id, name: r.name, topic: r.topic, kind: r.kind, host: r.host, urls: JSON.parse(r.urls_json), url_prefix: r.url_prefix, license: { id: r.license_id, termsUrl: r.license_terms_url }, permissions: JSON.parse(r.permissions_json), limits: JSON.parse(r.limits_json), status: r.status, approved_at: r.approved_at });
  const normOf = (r) => ({ name: r.name, topic: r.topic, kind: r.kind, host: r.host, urls: JSON.parse(r.urls_json), urlPrefix: r.url_prefix, license: { id: r.license_id, termsUrl: r.license_terms_url }, permissions: JSON.parse(r.permissions_json), limits: JSON.parse(r.limits_json) });

  /* ---------- sources ---------- */
  function proposeSource(req) {
    const c = need(); const n = sources.normalize(req, { testMode }); const hash = sources.hashOf(n);
    const dup = c.db.get("SELECT source_id FROM learning_sources WHERE params_hash = ? AND status != 'revoked'", hash);
    if (dup) return { proposalId: dup.source_id };
    const id = 'lsrc_' + crypto.randomBytes(8).toString('hex');
    c.db.run('INSERT INTO learning_sources(source_id, name, topic, kind, host, urls_json, url_prefix, license_id, license_terms_url, permissions_json, limits_json, status, params_hash, proposed_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, n.name, n.topic, n.kind, n.host, JSON.stringify(n.urls), n.urlPrefix, n.license.id, n.license.termsUrl, JSON.stringify(n.permissions), JSON.stringify(n.limits), 'proposed', hash, iso(), iso());
    c.audit.append('user', 'learning.source.propose', 'source', id, { host: n.host, topic: n.topic, license: n.license.id });
    return { proposalId: id };
  }
  async function approveSource(sourceId, decision) {
    const c = need(); const r = c.db.get('SELECT * FROM learning_sources WHERE source_id = ?', sourceId);
    if (!r) throw err('NO_SUCH_SOURCE', 'unknown source');
    if (r.status !== 'proposed') throw err('ILLEGAL_STATE', 'only a proposed source can be approved (this one is ' + r.status + ')');
    const n = normOf(r);
    const params = { purpose: 'learning_source', sourceId, paramsHash: r.params_hash, summaries: { learning_source: sources.summary(n) } };
    const p = c.approvals.prepare(params, ['learning_source']);
    const d = await c.approvals.decide(p.paramsHash, decision);
    if (d.decided !== 'granted') return { decided: d.decided, status: r.status, outcome: d.outcome || null };
    c.db.tx(() => { c.approvals.consume(p.paramsHash, ['learning_source'], sourceId); c.db.run("UPDATE learning_sources SET status = 'approved', approved_at = ?, updated_at = ? WHERE source_id = ?", iso(), iso(), sourceId); c.audit.append('user', 'learning.source.approve', 'source', sourceId, { host: r.host, license: r.license_id, params: r.params_hash.slice(0, 16) }); });
    return { decided: 'granted', status: 'approved', outcome: d.outcome || 'approved' };
  }
  function setSourceState(sourceId, action) {
    const c = need(); const r = c.db.get('SELECT status FROM learning_sources WHERE source_id = ?', sourceId);
    if (!r) throw err('NO_SUCH_SOURCE', 'unknown source');
    const to = action === 'pause' && r.status === 'approved' ? 'paused' : action === 'resume' && r.status === 'paused' ? 'approved' : action === 'revoke' && r.status !== 'revoked' ? 'revoked' : null;
    if (!to) throw err('ILLEGAL_STATE', 'cannot ' + action + ' a ' + r.status + ' source');
    c.db.run('UPDATE learning_sources SET status = ?, updated_at = ? WHERE source_id = ?', to, iso(), sourceId);
    c.audit.append('user', 'learning.source.' + action, 'source', sourceId, {});
    return { status: to };
  }
  const listSources = () => ({ sources: need().db.all('SELECT * FROM learning_sources ORDER BY proposed_at DESC LIMIT 200').map(view) });

  /* ---------- egress: the first network access needs its own, explicit, native approval ---------- */
  const egressState = () => { const e = setting('egress', null); return { granted: !!(e && e.granted), at: e && e.at || null }; };
  async function setEgress(decision) {
    const c = need();
    if (decision === 'revoked' || decision === 'denied') { save('egress', { granted: false, at: iso() }); c.audit.append('user', 'learning.egress.' + decision, 'setting', 'egress', {}); return Object.assign({ decided: decision }, egressState()); }
    const params = { purpose: 'learning_egress', summaries: { learning_egress: 'Allow CodeSovereign to contact the websites of the sources you have approved (and only those), to download documentation. Requests carry no personal data, no cookies and no project content. Nothing downloaded is executed. You can revoke this at any time.' } };
    const p = c.approvals.prepare(params, ['learning_egress']);
    const d = await c.approvals.decide(p.paramsHash, 'granted');
    if (d.decided !== 'granted') return { decided: d.decided, granted: egressState().granted, outcome: d.outcome || null };
    c.approvals.consume(p.paramsHash, ['learning_egress'], 'egress');
    save('egress', { granted: true, at: iso(), approval: p.paramsHash.slice(0, 16) }); c.audit.append('user', 'learning.egress.granted', 'setting', 'egress', { approval: p.paramsHash.slice(0, 16) });
    return { decided: 'granted', granted: true, outcome: d.outcome || 'approved' };
  }

  /* ---------- jobs ---------- */
  const budgetOf = (cfg) => ({ maxDocs: cfg.maxNewDocuments, maxBytes: cfg.maxDownloadMegabytes * 1048576, maxRuntimeMs: cfg.maxRuntimeMinutes * 60000 });
  function startJob(trigger, scope, scheduledFor) {
    const c = ensure(); const cfg = Object.assign({}, DEFAULT_SCHEDULE, setting('schedule', {}));
    const jobId = rid('fjob'); const created = iso();
    const refuse = (code) => { c.db.run("INSERT INTO fetch_jobs(job_id, trigger_kind, scheduled_for, scope_json, status, refusal_code, created_at, ended_at) VALUES (?,?,?,?,?,?,?,?)", jobId, trigger, scheduledFor || null, JSON.stringify(scope || {}), 'refused', code, created, created); c.audit.append('system', 'learning.job.refused', 'job', jobId, { code, trigger }); return { jobId, status: 'refused', code }; };
    if (active) throw err('JOB_ACTIVE', 'a learning job is already running');
    if (!egressState().granted) return refuse('EGRESS_NOT_APPROVED');
    let rows = c.db.all("SELECT * FROM learning_sources WHERE status = 'approved'");
    if (scope && scope.sourceIds && scope.sourceIds.length) rows = rows.filter((r) => scope.sourceIds.includes(r.source_id));
    if (scope && scope.topics && scope.topics.length) rows = rows.filter((r) => scope.topics.includes(r.topic));
    if (!rows.length) return refuse('NO_APPROVED_SOURCES');
    try { c.db.run("INSERT INTO fetch_jobs(job_id, trigger_kind, scheduled_for, scope_json, status, started_at, created_at) VALUES (?,?,?,?,?,?,?)", jobId, trigger, scheduledFor || null, JSON.stringify(scope || {}), 'running', created, created); }
    catch (e) { if (/UNIQUE/i.test(e.message)) return { jobId: null, status: 'already_ran', code: 'SLOT_ALREADY_RAN' }; throw e; }
    c.audit.append('system', 'learning.job.start', 'job', jobId, { trigger, sources: rows.length });
    const job = { id: jobId, scopeSources: rows, budget: budgetOf(cfg), cancel: { value: false }, stats: {} };
    const a = { jobId, cancel: job.cancel };
    a.promise = (async () => {
      let status = 'completed'; let stats = {};
      try { stats = await c.collector.run(job); if (job.cancel.value) status = 'cancelled'; else if (['blocked', 'error', 'timeout', 'http_error', 'bad_content_type', 'too_large', 'rate_limited', 'bad_feed'].some((k) => stats[k])) status = 'partial'; }
      catch (e) { status = 'failed'; stats = Object.assign(job.stats || {}, { error: String(e && e.message || e).slice(0, 200) }); }
      // optional follow-on steps (both OFF by default): validate what was collected, and publish if something new was accepted. No network, no model.
      try {
        const cfgNow = Object.assign({}, DEFAULT_SCHEDULE, setting('schedule', {}));
        if (status !== 'cancelled' && status !== 'failed' && cfgNow.validateAfterSync && (stats.documents || 0) > 0) {
          const v = c.knowledge.validatePending(500); stats.pipeline = v;
          if (cfgNow.publishAfterValidate && (v.accepted || 0) > 0) { const pub = c.knowledge.publish(); stats.published = { status: pub.status, version: pub.version || null }; }
        }
      } catch (e) { stats.pipeline_error = String(e && e.message || e).slice(0, 160); }
      // the application may have shut down (database closed) while the job was running: that must never become an unhandled rejection;
      // the job stays "running" in the registry and is marked as interrupted by the recovery at the next start
      try {
        c.db.run('UPDATE fetch_jobs SET status = ?, ended_at = ?, stats_json = ? WHERE job_id = ?', status, iso(), JSON.stringify(stats), jobId);
        c.audit.append('system', 'learning.job.end', 'job', jobId, { status, documents: stats.documents || 0 });
      } catch (_) { /* database closed during shutdown */ }
      if (active === a) active = null;
      return { status, stats };
    })();
    active = a;
    return { jobId, status: 'running' };
  }
  function startSync(scope) { need(); return startJob('manual', scope || {}, null); }
  function retrySource(sourceId) { need(); return startJob('retry', { sourceIds: [sourceId] }, null); }
  function cancelSync(jobId) { need(); if (!active || active.jobId !== jobId) throw err('NO_ACTIVE_JOB', 'that job is not running'); active.cancel.value = true; return { jobId, cancelling: true }; }

  /* ---------- schedule ---------- */
  const scheduleView = () => { const cfg = Object.assign({}, DEFAULT_SCHEDULE, setting('schedule', {})); const st = setting('schedule_state', { lastConsidered: null }); let next = null, last = null; try { const n = schedule.nextSlot(cfg.cron, cfg.timezone, clock()); next = n && n.toISOString(); const l = schedule.lastSlot(cfg.cron, cfg.timezone, clock(), 40 * 86400000); last = l && l.toISOString(); } catch (_) { /* invalid stored value */ } return Object.assign({}, cfg, { nextRunAt: next, lastSlot: last, lastConsidered: st.lastConsidered }); };
  function setSchedule(patch) {
    const c = need(); const cur = Object.assign({}, DEFAULT_SCHEDULE, setting('schedule', {})); const cfg = Object.assign({}, cur, patch);
    try { schedule.parseCron(cfg.cron); } catch (e) { throw err('BAD_REQUEST', e.message); }
    if (!schedule.validTimeZone(cfg.timezone)) throw err('BAD_REQUEST', 'unknown time zone');
    if (cfg.autoFineTune !== false || cfg.autoDeployModel !== false) throw err('BAD_REQUEST', 'automatic fine-tuning and deployment are not available');
    save('schedule', cfg);
    if (cfg.enabled && !setting('schedule_state', { lastConsidered: null }).lastConsidered) { const d = schedule.decide({ now: clock(), cfg, state: null, active: false }); save('schedule_state', d.state); }     // first enable: nothing is "missed"
    c.audit.append('user', 'learning.schedule.set', 'setting', 'schedule', { enabled: cfg.enabled, paused: cfg.paused, cron: cfg.cron, timezone: cfg.timezone });
    return scheduleView();
  }
  // called by a timer (and once at start): the whole restart-safe decision lives in schedule.decide()
  function tick() {
    if (!enabled()) return { action: 'disabled' };
    const c = ensure(); const cfg = Object.assign({}, DEFAULT_SCHEDULE, setting('schedule', {}));
    const d = schedule.decide({ now: clock(), cfg, state: setting('schedule_state', { lastConsidered: null }), active: !!active });
    save('schedule_state', d.state);
    if (d.action === 'skip_overlap') { c.db.run('INSERT INTO learning_events(ts, kind, detail_json) VALUES (?,?,?)', iso(), 'schedule.skipped_overlap', JSON.stringify({ slot: d.slot })); c.audit.append('system', 'learning.schedule.skipped_overlap', 'setting', 'schedule', { slot: d.slot }); return { action: 'skip_overlap', slot: d.slot }; }
    if (d.action !== 'run') return { action: 'none' };
    const r = startJob(d.trigger, {}, d.slot);
    return Object.assign({ action: 'run', trigger: d.trigger, slot: d.slot }, r);
  }
  function startTimer(ms) { if (timer) return; timer = setInterval(() => { try { tick(); } catch (_) { /* logged by the audit trail where relevant */ } }, ms || 60000); if (timer.unref) timer.unref(); }
  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }

  /* ---------- SALE-2: provenance, validation, claims, publication (no network, no model) ---------- */
  const validate = (req) => ({ result: need() && ctx.knowledge.validatePending(req && req.limit) });
  async function reviewDocument(documentId, decision) {
    const c = need(); const sum = c.knowledge.reviewSummary(documentId);
    const params = { purpose: 'learning_review', documentId, summaries: { learning_review: 'A downloaded page was held back because it contains text that tries to instruct an AI (' + sum.findings.join(', ') + '). Page: ' + sum.url + '. Accepting lets its text become reference material; it still never gives any instruction authority. Declining rejects it.' } };
    const p = c.approvals.prepare(params, ['learning_review']);
    const d = await c.approvals.decide(p.paramsHash, decision === 'denied' ? 'denied' : 'granted');
    if (d.decided === 'denied') { const r = c.knowledge.decideReview(documentId, false); return { decided: 'denied', status: r.status }; }
    if (d.decided !== 'granted') return { decided: d.decided, status: 'PENDING', outcome: d.outcome || null };
    c.approvals.consume(p.paramsHash, ['learning_review'], documentId);
    const r = c.knowledge.decideReview(documentId, true);
    return { decided: 'granted', status: r.status, outcome: d.outcome || 'approved' };
  }
  async function setSourceAuthority(sourceId, rank) {
    const c = need(); const s = c.db.get('SELECT name, host, status FROM learning_sources WHERE source_id = ?', sourceId); if (!s) throw err('NO_SUCH_SOURCE', 'unknown source');
    if (rank === 'secondary') { c.knowledge.setAuthority(sourceId, 'secondary'); c.audit.append('user', 'learning.authority.secondary', 'source', sourceId, {}); return { decided: 'granted', rank }; }
    const params = { purpose: 'learning_authority', sourceId, rank, summaries: { learning_authority: 'Treat ' + s.host + ' (' + s.name + ') as a PRIMARY source (for example the project that publishes the software itself). When it disagrees with a secondary source, it wins. Only choose this for the official publisher.' } };
    const p = c.approvals.prepare(params, ['learning_authority']);
    const d = await c.approvals.decide(p.paramsHash, 'granted');
    if (d.decided !== 'granted') return { decided: d.decided, rank: 'secondary', outcome: d.outcome || null };
    c.approvals.consume(p.paramsHash, ['learning_authority'], sourceId); c.knowledge.setAuthority(sourceId, 'primary'); c.audit.append('user', 'learning.authority.primary', 'source', sourceId, {});
    return { decided: 'granted', rank: 'primary', outcome: d.outcome || 'approved' };
  }
  const publish = () => need() && ctx.knowledge.publish();
  const rollback = () => need() && ctx.knowledge.rollback();
  const knowledge = () => ({ knowledge: need() && ctx.knowledge.overview() });
  const search = (req) => need() && ctx.knowledge.search(req.query, req.limit);
  const claims = (req) => need() && ctx.knowledge.listClaims(req);
  const document = (id) => need() && ctx.knowledge.documentDetail(id);

  /* ---------- reading ---------- */
  const jobView = (j) => ({ job_id: j.job_id, trigger: j.trigger_kind, scheduled_for: j.scheduled_for, status: j.status, refusal_code: j.refusal_code, started_at: j.started_at, ended_at: j.ended_at, stats: JSON.parse(j.stats_json || '{}') });
  const listJobs = () => ({ jobs: need().db.all('SELECT * FROM fetch_jobs ORDER BY created_at DESC LIMIT 100').map(jobView) });
  function getJob(jobId) {
    const c = need(); const j = c.db.get('SELECT * FROM fetch_jobs WHERE job_id = ?', jobId); if (!j) throw err('NO_SUCH_JOB', 'unknown job');
    return { job: Object.assign(jobView(j), { results: c.db.all('SELECT url, outcome, code, http_status, content_type, bytes, content_sha256, document_id, fetched_at FROM fetch_results WHERE job_id = ? ORDER BY result_id LIMIT 300', jobId), events: c.db.all('SELECT ts, kind, detail_json FROM learning_events WHERE job_id = ? ORDER BY event_id LIMIT 100', jobId).map((e) => ({ ts: e.ts, kind: e.kind, detail: JSON.parse(e.detail_json) })) }) };
  }
  const listDocuments = (req) => ({ documents: need().db.all('SELECT document_id, source_id, topic, canonical_url, content_sha256, content_type, bytes, retrieved_at, license_id, status FROM documents ' + (req && req.sourceId ? 'WHERE source_id = ? ' : '') + 'ORDER BY retrieved_at DESC LIMIT ' + Math.max(1, Math.min(500, (req && req.limit) | 0 || 100)), ...(req && req.sourceId ? [req.sourceId] : [])) });
  const status = () => { const on = enabled(); return { enabled: on, phase: 'SALE-4: collection, provenance validation, versioned snapshots, citations (Learning Center); nothing is embedded, summarised or given to any agent', egress: on && ctx ? egressState() : { granted: false, at: null }, activeJob: active ? active.jobId : null, documentsQuarantined: on && ctx ? ctx.db.get("SELECT COUNT(*) n FROM documents WHERE status = 'QUARANTINED'").n : 0 }; };
  function setEnabled(on) { flag.set(on === true); if (on === true) { ensure().audit.append('user', 'learning.flag.set', 'flag', 'learning', { enabled: true }); if (deps.timers) startTimer(); } else { stopTimer(); if (ctx) ctx.audit.append('user', 'learning.flag.set', 'flag', 'learning', { enabled: false }); } return { enabled: enabled() }; }

  return {
    enabled, status, setEnabled, schedule: () => { need(); return { schedule: scheduleView() }; }, setSchedule: (p) => ({ schedule: setSchedule(p) }),
    sources: listSources, proposeSource, approveSource, setSourceState, setEgress, startSync, retrySource, cancelSync, jobs: listJobs, job: getJob, documents: listDocuments,
    validate, reviewDocument, setSourceAuthority, publish, rollback, knowledge, search, claims, document,
    internal: { ensure, tick, startTimer, stopTimer, awaitJob: (id) => (active && active.jobId === id ? active.promise : Promise.resolve(null)), active: () => (active ? active.jobId : null), abandon: () => { stopTimer(); if (active) { active.cancel.value = true; } }, DEFAULT_SCHEDULE }
  };
}

module.exports = { createLearning, DEFAULT_SCHEDULE, FLAG_ENV };

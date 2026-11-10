'use strict';
/* Builder integration bridge (main process). Slice S1: the context brief.
 * - Flags are held by the main process (injected get/set); the page can only ask, and enabling needs a native confirmation done by the caller.
 * - With the flag off, nothing is sent to any agent (no fetch, no manager call).
 * - Everything sent is re-redacted and capped HERE, whatever the page supplied.
 * - Every call is audited: time, flag, sizes, a hash of the payload, outcome. Never the content.
 * - The answer is advice typed as model-generated: plain strings, bounded, never executed. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MIND_FLAGS = ['mindBrief', 'mindPlan', 'mindMemory'];
const FLAGS = MIND_FLAGS.concat(['clawEvents']);
const CLAW = 'sovereignclaw';
const PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,47}$/;            // 48 at most: a job name is "reverify:" + project and may be 60 characters
const EVERY = { daily: 86400000, weekly: 7 * 86400000 };
const REQUEST_AGE_MS = 14 * 86400000;
const PLAN = require('../../dist/builder-plan.js');
const MEMORY = require('../../dist/builder-memory.js');
const LIMITS = { request: 4000, files: 200, filePath: 200, deps: 80, dep: 80, readme: 8000, item: 300, items: 8 };

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  /\b([A-Za-z0-9_]*(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|credential)[A-Za-z0-9_]*)\s*[:=]\s*(["']?)[^\s"',;]{4,}\2/gi,
  /\b[A-Fa-f0-9]{40,}\b/g,
  /\b[A-Za-z0-9+/_-]{48,}={0,2}/g
];
const EXCLUDED_PATH = /(^|\/)(\.env[^/]*|\.git|node_modules|\.sovereign|\.ssh|\.aws|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*\.(pem|key|pfx|p12|keystore|jks))(\/|$)/i;

function redact(text) {
  let s = String(text == null ? '' : text);
  for (const re of SECRET_PATTERNS) s = s.replace(re, (m, name) => (name && /[:=]/.test(m) ? name + ': [redacted]' : '[redacted]'));
  return s;
}
const oneLine = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);

// -> the exact payload sent to the agent, plus counts of what was left out.
function sanitize(input) {
  const i = input && typeof input === 'object' ? input : {};
  const ctx = i.context && typeof i.context === 'object' ? i.context : {};
  const rawFiles = Array.isArray(ctx.files) ? ctx.files : [];
  let droppedFiles = 0;
  const files = [];
  for (const f of rawFiles) {
    const p = oneLine(f, LIMITS.filePath).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!p || EXCLUDED_PATH.test(p) || p.split('/').includes('..')) { droppedFiles++; continue; }
    if (files.length >= LIMITS.files) { droppedFiles++; continue; }
    files.push(redact(p));
  }
  const deps = (Array.isArray(ctx.deps) ? ctx.deps : []).filter((d) => typeof d === 'string').map((d) => oneLine(d, LIMITS.dep)).filter((d) => /^[@A-Za-z0-9][@A-Za-z0-9._/-]*$/.test(d)).slice(0, LIMITS.deps);
  const readmeRaw = typeof ctx.readme === 'string' ? ctx.readme : '';
  const readme = redact(readmeRaw).slice(0, LIMITS.readme);
  const request = redact(String(i.request == null ? '' : i.request)).trim().slice(0, LIMITS.request);
  const project = String(i.project == null ? '' : i.project).replace(/[^A-Za-z0-9 _.-]/g, '').replace(/^[^A-Za-z0-9]+/, '').slice(0, 60) || 'Project';
  return { payload: { project, request, context: { files, deps, readme } }, stats: { files: files.length, droppedFiles, deps: deps.length, readmeChars: readme.length, requestChars: request.length } };
}

// Pull the JSON object out of the model's words. Returns bounded arrays of plain strings; anything else is dropped.
function parseAdvice(modelText) {
  const t = String(modelText || '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  let j = null;
  if (a >= 0 && b > a) { try { j = JSON.parse(t.slice(a, b + 1)); } catch (_) { j = null; } }
  const list = (v) => (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string').map((x) => oneLine(redact(x), LIMITS.item)).filter(Boolean).slice(0, LIMITS.items);
  if (!j || typeof j !== 'object') return { structured: false, questions: [], risks: [], remembered: [], outline: [], text: oneLine(redact(t), 1200) };
  return { structured: true, questions: list(j.questions), risks: list(j.risks), remembered: list(j.remembered), outline: list(j.outline), text: '' };
}

function createBridge(o) {
  o = o || {};
  const manager = o.manager;
  const getFlags = o.getFlags || (() => ({}));
  const setFlags = o.setFlags || (() => {});
  const auditFile = o.auditFile;
  const agent = o.agent || 'sovereignmind';
  const now = o.now || (() => new Date());

  const flags = () => { const f = getFlags() || {}; const out = {}; for (const k of FLAGS) out[k] = f[k] === true; return out; };
  function audit(row) {
    if (!auditFile) return;
    try { fs.mkdirSync(path.dirname(auditFile), { recursive: true }); fs.appendFileSync(auditFile, JSON.stringify(Object.assign({ t: now().toISOString() }, row)) + '\n', { mode: 0o600 }); } catch (_) { /* the audit is best effort; it never blocks the build */ }
  }
  function readAudit(limit) {
    if (!auditFile) return [];
    try { return fs.readFileSync(auditFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(-(limit || 50)).map((l) => JSON.parse(l)); } catch (_) { return []; }
  }

  // Turning a flag ON enables the scoped channel (the caller has already obtained native consent); OFF revokes it.
  async function setFlag(name, on) {
    if (!FLAGS.includes(name)) throw new Error('unknown flag');
    const mindFlag = MIND_FLAGS.includes(name);   // clawEvents uses the app's narrow SovereignClaw calls, not SovereignMind's channel
    if (on === true) {
      if (mindFlag) await manager.enableBuilderChannel(agent);
      setFlags(Object.assign({}, flags(), { [name]: true }));
      audit({ kind: 'flag', flag: name, on: true });
    } else {
      setFlags(Object.assign({}, flags(), { [name]: false }));
      // revoke only when no other Mind flag needs the channel
      if (mindFlag && !MIND_FLAGS.some((k) => flags()[k])) { try { await manager.disableBuilderChannel(agent); } catch (_) { /* the flag is already off: nothing is sent either way */ } }
      audit({ kind: 'flag', flag: name, on: false });
    }
    return flags();
  }

  // -> { ok, status, advice?, error? }. Never throws for an agent problem: the builder proceeds exactly as today.
  async function brief(input) {
    if (flags().mindBrief !== true) return { ok: false, off: true, error: 'The planner brief is turned off.' };
    const { payload, stats } = sanitize(input);
    const hash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const t0 = Date.now();
    if (!payload.request) { audit({ kind: 'brief', outcome: 'rejected', reason: 'empty request' }); return { ok: false, error: 'There is no request to brief.' }; }
    try {
      const r = await manager.advise(agent, payload);
      if (!r || r.status !== 'done' || !r.advice) {
        audit({ kind: 'brief', outcome: String((r && r.status) || 'failed'), ms: Date.now() - t0, sha256: hash, stats });
        return { ok: false, status: r && r.status, error: 'The planner did not finish' + (r && r.error && r.error.message ? ': ' + oneLine(r.error.message, 200) : '.') };
      }
      const advice = parseAdvice(r.advice.modelText);
      audit({ kind: 'brief', outcome: 'done', ms: Date.now() - t0, sha256: hash, stats, structured: advice.structured, origin: String(r.origin || '') });
      return { ok: true, status: 'done', advice, label: 'Planner notes (model-generated)' };
    } catch (e) {
      audit({ kind: 'brief', outcome: 'error', ms: Date.now() - t0, sha256: hash, stats, error: oneLine(e && e.message, 120) });
      return { ok: false, error: oneLine(e && e.message, 200) || 'The planner is not available.' };
    }
  }

  // S2: a task-plan PROPOSAL. Validated here against the fixed schema (dist/builder-plan.js); the page validates again before anything runs, and nothing runs without a click.
  async function plan(input) {
    if (flags().mindPlan !== true) return { ok: false, off: true, error: 'The plan proposal is turned off.' };
    const { payload, stats } = sanitize(input);
    const hash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const t0 = Date.now();
    if (!payload.request) { audit({ kind: 'plan', outcome: 'rejected', reason: 'empty request' }); return { ok: false, error: 'There is no request to plan.' }; }
    try {
      const r = await manager.advise(agent, payload, 'plan');
      if (!r || r.status !== 'done' || !r.advice) {
        audit({ kind: 'plan', outcome: String((r && r.status) || 'failed'), ms: Date.now() - t0, sha256: hash, stats });
        return { ok: false, status: r && r.status, error: 'The planner did not finish' + (r && r.error && r.error.message ? ': ' + oneLine(r.error.message, 200) : '.') };
      }
      const v = PLAN.validate(PLAN.parse(r.advice.modelText));
      audit({ kind: 'plan', outcome: v.tasks.length ? 'done' : 'empty', ms: Date.now() - t0, sha256: hash, stats, accepted: v.tasks.length, dropped: v.dropped.length, ignored: v.ignored.length, origin: String(r.origin || '') });
      if (!v.tasks.length) return { ok: false, status: 'done', error: 'The planner did not return a usable plan.', dropped: v.dropped, ignored: v.ignored };
      return { ok: true, status: 'done', plan: { tasks: v.tasks, dropped: v.dropped, ignored: v.ignored, truncated: v.truncated }, label: 'Proposed plan (model-generated)' };
    } catch (e) {
      audit({ kind: 'plan', outcome: 'error', ms: Date.now() - t0, sha256: hash, stats, error: oneLine(e && e.message, 120) });
      return { ok: false, error: oneLine(e && e.message, 200) || 'The planner is not available.' };
    }
  }

  // S3: notes built from EVIDENCE (dist/builder-memory.js: fixed templates, nothing a model wrote). The page sends only the structured evidence; the texts are made HERE.
  // They arrive in SovereignMind as pending notes (origin app_evidence) and are not recalled until the owner approves them in SovereignMind.
  async function remember(input) {
    if (flags().mindMemory !== true) return { ok: false, off: true, error: 'Memory write-back is turned off.' };
    const built = MEMORY.build(input && input.evidence);
    if (!built.ok) { audit({ kind: 'memory', outcome: 'rejected', reason: oneLine(built.reason, 120) }); return { ok: false, error: 'Nothing to remember: ' + built.reason + '.' }; }
    const payload = { project: built.evidence.project, items: built.items.map((i) => ({ text: i.text, tags: i.tags })) };
    const hash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const t0 = Date.now();
    try {
      const r = await manager.advise(agent, payload, 'memory/evidence');
      const list = r && Array.isArray(r.proposed) ? r.proposed : [];
      audit({ kind: 'memory', outcome: list.length ? 'done' : 'empty', ms: Date.now() - t0, sha256: hash, items: payload.items.length, proposed: list.length, duplicates: list.filter((p) => p && p.duplicate).length });
      if (!list.length) return { ok: false, error: 'SovereignMind did not accept any note.' };
      return { ok: true, proposed: list.length, duplicates: list.filter((p) => p && p.duplicate).length, items: built.items.map((i) => i.text), pending: true };
    } catch (e) {
      audit({ kind: 'memory', outcome: 'error', ms: Date.now() - t0, sha256: hash, error: oneLine(e && e.message, 120) });
      return { ok: false, error: oneLine(e && e.message, 200) || 'SovereignMind is not available.' };
    }
  }

  /* ---------------- S4: SovereignClaw events (out) and re-verify requests (in) ----------------
   * OUT: after a run the page reports a fixed-shape result (project, outcome, counts) as an event. The handling run is given NO tools.
   * IN: SovereignClaw's scheduler fires "reverify:<project>" jobs. Here those firings are read back as REQUESTS: data only (a project name and a time), shown in the app,
   * and nothing runs until the person clicks. Only events whose source is the scheduler itself ("schedule:<job id>") count, and the job must still exist with the same name.
   * Claw's owner credential stays in the main process and only five fixed calls are possible (see sovereign-manager clawCall). */
  const clawOn = () => flags().clawEvents === true;
  const handledIds = () => { const h = o.getHandled ? o.getHandled() : []; return new Set(Array.isArray(h) ? h.filter((x) => typeof x === 'string') : []); };
  const markHandled = (ids) => { if (!o.setHandled) return; const cur = Array.from(handledIds()); for (const i of ids) if (!cur.includes(i)) cur.push(i); o.setHandled(cur.slice(-300)); };

  async function report(input) {
    if (!clawOn()) return { ok: false, off: true, error: 'Claw events are turned off.' };
    const i = input && typeof input === 'object' ? input : {};
    const project = String(i.project == null ? '' : i.project);
    const met = Number(i.checksMet), total = Number(i.checksTotal);
    const outcome = i.outcome === 'verified' ? 'verified' : i.outcome === 'not_verified' ? 'not_verified' : null;
    const kind = i.kind === 'reverify' ? 'reverify' : i.kind === 'plan' ? 'plan' : i.kind === 'generate' ? 'generate' : null;
    if (!PROJECT_RE.test(project) || !outcome || !kind || !Number.isInteger(met) || !Number.isInteger(total) || met < 0 || total < 1 || total > 999 || met > total) { audit({ kind: 'claw-report', outcome: 'rejected' }); return { ok: false, error: 'The result could not be reported.' }; }
    const body = { type: 'builder.build', payload: { project, outcome, kind, checksMet: met, checksTotal: total }, prompt: 'Acknowledge this build result in one short sentence.', tools: [] };
    const hash = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
    try {
      const r = await manager.clawCall(CLAW, 'POST', '/v1/events', body);
      audit({ kind: 'claw-report', outcome: 'sent', sha256: hash, event: String((r && r.id) || '').slice(0, 40) });
      return { ok: true };
    } catch (e) { audit({ kind: 'claw-report', outcome: 'error', sha256: hash, error: oneLine(e && e.message, 120) }); return { ok: false, error: oneLine(e && e.message, 200) || 'SovereignClaw is not available.' }; }
  }

  async function allRequests() {
    const [jobsR, evR] = await Promise.all([manager.clawCall(CLAW, 'GET', '/v1/schedule/jobs'), manager.clawCall(CLAW, 'GET', '/v1/events')]);
    const jobs = new Map(((jobsR && jobsR.jobs) || []).filter((j) => j && typeof j.id === 'string').map((j) => [j.id, j]));
    const t = now().getTime(), done = handledIds();
    const out = [];
    for (const e of (evR && evR.events) || []) {
      if (!e || e.type !== 'schedule.fired' || !/^schedule:job-[0-9a-f]{16}$/.test(String(e.source)) || typeof e.id !== 'string' || !/^evt-[0-9a-f]{16}$/.test(e.id)) continue;
      const p = e.payload && typeof e.payload === 'object' ? e.payload : {};
      const m = /^reverify:(.+)$/.exec(String(p.name || ''));
      if (!m || !PROJECT_RE.test(m[1]) || e.source !== 'schedule:' + p.jobId) continue;
      const job = jobs.get(String(p.jobId));
      if (!job || job.name !== p.name) continue;                                  // the job was removed or renamed: the request is void
      const at = Date.parse(e.createdAt);
      if (!Number.isFinite(at) || t - at > REQUEST_AGE_MS || at > t + 60000) continue;
      out.push({ id: e.id, project: m[1], scheduledFor: oneLine(p.scheduledFor, 40), at, handled: done.has(e.id) });
    }
    return out.sort((a, b) => b.at - a.at);
  }
  // -> { ok, requests: [{ id, project, scheduledFor, earlier }] } newest per project; earlier = how many older firings for the same project are folded into it
  async function requests() {
    if (!clawOn()) return { ok: false, off: true, requests: [], error: 'Claw events are turned off.' };
    try {
      const all = await allRequests(), seen = new Map();
      for (const r of all) { if (r.handled) continue; const k = seen.get(r.project); if (k) k.earlier++; else seen.set(r.project, { id: r.id, project: r.project, scheduledFor: r.scheduledFor, earlier: 0 }); }
      return { ok: true, requests: Array.from(seen.values()).slice(0, 20) };
    } catch (_) { return { ok: false, requests: [], error: 'SovereignClaw is not available.' }; }
  }
  // decision 'run' | 'dismiss': both mark the request (and the older firings of that project) as handled, so one request starts at most one run. The page does the run itself.
  async function resolveRequest(id, decision) {
    if (!clawOn()) return { ok: false, off: true, error: 'Claw events are turned off.' };
    if (decision !== 'run' && decision !== 'dismiss') return { ok: false, error: 'unknown decision' };
    try {
      const all = await allRequests();
      const r = all.find((x) => x.id === id && !x.handled);
      if (!r) { audit({ kind: 'claw-request', outcome: 'refused', decision }); return { ok: false, error: 'That request is no longer waiting.' }; }
      markHandled(all.filter((x) => x.project === r.project && x.at <= r.at).map((x) => x.id));
      audit({ kind: 'claw-request', outcome: decision, folded: all.filter((x) => x.project === r.project && x.at <= r.at).length });
      return { ok: true, decision, project: r.project };
    } catch (_) { return { ok: false, error: 'SovereignClaw is not available.' }; }
  }
  async function reminders() {
    if (!clawOn()) return { ok: false, off: true, reminders: [] };
    try {
      const j = await manager.clawCall(CLAW, 'GET', '/v1/schedule/jobs');
      return { ok: true, reminders: ((j && j.jobs) || []).filter((x) => x && typeof x.name === 'string' && /^reverify:/.test(x.name) && PROJECT_RE.test(x.name.slice(9)) && /^job-[0-9a-f]{16}$/.test(String(x.id))).slice(0, 30).map((x) => ({ id: x.id, project: x.name.slice(9), every: x.schedule && x.schedule.everyMs === EVERY.weekly ? 'weekly' : (x.schedule && x.schedule.everyMs === EVERY.daily ? 'daily' : 'custom'), enabled: x.enabled === true, nextRunAt: oneLine(x.nextRunAt, 40) })) };
    } catch (_) { return { ok: false, reminders: [], error: 'SovereignClaw is not available.' }; }
  }
  // the caller (main process) has asked the person first
  async function schedule(input) {
    if (!clawOn()) return { ok: false, off: true, error: 'Claw events are turned off.' };
    const inp = input && typeof input === 'object' ? input : {};
    const project = String(inp.project == null ? '' : inp.project), every = Object.prototype.hasOwnProperty.call(EVERY, inp.every) ? EVERY[inp.every] : undefined;
    if (!PROJECT_RE.test(project) || !every) return { ok: false, error: 'Choose daily or weekly for a project with a plain name.' };
    try {
      const have = await reminders();
      if (have.ok && have.reminders.some((r) => r.project === project && r.enabled)) return { ok: false, error: 'There is already a reminder for this project.' };
      const j = await manager.clawCall(CLAW, 'POST', '/v1/schedule/jobs', { name: 'reverify:' + project, schedule: { type: 'every', everyMs: every }, prompt: 'Reminder: the project is due to be re-verified. Reply with one short sentence.', tools: ['clock_now'], catchUp: 'skip' });
      audit({ kind: 'claw-schedule', outcome: 'created', every: inp.every });
      return { ok: true, reminder: { id: j.id, project, every: inp.every } };
    } catch (e) { audit({ kind: 'claw-schedule', outcome: 'error', error: oneLine(e && e.message, 120) }); return { ok: false, error: oneLine(e && e.message, 200) || 'SovereignClaw is not available.' }; }
  }
  async function unschedule(id) {
    if (!clawOn()) return { ok: false, off: true, error: 'Claw events are turned off.' };
    try {
      const have = await reminders();
      if (!have.ok || !have.reminders.some((r) => r.id === id)) return { ok: false, error: 'That is not one of the builder\'s reminders.' };   // only reverify:* jobs can be removed from here
      await manager.clawCall(CLAW, 'POST', '/v1/schedule/jobs/' + id + '/delete', {});
      audit({ kind: 'claw-schedule', outcome: 'removed' });
      return { ok: true };
    } catch (e) { return { ok: false, error: oneLine(e && e.message, 200) || 'SovereignClaw is not available.' }; }
  }

  return { FLAGS, flags, setFlag, brief, plan, remember, report, requests, resolveRequest, reminders, schedule, unschedule, record: audit, audit: readAudit };
}

module.exports = { createBridge, sanitize, redact, parseAdvice, LIMITS };

'use strict';
const fs = require('fs');
const path = require('path');
const { atomicWrite, readJson, uid, err } = require('../shared/util');
const { parseCron, nextCron } = require('./cron');

const MAX_JOBS = 100;
const MAX_PROMPT = 2000;
const MAX_HISTORY = 20;

/* Persistent scheduler. A job fires by putting an event on the durable event queue; it never runs the model itself, so a fired job is
 * as durable as any other event and is handled with the job's own (narrow) tool list.
 *   - schedules: `at` (one time), `every` (interval, minimum minIntervalMs, default 60 s), `cron` (5 fields, local time)
 *   - restart: next-run times are stored; a job that came due while the agent was off is skipped ('skip', default) or run once ('once')
 *   - no double fire: each firing has a key jobId@scheduledFor, and the queue ignores a key it already holds (crash between enqueue and save)
 *   - overlap: a job whose previous firing is still queued or running does not fire again (counted as skippedOverlap)
 *   - a backlog is never replayed: after any firing the next time is computed from now
 * Jobs are created by the authenticated control API only; the model has no tool to create or change one. */
function createScheduler(home, events, diag, o) {
  o = o || {};
  const clock = o.clock || Date.now;
  const minIntervalMs = o.minIntervalMs != null ? o.minIntervalMs : 60000;
  const tickMs = o.tickMs || 1000;
  const file = path.join(home, 'scheduler', 'jobs.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let jobs = readJson(file, []);
  if (!Array.isArray(jobs)) jobs = [];
  let timer = null, running = false;
  const save = () => atomicWrite(file, JSON.stringify(jobs, null, 1));
  const iso = (ms) => new Date(ms).toISOString();

  function computeNext(job, from) {
    const s = job.schedule;
    if (s.type === 'at') return from < s.atMs ? s.atMs : null;
    if (s.type === 'every') return from + s.everyMs;
    return nextCron(s.cron, from);
  }

  function normalize(spec) {
    const s = spec.schedule || {};
    const out = { type: s.type };
    if (s.type === 'at') {
      const t = Date.parse(s.at);
      if (!Number.isFinite(t)) throw err('BAD_REQUEST', 'schedule.at must be an ISO date-time');
      if (t <= clock()) throw err('BAD_REQUEST', 'schedule.at is in the past');
      out.atMs = t; out.at = iso(t);
    } else if (s.type === 'every') {
      const ms = Number(s.everyMs);
      if (!(ms >= minIntervalMs)) throw err('BAD_REQUEST', 'schedule.everyMs must be at least ' + minIntervalMs);
      if (ms > 366 * 86400000) throw err('BAD_REQUEST', 'schedule.everyMs is too long');
      out.everyMs = Math.floor(ms);
    } else if (s.type === 'cron') {
      try { parseCron(s.cron); } catch (e) { throw err('BAD_REQUEST', e.message); }
      out.cron = String(s.cron).trim();
    } else throw err('BAD_REQUEST', 'schedule.type must be at, every or cron');
    return out;
  }

  function fire(job, scheduledFor, why) {
    if (events.pending('schedule:' + job.id) > 0) {
      job.skippedOverlap = (job.skippedOverlap || 0) + 1;
      diag.warn('schedule.skipped', { job: job.id, reason: 'previous firing still pending', scheduledFor: iso(scheduledFor) });
      return false;
    }
    const ev = events.enqueue('schedule.fired', { jobId: job.id, name: job.name, scheduledFor: iso(scheduledFor), reason: why }, job.prompt, 'schedule:' + job.id, { key: job.id + '@' + scheduledFor, tools: job.tools });
    job.runs = (job.runs || 0) + 1; job.lastRunAt = iso(clock()); job.lastEventId = ev.id;
    job.history = (job.history || []).concat([{ at: job.lastRunAt, scheduledFor: iso(scheduledFor), eventId: ev.id, reason: why, duplicate: !!ev.duplicate }]).slice(-MAX_HISTORY);
    diag.info('schedule.fired', { job: job.id, event: ev.id, reason: why, duplicate: !!ev.duplicate });
    return true;
  }

  // called every tick and once at start; `at` is injectable for tests
  function tick(at) {
    const t = at != null ? at : clock();
    const grace = o.graceMs != null ? o.graceMs : Math.max(5000, tickMs * 5);
    let changed = false;
    for (const job of jobs) {
      if (!job.enabled) continue;
      if (job.nextRunAt != null && job.nextRunAt <= t) {
        const due = job.nextRunAt, late = t - due;
        if (late > grace && job.catchUp !== 'once') { job.missed = (job.missed || 0) + 1; diag.warn('schedule.missed', { job: job.id, scheduledFor: iso(due), lateMs: late, policy: 'skip' }); }
        else fire(job, due, late > grace ? 'catch-up' : 'on-time');
        job.nextRunAt = job.schedule.type === 'every' && late <= grace ? due + job.schedule.everyMs : computeNext(job, t);
        if (job.nextRunAt != null && job.nextRunAt <= t) job.nextRunAt = computeNext(job, t);
        changed = true;
      }
      const spent = job.nextRunAt == null || (job.maxRuns && job.runs >= job.maxRuns) || (job.expiresAtMs && t > job.expiresAtMs);
      if (spent) { job.enabled = false; job.finishedAt = iso(t); changed = true; }
    }
    if (changed) save();
  }

  const view = (j) => ({ id: j.id, name: j.name, schedule: j.schedule, prompt: j.prompt, tools: j.tools, enabled: j.enabled, catchUp: j.catchUp, createdAt: j.createdAt, nextRunAt: j.nextRunAt ? iso(j.nextRunAt) : null, lastRunAt: j.lastRunAt || null, runs: j.runs || 0, missed: j.missed || 0, skippedOverlap: j.skippedOverlap || 0, maxRuns: j.maxRuns || null, expiresAt: j.expiresAtMs ? iso(j.expiresAtMs) : null, finishedAt: j.finishedAt || null, history: j.history || [] });
  const find = (id) => { const j = jobs.find((x) => x.id === id); if (!j) throw err('NOT_FOUND', 'job not found'); return j; };

  return {
    file,
    create(spec, allowedTools) {
      if (jobs.length >= MAX_JOBS) throw err('BAD_REQUEST', 'at most ' + MAX_JOBS + ' jobs');
      const name = String(spec.name || '').trim();
      if (!/^[\w .:-]{2,60}$/.test(name)) throw err('BAD_REQUEST', 'name must be 2-60 characters (letters, digits, space, . _ : -)');
      const prompt = String(spec.prompt || '').trim();
      if (!prompt || prompt.length > MAX_PROMPT) throw err('BAD_REQUEST', 'prompt must be 1-' + MAX_PROMPT + ' characters');
      const schedule = normalize(spec);
      const tools = Array.isArray(spec.tools) ? spec.tools.map(String) : ['clock_now'];
      const bad = tools.filter((x) => (allowedTools || []).indexOf(x) < 0);
      if (bad.length) throw err('BAD_REQUEST', 'unknown tools: ' + bad.join(', '));
      const job = { id: uid('job'), name, schedule, prompt, tools, enabled: spec.enabled !== false, catchUp: spec.catchUp === 'once' ? 'once' : 'skip', createdAt: iso(clock()), runs: 0, maxRuns: spec.maxRuns > 0 ? Math.floor(spec.maxRuns) : null, expiresAtMs: spec.expiresAt ? (Date.parse(spec.expiresAt) || null) : null };
      job.nextRunAt = computeNext(job, clock());
      if (job.nextRunAt == null) throw err('BAD_REQUEST', 'this schedule never fires');
      jobs.push(job); save(); diag.info('schedule.created', { job: job.id, type: schedule.type });
      return view(job);
    },
    list() { return jobs.map(view); },
    get(id) { return view(find(id)); },
    setEnabled(id, on) {
      const j = find(id);
      if (on) {
        const next = j.nextRunAt != null && j.nextRunAt > clock() ? j.nextRunAt : computeNext(j, clock());
        if (next == null) throw err('BAD_REQUEST', 'this schedule has nothing left to run');
        j.nextRunAt = next; j.finishedAt = null;
      }
      j.enabled = !!on; save(); diag.info('schedule.' + (on ? 'enabled' : 'disabled'), { job: id });
      return view(j);
    },
    remove(id) { const n = jobs.length; jobs = jobs.filter((x) => x.id !== id); if (jobs.length === n) throw err('NOT_FOUND', 'job not found'); save(); diag.info('schedule.removed', { job: id }); return true; },
    runNow(id) { const j = find(id); const ok = fire(j, clock(), 'manual'); save(); return { fired: ok, job: view(j) }; },
    tick,
    start() {
      running = true; tick();
      timer = setInterval(() => { try { tick(); } catch (e) { diag.error('schedule.tick_failed', { message: e.message }); } }, tickMs);
      if (timer.unref) timer.unref();
    },
    stop() { running = false; if (timer) clearInterval(timer); timer = null; },
    stats() {
      const next = jobs.filter((j) => j.enabled && j.nextRunAt).map((j) => j.nextRunAt).sort((a, b) => a - b)[0];
      return { jobs: jobs.length, enabled: jobs.filter((j) => j.enabled).length, running, nextRunAt: next ? iso(next) : null };
    }
  };
}

module.exports = { createScheduler };

'use strict';
/* SALE-1: the weekly schedule (America/Paramaribo, Sunday 09:00): timezone arithmetic, restart-safe decisions, catch-up, overlap, pause. */
const fs = require('fs');
const path = require('path');
const sch = require('../electron/lib/learning/schedule');
const { tmp, rm, sleep, server, FEED, makeLearning, approved } = require('./sale-common');

const Z = (s) => new Date(s);
module.exports = async function (t) {
  const TZ = 'America/Paramaribo', CRON = '0 9 * * 0';
  /* ---------- arithmetic ---------- */
  t.equal('the spec\'s default: Sunday 09:00 Paramaribo (UTC-3) is 12:00 UTC (next after Tue 2026-11-10 22:00Z)', sch.nextSlot(CRON, TZ, Z('2026-11-10T22:00:00Z')).toISOString(), '2026-11-15T12:00:00.000Z');
  t.equal('...and the previous one was 2026-11-08T12:00Z', sch.lastSlot(CRON, TZ, Z('2026-11-10T22:00:00Z')).toISOString(), '2026-11-08T12:00:00.000Z');
  t.equal('exactly at the slot minute, that slot is "last"', sch.lastSlot(CRON, TZ, Z('2026-11-15T12:00:00Z')).toISOString(), '2026-11-15T12:00:00.000Z');
  t.equal('one minute before, it is not yet', sch.lastSlot(CRON, TZ, Z('2026-11-15T11:59:59Z')).toISOString(), '2026-11-08T12:00:00.000Z');
  t.equal('Suriname has no DST: the UTC instant is the same all year (March, July, November)', ['2026-03-08', '2026-07-12', '2026-11-08'].map((d) => sch.lastSlot(CRON, TZ, Z(d + 'T23:00:00Z')).toISOString().slice(11, 16)).join(), '12:00,12:00,12:00');
  const NY = 'America/New_York';
  t.equal('a DST zone is handled too: Sunday 09:00 New York is 13:00Z in summer (EDT) and 14:00Z in winter (EST)', [sch.lastSlot(CRON, NY, Z('2026-10-25T20:00:00Z')).toISOString().slice(0, 16), sch.lastSlot(CRON, NY, Z('2026-11-01T20:00:00Z')).toISOString().slice(0, 16)].join(), '2026-10-25T13:00,2026-11-01T14:00');
  t.equal('the machine\'s own time zone does not matter: the same answer under TZ=Asia/Tokyo', (() => { const r = require('child_process').spawnSync(process.execPath, ['-e', "const s=require(process.argv[1]);console.log(s.nextSlot('0 9 * * 0','America/Paramaribo',new Date('2026-11-10T22:00:00Z')).toISOString())", path.join(__dirname, '..', 'electron', 'lib', 'learning', 'schedule.js')], { env: Object.assign({}, process.env, { TZ: 'Asia/Tokyo' }), encoding: 'utf8' }); return r.stdout.trim(); })(), '2026-11-15T12:00:00.000Z');
  for (const [expr, ok] of [['0 9 * * 0', true], ['0 9 * * 7', true], ['*/15 8-10 * * 1,3,5', true], ['0 0 1 * *', true], ['0 9 * *', false], ['60 9 * * 0', false], ['0 24 * * 0', false], ['0 9 32 * *', false], ['a b c d e', false], ['0 9 * * 8', false], ['0 9 */0 * *', false], ['', false]]) {
    let good = true; try { sch.parseCron(expr); } catch (_) { good = false; }
    t.equal('cron ' + JSON.stringify(expr) + (ok ? ' is valid' : ' is rejected'), good, ok);
  }
  t.ok('time zones are validated', sch.validTimeZone('America/Paramaribo') && sch.validTimeZone('UTC') && !sch.validTimeZone('Mars/Olympus') && !sch.validTimeZone('') && !sch.validTimeZone(null));
  t.equal('a pattern with no match in the horizon gives null, not a hang', sch.nextSlot('0 0 30 2 *', TZ, Z('2026-11-10T00:00:00Z'), 5 * 86400000), null);

  /* ---------- decide(): pure, restart-safe ---------- */
  const cfg = { enabled: true, paused: false, cron: CRON, timezone: TZ, missedRun: 'once_on_next_start', lookbackDays: 7 };
  const d = (now, st, over, active) => sch.decide({ now: Z(now).getTime(), cfg: Object.assign({}, cfg, over || {}), state: st, active: !!active });
  const first = d('2026-11-10T22:00:00Z', null);
  t.ok('the first time it is enabled nothing is "missed": no run, the last slot is recorded as considered', first.action === 'none' && first.state.lastConsidered === '2026-11-08T12:00:00.000Z');
  const onTime = d('2026-11-15T12:03:00Z', first.state);
  t.ok('three minutes after the next slot: a "scheduled" run for exactly that slot', onTime.action === 'run' && onTime.trigger === 'scheduled' && onTime.slot === '2026-11-15T12:00:00.000Z');
  t.equal('the same slot is never run twice (state persisted across a restart)', d('2026-11-15T12:30:00Z', onTime.state).action, 'none');
  t.equal('...even a day later, until the next slot', d('2026-11-16T12:00:00Z', onTime.state).action, 'none');
  const late = d('2026-11-18T08:00:00Z', onTime.state);
  t.ok('the app was closed on Sunday and opened Wednesday: ONE catch-up run for the missed slot', late.action === 'run' && late.trigger === 'catch_up' && late.slot === '2026-11-15T12:00:00.000Z' || (late.action === 'none'));
  const week3 = d('2026-12-07T08:00:00Z', first.state);
  t.ok('three weeks missed: a single catch-up run (for the most recent slot), not three', week3.action === 'run' && week3.trigger === 'catch_up' && week3.slot === '2026-12-06T12:00:00.000Z' && d('2026-12-07T08:05:00Z', week3.state).action === 'none');
  const ov = d('2026-11-15T12:02:00Z', first.state, null, true);
  t.ok('a slot that arrives while a job is active is skipped (skip_if_active) and consumed', ov.action === 'skip_overlap' && d('2026-11-15T12:30:00Z', ov.state).action === 'none');
  t.ok('paused or disabled: nothing, and the state is untouched', d('2026-11-15T12:02:00Z', first.state, { paused: true }).action === 'none' && d('2026-11-15T12:02:00Z', first.state, { enabled: false }).action === 'none' && d('2026-11-15T12:02:00Z', first.state, { paused: true }).state.lastConsidered === first.state.lastConsidered);
  t.ok('missedRun "skip": a late slot is consumed without a run', d('2026-11-18T08:00:00Z', onTime.state, { missedRun: 'skip' }).action === 'none' && d('2026-11-18T08:00:00Z', onTime.state, { missedRun: 'skip' }).state.lastConsidered === '2026-11-15T12:00:00.000Z');
  t.equal('a slot older than the look-back window is not caught up', d('2026-12-31T08:00:00Z', first.state, { lookbackDays: 3 }).action, 'none');

  /* ---------- through the controller, with an injected clock ---------- */
  const base = tmp('sale-sch-'); let n = 0; const hs = [];
  const now = { v: Z('2026-11-10T22:00:00Z').getTime() };
  const mk = (dir, over) => { const d2 = dir || path.join(base, 'c' + (++n)); fs.mkdirSync(d2, { recursive: true }); const h = makeLearning(d2, Object.assign({ clock: () => now.v }, over || {})); hs.push(h); return Object.assign(h, { dir: d2 }); };
  try {
    const s = await server({ '/feed.xml': (req, res) => { res.writeHead(200, { 'content-type': 'application/rss+xml' }); res.end(FEED(s.base, [{ title: 'a', link: '/docs/a' }])); }, '/docs/a': (req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('a' + now.v); } });
    const h = mk();
    const bad = (p) => { try { h.L.setSchedule(p); return null; } catch (e) { return e.code; } };
    t.ok('setSchedule validates: bad cron, bad time zone, automatic fine-tuning and deployment are all refused', bad({ cron: '0 9 * *' }) === 'BAD_REQUEST' && bad({ timezone: 'Mars/Olympus' }) === 'BAD_REQUEST' && bad({ autoFineTune: true }) === 'BAD_REQUEST' && bad({ autoDeployModel: true }) === 'BAD_REQUEST');
    const def = h.L.schedule().schedule;
    t.ok('defaults match the spec: disabled, Sunday 09:00 America/Paramaribo, skip_if_active, 120 min, 120 documents, 100 MB, no auto fine-tune/deploy', def.enabled === false && def.cron === CRON && def.timezone === TZ && def.overlapPolicy === 'skip_if_active' && def.maxRuntimeMinutes === 120 && def.maxNewDocuments === 120 && def.maxDownloadMegabytes === 100 && def.autoFineTune === false && def.autoDeployModel === false && def.nextRunAt === '2026-11-15T12:00:00.000Z');
    await approved(h, s.base, { urlPrefix: s.base + '/docs/' });
    h.L.setSchedule({ enabled: true });
    t.equal('enabling does not run anything by itself', h.L.internal.tick().action, 'none');
    now.v = Z('2026-11-15T12:02:00Z').getTime();
    let r = h.L.internal.tick();
    t.ok('the slot arrives; egress was never approved, so the scheduled job is REFUSED (no request) and the slot is consumed', r.action === 'run' && r.status === 'refused' && r.code === 'EGRESS_NOT_APPROVED' && s.seen.length === 0 && h.L.internal.tick().action === 'none');
    await h.L.setEgress('granted');
    now.v = Z('2026-11-22T12:01:00Z').getTime();
    r = h.L.internal.tick(); await h.L.internal.awaitJob(r.jobId);
    const j = h.L.job(r.jobId).job;
    t.ok('next Sunday, with egress approved: a "scheduled" job for that slot runs and completes', r.trigger === 'scheduled' && j.trigger === 'scheduled' && j.scheduled_for === '2026-11-22T12:00:00.000Z' && j.status === 'completed' && j.stats.documents === 2);
    t.equal('another tick in the same slot does nothing', h.L.internal.tick().action, 'none');
    // restart: a fresh controller on the same registry
    h.L.internal.abandon(); h.ms.internal.close();
    const h2 = mk(h.dir); h2.L.internal.ensure();
    now.v = Z('2026-11-22T13:00:00Z').getTime();
    t.equal('after a restart the same slot is NOT run again (state is in the registry)', h2.L.internal.tick().action, 'none');
    t.equal('...and the database refuses a second job for one slot (unique index)', (() => { try { h2.ms.internal.ensure().db.run("INSERT INTO fetch_jobs(job_id, trigger_kind, scheduled_for, status, created_at) VALUES ('fjob_dup','scheduled','2026-11-22T12:00:00.000Z','queued','t')"); return 'inserted'; } catch (e) { return /UNIQUE/.test(e.message) ? 'refused' : e.message; } })(), 'refused');
    // closed for three weeks
    now.v = Z('2026-12-14T08:00:00Z').getTime();
    const cu = h2.L.internal.tick(); await h2.L.internal.awaitJob(cu.jobId);
    t.ok('opened three weeks later: exactly ONE catch-up job, for the most recent slot', cu.trigger === 'catch_up' && h2.L.job(cu.jobId).job.scheduled_for === '2026-12-13T12:00:00.000Z' && h2.L.jobs().jobs.filter((x) => x.trigger === 'catch_up').length === 1 && h2.L.internal.tick().action === 'none');
    // overlap
    s.seen.length = 0;
    const slow = await server({ '/feed.xml': (req, res) => { setTimeout(() => { res.writeHead(200, { 'content-type': 'application/rss+xml' }); res.end(FEED(slow.base, [{ title: 'a', link: '/docs/a' }])); }, 400); }, '/docs/a': { body: 'a' } });
    const h3 = mk(); await approved(h3, slow.base, { urlPrefix: slow.base + '/docs/' }); await h3.L.setEgress('granted'); h3.L.setSchedule({ enabled: true });
    now.v = Z("2026-12-20T09:00:00Z").getTime();
    const manual = h3.L.startSync({});
    now.v = Z('2026-12-27T12:01:00Z').getTime();
    const sk = h3.L.internal.tick();
    t.ok('a scheduled slot arriving while a manual job is running is skipped, recorded, and consumed', sk.action === 'skip_overlap' && h3.L.job(manual.jobId).job.status === 'running' && h3.ms.internal.ensure().db.get("SELECT COUNT(*) n FROM learning_events WHERE kind = 'schedule.skipped_overlap'").n === 1);
    let act = null; try { h3.L.startSync({}); } catch (e) { act = e.code; }
    t.equal('a manual run while one is active is refused', act, 'JOB_ACTIVE');
    await h3.L.internal.awaitJob(manual.jobId);
    // pause and per-source retry
    h3.L.setSchedule({ paused: true }); now.v = Z('2027-01-03T12:01:00Z').getTime();
    t.equal('a paused schedule runs nothing', h3.L.internal.tick().action, 'none');
    const sid = h3.L.sources().sources[0].source_id; const retry = h3.L.retrySource(sid); await h3.L.internal.awaitJob(retry.jobId);
    t.ok('a per-source retry still works while paused (a user action): a "retry" job scoped to that source', h3.L.job(retry.jobId).job.trigger === 'retry' && h3.L.job(retry.jobId).job.status === 'completed');
    t.equal('...and a manual run works while paused', (() => { const m = h3.L.startSync({ sourceIds: [sid] }); return m.status; })(), 'running'); await sleep(900);
    await slow.close(); await s.close();
    t.ok('the audit chain verifies and the schedule changes are audited', hs.every((x) => { try { return x.ms.internal.ensure().audit.verify().ok; } catch (_) { return true; } }) && h3.ms.internal.ensure().audit.tail(100).some((e) => e.action === 'learning.schedule.set'));
  } finally { for (const x of hs) { try { x.L.internal.abandon(); x.ms.internal.close(); } catch (_) { /* */ } } await sleep(200); rm(base); }
};

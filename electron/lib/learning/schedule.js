'use strict';
/* Timezone-aware schedule arithmetic for the weekly learning run (default: Sunday 09:00 America/Paramaribo, UTC-3, no DST). The existing
 * SovereignClaw cron works in the machine's local time only; this module takes an explicit IANA timezone (via Intl, so DST zones also work)
 * and answers two questions without any timers: which scheduled instant was the most recent one, and which is the next one.
 * The decision function is pure (given `now` and the persisted state) so restart behaviour is testable:
 *   - one catch-up run for any number of missed slots, never one per missed slot;
 *   - the same slot is never run twice (the caller records the slot; a unique index backs it up);
 *   - a slot that arrives while a job is active is consumed and skipped (skip_if_active). */
const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

function parseField(src, [lo, hi]) {
  const out = new Set();
  for (const part of String(src).split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) throw new Error('bad cron field "' + src + '"');
    let a, b;
    if (m[1] === '*') { a = lo; b = hi; } else if (m[1].indexOf('-') > 0) { [a, b] = m[1].split('-').map(Number); } else { a = Number(m[1]); b = m[2] ? hi : a; }
    const step = m[2] ? Number(m[2]) : 1;
    if (!(step >= 1) || a < lo || b > hi || a > b) throw new Error('cron value out of range in "' + src + '"');
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}
function parseCron(expr) {
  const f = String(expr || '').trim().split(/\s+/);
  if (f.length !== 5) throw new Error('a cron expression has 5 fields: minute hour day-of-month month day-of-week');
  const sets = f.map((x, i) => parseField(x, RANGES[i]));
  if (sets[4].has(7)) { sets[4].delete(7); sets[4].add(0); }
  return { sets, domStar: f[2] === '*', dowStar: f[4] === '*' };
}
function validTimeZone(tz) { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return typeof tz === 'string' && tz.length < 64; } catch (_) { return false; } }

const fmtCache = new Map();
function parts(date, tz) {
  let f = fmtCache.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }); fmtCache.set(tz, f); }
  const p = {}; for (const x of f.formatToParts(date)) p[x.type] = x.value;
  return { min: +p.minute, hour: +p.hour, dom: +p.day, mon: +p.month, dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
function matches(c, date, tz) {
  const p = parts(date, tz);
  if (!c.sets[0].has(p.min) || !c.sets[1].has(p.hour) || !c.sets[3].has(p.mon)) return false;
  const dom = c.sets[2].has(p.dom), dow = c.sets[4].has(p.dow);
  return c.domStar || c.dowStar ? (c.domStar ? dow : dom) || (c.domStar && c.dowStar) : dom || dow;
}
const minute = (ms) => Math.floor(ms / 60000) * 60000;

// the most recent scheduled instant at or before `now` (looking back at most `lookbackMs`); null when none
function lastSlot(cronExpr, tz, now, lookbackMs) {
  const c = parseCron(cronExpr); const end = minute(now); const limit = end - (lookbackMs || 14 * 86400000);
  for (let t = end; t >= limit; t -= 60000) if (matches(c, new Date(t), tz)) return new Date(t);
  return null;
}
function nextSlot(cronExpr, tz, now, horizonMs) {
  const c = parseCron(cronExpr); const start = minute(now) + 60000; const stop = start + (horizonMs || 14 * 86400000);
  for (let t = start; t <= stop; t += 60000) if (matches(c, new Date(t), tz)) return new Date(t);
  return null;
}

const GRACE_MS = 10 * 60000;
/* state: { lastConsidered: ISO|null }; -> { action: 'none'|'run'|'skip_overlap', trigger?, slot?, state } (the caller persists `state`) */
function decide({ now, cfg, state, active }) {
  const st = Object.assign({ lastConsidered: null }, state);
  if (!cfg.enabled || cfg.paused) return { action: 'none', state: st };
  const slot = lastSlot(cfg.cron, cfg.timezone, now, (cfg.lookbackDays || 14) * 86400000);
  if (!slot) return { action: 'none', state: st };
  if (st.lastConsidered && slot.getTime() <= Date.parse(st.lastConsidered)) return { action: 'none', state: st };
  if (!st.lastConsidered) return { action: 'none', state: Object.assign(st, { lastConsidered: slot.toISOString() }) };   // first enable: no history, nothing was "missed"
  const next = Object.assign(st, { lastConsidered: slot.toISOString() });
  if (active) return { action: 'skip_overlap', slot: slot.toISOString(), state: next };
  const late = now - slot.getTime();
  if (late > GRACE_MS && cfg.missedRun === 'skip') return { action: 'none', slot: slot.toISOString(), state: next };
  return { action: 'run', trigger: late > GRACE_MS ? 'catch_up' : 'scheduled', slot: slot.toISOString(), state: next };
}

module.exports = { parseCron, validTimeZone, lastSlot, nextSlot, decide, GRACE_MS };

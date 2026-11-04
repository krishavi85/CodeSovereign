'use strict';
/* Five-field cron (minute hour day-of-month month day-of-week) in the machine's local time. Supports *, lists, ranges, steps (*\/5, 1-10/2).
 * Day-of-week 0 or 7 is Sunday. As in classic cron, when both day-of-month and day-of-week are restricted, either may match. */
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

function matches(c, d) {
  const [mi, h, dom, mo, dow] = c.sets;
  if (!mi.has(d.getMinutes()) || !h.has(d.getHours()) || !mo.has(d.getMonth() + 1)) return false;
  const a = dom.has(d.getDate()), b = dow.has(d.getDay());
  return c.domStar && c.dowStar ? true : c.domStar ? b : c.dowStar ? a : (a || b);
}

// first matching minute strictly after `afterMs`; null if none within about 5 years
function nextCron(expr, afterMs) {
  const c = typeof expr === 'string' ? parseCron(expr) : expr;
  const d = new Date(afterMs); d.setSeconds(0, 0); d.setMinutes(d.getMinutes() + 1);
  for (let i = 0; i < 5 * 366 * 1440; i++) {
    if (matches(c, d)) return d.getTime();
    d.setMinutes(d.getMinutes() + 1);
  }
  return null;
}

module.exports = { parseCron, nextCron };

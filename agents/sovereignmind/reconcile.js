'use strict';
const fs = require('fs');
const crypto = require('crypto');

/* M3.15: crash reconciliation for file operations.
 *
 * When the agent process dies while a file write is in flight, the receipt ledger holds a call that began and never ended. Nothing then says what happened on disk. At startup
 * (and on demand) every such receipt that recorded what a complete run would leave behind (tool.expected: path and sha256 per file) is compared with the disk and closed as
 * 'failed' with the observed per-file outcomes: verified (the approved content is there), not_written (the file is absent, or the call never started), or unknown (a different
 * file, or unreadable). It never writes or deletes a workspace file; it only adds a ledger entry, and the claims check reads those outcomes (claims.js), so a reply after a
 * restart cannot call an interrupted batch complete. A receipt without recorded expectations is left as it was. */

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function observe(x) {
  try { return sha(fs.readFileSync(x.path)) === x.sha256 ? 'matches' : 'other'; } catch (e) { return e && e.code === 'ENOENT' ? 'absent' : 'unreadable'; }
}

function reconcileReceipts(ledger) {
  const done = [];
  for (const m of ledger.interrupted()) {
    if (m.effect !== 'file' || !Array.isArray(m.expected) || !m.expected.length) continue;
    const entered = m.history.indexOf('attempted') >= 0; // the tool's own code was entered: only then could anything have reached the disk
    const outcomes = m.expected.map((x) => {
      if (!entered) return { target: x.target, path: x.path, state: 'not_written' };
      const o = observe(x);
      return { target: x.target, path: x.path, state: o === 'matches' ? 'verified' : o === 'absent' ? 'not_written' : 'unknown' };
    });
    try { ledger.update(m.rid, 'failed', { reason: entered ? 'interrupted by a restart; outcome read from the disk' : 'interrupted before the tool started', outcomes, reconciled: true }); } catch (_) { continue; }
    done.push({ rid: m.rid, tool: m.tool, entered, outcomes });
  }
  return done;
}

module.exports = { reconcileReceipts, observe };

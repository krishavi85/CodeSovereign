'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* M3.4 memory provenance. Every stored note carries a small, versioned record of where it came from, and an append-only, hash-chained
 * event log (memory/provenance.jsonl) records how it got its classification.
 *
 *   A content hash proves the text is the text that was recorded. It does NOT prove the text is true, safe or written by who it says.
 *   The classification (trust class) is computed by deterministic policy from WHO CALLED, never from anything the note says about itself,
 *   and the only route to a higher class is the authenticated user channel (see memory.js: userChannel). Nothing in this file calls a model. */

const SCHEMA = 1;
const SOURCE_TYPES = ['user_direct', 'agent_proposed', 'imported_document', 'web_content', 'external_message', 'tool_output', 'skill', 'specialist_report', 'app_evidence', 'legacy_unknown', 'unknown'];
// trust classes, lowest authority first. NONE of them is an instruction channel: `authority` is always 'none' (retrieved text is evidence only)
const TRUST = ['unverified_origin', 'legacy_unverified', 'external', 'agent_authored', 'user_asserted'];
const EVENT_TYPES = ['ingested', 'approved', 'rejected', 'superseded', 'attested', 'migrated', 'repaired', 'removed'];
const GENESIS = '0'.repeat(64);

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const contentHash = (text) => 'sha256:' + sha(String(text));

/* deterministic: source type -> trust class. `user_direct` is only ever reachable through the user channel (checked in memory.js). */
function classify(sourceType) {
  switch (sourceType) {
    case 'user_direct': return 'user_asserted';
    case 'agent_proposed': return 'agent_authored';
    case 'imported_document': case 'web_content': case 'external_message': case 'tool_output': case 'skill': case 'specialist_report': case 'app_evidence': return 'external';
    case 'legacy_unknown': return 'legacy_unverified';
    default: return 'unverified_origin';
  }
}

const canon = (o) => JSON.stringify(o, Object.keys(o).sort());

function createProvenanceLog(dir, clock) {
  const file = path.join(dir, 'provenance.jsonl');
  const events = [];
  let last = GENESIS, seq = 0, repair = null;
  const hashOf = (e) => sha(e.prev + canon({ seq: e.seq, ts: e.ts, noteId: e.noteId, type: e.type, data: JSON.stringify(e.data || {}) }));
  (function load() {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { return; }
    const lines = raw.split('\n').filter(Boolean);
    let prev = GENESIS, good = 0, why = null;
    for (let i = 0; i < lines.length; i++) {
      let e; try { e = JSON.parse(lines[i]); } catch (_) { why = 'unreadable line'; break; }
      if (e.seq !== i + 1 || e.prev !== prev || e.hash !== hashOf(e)) { why = 'chain mismatch'; break; }
      events.push(e); prev = e.hash; good = i + 1;
    }
    last = prev; seq = good;
    if (why) {
      // a damaged chain is never extended: the file is set aside, the verified prefix is rewritten as it was, and the loss is reported.
      // Notes whose events were lost are re-classified conservatively by memory.js (never promoted).
      const aside = file.replace(/\.jsonl$/, '.damaged-' + new Date(clock()).toISOString().replace(/[:.]/g, '-') + '.jsonl');
      try { fs.renameSync(file, aside); fs.writeFileSync(file, events.map((e) => JSON.stringify(e) + '\n').join('')); } catch (_) { /* reported below either way */ }
      repair = { at: good + 1, why, keptEvents: good, lostLines: lines.length - good, setAside: path.basename(aside) };
    }
  })();
  const byNote = new Map();
  const index = (e) => { if (!byNote.has(e.noteId)) byNote.set(e.noteId, []); byNote.get(e.noteId).push(e); };
  events.forEach(index);

  return {
    file,
    append(noteId, type, data) {
      if (EVENT_TYPES.indexOf(type) < 0) throw new Error('unknown provenance event type');
      const e = { seq: seq + 1, ts: new Date(clock()).toISOString(), noteId, type, data: data || {}, prev: last };
      e.hash = hashOf(e);
      fs.appendFileSync(file, JSON.stringify(e) + '\n');
      events.push(e); index(e); last = e.hash; seq = e.seq;
      return e;
    },
    forNote(id) { return (byNote.get(id) || []).slice(); },
    /* the latest recorded classification of a note: { trust, sourceType, contentHash, seq } or null */
    classification(id) {
      const ev = byNote.get(id) || [];
      for (let i = ev.length - 1; i >= 0; i--) { const d = ev[i].data; if (d && d.trust && ['ingested', 'attested', 'migrated', 'repaired'].indexOf(ev[i].type) >= 0) return { trust: d.trust, sourceType: d.sourceType, contentHash: d.contentHash, seq: ev[i].seq }; }
      return null;
    },
    status() { return { events: events.length, head: last, repair }; },
    all() { return events.slice(); }
  };
}

module.exports = { SCHEMA, SOURCE_TYPES, TRUST, EVENT_TYPES, classify, contentHash, createProvenanceLog, GENESIS };

'use strict';
const fs = require('fs');
const path = require('path');
const { now } = require('../shared/util');

const MAX_FILE = 2 * 1024 * 1024;
const SECRET_KEYS = /token|secret|authorization|signature|password|apikey|api_key/i;

function clean(v, depth) {
  if (v == null || typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return v.length > 300 ? v.slice(0, 300) + '...' : v;
  if (depth > 3) return '[deep]';
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => clean(x, depth + 1));
  if (typeof v === 'object') { const o = {}; for (const k of Object.keys(v).slice(0, 30)) o[k] = SECRET_KEYS.test(k) ? '[redacted]' : clean(v[k], depth + 1); return o; }
  return String(v);
}

/* Structured gateway events: one JSON object per line (ts, level, kind, fields) plus in-memory counters per kind.
 * Fields whose name looks like a secret are never written. The file is rotated once (events.jsonl -> events.1.jsonl) at 2 MB. */
function createDiag(home) {
  const dir = path.join(home, 'gateway');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'events.jsonl');
  const counters = {};
  const recent = [];
  let lastError = null;
  return {
    file,
    emit(level, kind, fields) {
      const rec = Object.assign({ ts: now(), level, kind }, clean(fields || {}, 0));
      counters[kind] = (counters[kind] || 0) + 1;
      if (level === 'error') lastError = rec;
      recent.push(rec); if (recent.length > 200) recent.shift();
      try {
        try { if (fs.statSync(file).size > MAX_FILE) fs.renameSync(file, path.join(dir, 'events.1.jsonl')); } catch (_) { /* no file yet */ }
        fs.appendFileSync(file, JSON.stringify(rec) + '\n');
      } catch (_) { /* diagnostics must never break the gateway */ }
      return rec;
    },
    info(kind, f) { return this.emit('info', kind, f); },
    warn(kind, f) { return this.emit('warn', kind, f); },
    error(kind, f) { return this.emit('error', kind, f); },
    tail(n, kindPrefix) { const r = kindPrefix ? recent.filter((x) => x.kind.indexOf(kindPrefix) === 0) : recent; return r.slice(-(n || 50)).reverse(); },
    counters() { return Object.assign({}, counters); },
    lastError() { return lastError; }
  };
}

module.exports = { createDiag, clean };

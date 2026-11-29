'use strict';
const fs = require('fs');
const path = require('path');

const SECRET = /token|secret|password|authorization|api[_-]?key|cookie|credential/i;
const MAX_FILE = 5 * 1024 * 1024;

function redact(v, depth) {
  depth = depth || 0;
  if (v == null || depth > 6) return v;
  if (typeof v === 'string') return v.length > 2000 ? v.slice(0, 2000) + '...' : v;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => redact(x, depth + 1));
  if (typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = SECRET.test(k) ? '[redacted]' : redact(v[k], depth + 1);
    return o;
  }
  return v;
}

// structured JSON-lines logger. One file per agent; secrets are redacted by key name before anything is written
function createLogger(opts) {
  const o = opts || {};
  const levels = { debug: 10, info: 20, warn: 30, error: 40 };
  const min = levels[o.level || 'info'] || 20;
  if (o.file) fs.mkdirSync(path.dirname(o.file), { recursive: true });
  function write(level, msg, fields) {
    if (levels[level] < min) return;
    const line = JSON.stringify(Object.assign({ ts: new Date().toISOString(), level, agent: o.agent || null, msg: String(msg) }, redact(fields || {}))) + '\n';
    if (o.echo) process.stderr.write(line);
    if (!o.file) return;
    try {
      try { if (fs.statSync(o.file).size > MAX_FILE) fs.renameSync(o.file, o.file + '.1'); } catch (_) { /* no file yet */ }
      fs.appendFileSync(o.file, line);
    } catch (_) { /* logging must never break the agent */ }
  }
  return {
    debug: (m, f) => write('debug', m, f), info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f), error: (m, f) => write('error', m, f),
    tail(n) {
      try { return fs.readFileSync(o.file, 'utf8').split('\n').filter(Boolean).slice(-(n || 100)).map((l) => { try { return JSON.parse(l); } catch (_) { return { raw: l }; } }); } catch (_) { return []; }
    }
  };
}

module.exports = { createLogger, redact };

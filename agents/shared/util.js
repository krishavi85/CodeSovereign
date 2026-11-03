'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SESSION_ID = /^[a-z0-9][a-z0-9-]{3,63}$/;

function uid(prefix) { return (prefix ? prefix + '-' : '') + crypto.randomBytes(8).toString('hex'); }
function now() { return new Date().toISOString(); }

function err(code, message, extra) {
  const e = new Error(message || code);
  e.code = code;
  if (extra) Object.assign(e, extra);
  return e;
}

// write to a temp file in the same folder, flush, then rename over the target: a crash leaves the old file or the new one, never half
function atomicWrite(file, data, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex') + '.tmp';
  const fd = fs.openSync(tmp, 'w', mode || 0o600);
  try { fs.writeSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch (_) { /* best effort */ } throw e; }
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(err('ABORTED', 'aborted'));
    const t = setTimeout(() => { if (signal) signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    function onAbort() { clearTimeout(t); reject(err('ABORTED', 'aborted')); }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function validSessionId(id) { return typeof id === 'string' && SESSION_ID.test(id); }

function pidAlive(pid) {
  if (!pid || typeof pid !== 'number') return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

module.exports = { uid, now, err, atomicWrite, readJson, sleep, validSessionId, pidAlive, SESSION_ID };

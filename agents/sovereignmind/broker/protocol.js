'use strict';
const crypto = require('crypto');

/* M3.8 broker protocol: newline-delimited JSON over the broker child's stdin/stdout (an anonymous pipe that only the parent and child hold; no socket,
 * no port, no network). Authentication is by a per-process random key that the parent sends as the first message; every work order and every result
 * then carries an HMAC-SHA256 over its canonical form.
 *
 * A work order binds: operation, workspace-relative path, the SHA-256 of the exact content, the operation hash the authorization engine produced for the
 * request (opHash), the approval reference, an issue and expiry time, and a nonce. The broker refuses a bad MAC, an expired order, a repeated nonce and a
 * content/hash mismatch. It cannot be told to widen its own limits: workspace, size, time, allowed operations and extensions come from its start message. */

const stable = (v) => { if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']'; if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}'; return JSON.stringify(v === undefined ? null : v); };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const macOf = (key, obj) => { const o = Object.assign({}, obj); delete o.mac; return crypto.createHmac('sha256', key).update(stable(o)).digest('hex'); };
const sign = (key, obj) => Object.assign({}, obj, { mac: macOf(key, obj) });
const verifyMac = (key, obj) => { if (!obj || typeof obj.mac !== 'string' || obj.mac.length !== 64) return false; const a = Buffer.from(macOf(key, obj), 'hex'), b = Buffer.from(obj.mac, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); };

const MAX_FRAME = 4 * 1024 * 1024;
/* a line reader that refuses frames over MAX_FRAME (a flood cannot exhaust memory) */
function lineReader(stream, onLine, onError) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buf += chunk;
    if (buf.length > MAX_FRAME && buf.indexOf('\n') < 0) { buf = ''; onError && onError(new Error('frame too large')); return; }
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) onLine(line); }
  });
}

module.exports = { stable, sha, sign, verifyMac, macOf, lineReader, MAX_FRAME };

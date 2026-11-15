'use strict';
/* Pinned download (A2). One URL, one exact byte size, one SHA-256, written in the manifest and shown in the approval. The download:
 *   - uses HTTPS only (plain http only to 127.0.0.1 / localhost when a test asks for it) and sends no cookies, no credentials, nothing about the user;
 *   - follows redirects only to hosts the manifest lists for that item, over HTTPS, at most 5 hops; any other redirect is an error;
 *   - resolves each host ONCE, refuses private / link-local / loopback addresses (DNS rebinding and internal-service redirects) and connects to the address it vetted;
 *   - writes to "<file>.part", counts bytes and hashes while streaming, stops at the pinned size, and only renames to the final name when size AND SHA-256 match;
 *     on any mismatch the partial file is deleted and the archive is never used;
 *   - a file already on disk with the right size and hash is reused (no network).
 * Errors carry a code: HOST_NOT_ALLOWED, REDIRECT_NOT_ALLOWED, HTTP_STATUS, SIZE_MISMATCH, HASH_MISMATCH, NETWORK, TIMEOUT, ABORTED. */
const crypto = require('crypto');
const dns = require('dns');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { isPrivateHost } = require('../net');

const MAX_HOPS = 5;
class DownloadError extends Error { constructor(code, msg, retryable) { super(msg || code); this.code = code; this.retryable = !!retryable; } }

const isLocal = (h) => h === '127.0.0.1' || h === 'localhost' || h === '::1';

function sha256File(file) {
  return new Promise((resolve, reject) => { const h = crypto.createHash('sha256'); const s = fs.createReadStream(file); s.on('data', (c) => h.update(c)); s.on('error', reject); s.on('end', () => resolve(h.digest('hex'))); });
}

async function vet(host, allowLocal) {
  if (allowLocal && isLocal(host)) return { address: host === 'localhost' ? '127.0.0.1' : host.replace(/^\[|\]$/g, ''), family: host === '::1' ? 6 : 4 };
  let addrs; try { addrs = await dns.promises.lookup(host, { all: true }); } catch (_) { throw new DownloadError('NETWORK', 'could not resolve ' + host, true); }
  if (!addrs.length) throw new DownloadError('NETWORK', 'could not resolve ' + host, true);
  for (const a of addrs) if (isPrivateHost(a.address)) throw new DownloadError('HOST_NOT_ALLOWED', host + ' resolves to a private or link-local address', false);
  return addrs[0];
}

function get(u, pin, signal, idleMs) {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http; const hostname = u.hostname.replace(/^\[|\]$/g, '');
    const req = mod.request({
      protocol: u.protocol, hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80), path: u.pathname + u.search, method: 'GET', signal,
      headers: { 'accept-encoding': 'identity', accept: '*/*', 'user-agent': 'CodeSovereign-toolchain/1' },
      servername: hostname.match(/^[\d.:]+$/) ? undefined : hostname,
      lookup: (_h, opts, cb) => (opts && opts.all ? cb(null, [{ address: pin.address, family: pin.family }]) : cb(null, pin.address, pin.family))
    }, resolve);
    req.setTimeout(idleMs, () => req.destroy(new DownloadError('TIMEOUT', 'no data for ' + Math.round(idleMs / 1000) + ' s', true)));
    req.on('error', (e) => reject(e instanceof DownloadError ? e : (e && e.name === 'AbortError' ? new DownloadError('ABORTED', 'cancelled', false) : new DownloadError('NETWORK', (e && e.code) || 'network error', true))));
    req.end();
  });
}

/* item: { url, host, redirectHosts, bytes, sha256 }   opts: { dest (final file), signal, onProgress(bytes), allowLocal, idleMs } */
async function download(item, opts) {
  const o = Object.assign({ idleMs: 60000, allowLocal: false }, opts || {});
  if (!(Number(o.idleMs) > 0)) o.idleMs = 60000;                 // an undefined/zero value from a caller must never mean "no timeout"
  const dest = o.dest; fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest)) {
    let st = null; try { st = fs.statSync(dest); } catch (_) { /* gone */ }
    if (st && st.size === item.bytes && (await sha256File(dest)) === item.sha256) return { file: dest, reused: true, bytes: item.bytes, sha256: item.sha256 };
    try { fs.unlinkSync(dest); } catch (_) { /* in use or gone: the rename below reports it */ }
  }
  let u; try { u = new URL(item.url); } catch (_) { throw new DownloadError('HOST_NOT_ALLOWED', 'bad url', false); }
  const allowed = new Set([String(item.host).toLowerCase()].concat((item.redirectHosts || []).map((h) => String(h).toLowerCase())));
  const part = dest + '.part'; try { fs.unlinkSync(part); } catch (_) { /* none */ }
  let res = null;
  for (let hop = 0; ; hop++) {
    const host = u.hostname.toLowerCase();
    const okScheme = u.protocol === 'https:' || (o.allowLocal && u.protocol === 'http:' && isLocal(host));
    if (!okScheme) throw new DownloadError(hop ? 'REDIRECT_NOT_ALLOWED' : 'HOST_NOT_ALLOWED', 'only HTTPS is allowed', false);
    if (!allowed.has(host)) throw new DownloadError(hop ? 'REDIRECT_NOT_ALLOWED' : 'HOST_NOT_ALLOWED', host + ' is not a host this download may use', false);
    const pin = await vet(host, o.allowLocal);
    res = await get(u, pin, o.signal, o.idleMs);
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume(); if (hop >= MAX_HOPS) throw new DownloadError('REDIRECT_NOT_ALLOWED', 'too many redirects', false);
      try { u = new URL(res.headers.location, u); } catch (_) { throw new DownloadError('REDIRECT_NOT_ALLOWED', 'bad redirect', false); }
      continue;
    }
    break;
  }
  if (res.statusCode !== 200) { res.resume(); throw new DownloadError('HTTP_STATUS', 'server answered ' + res.statusCode, res.statusCode >= 500); }
  const declared = res.headers['content-length'] == null ? null : Number(res.headers['content-length']);
  if (declared != null && declared !== item.bytes) { res.resume(); throw new DownloadError('SIZE_MISMATCH', 'server announced ' + declared + ' bytes, expected ' + item.bytes, false); }
  const hash = crypto.createHash('sha256'); let n = 0; let fatal = null;
  const out = fs.createWriteStream(part, { flags: 'w' });
  const closeOut = () => new Promise((resolve) => { if (out.closed || out.destroyed) return resolve(); out.once('close', resolve); out.destroy(); });
  try {
    await new Promise((outerResolve, outerReject) => {
      const resolve = outerResolve;
      // a size violation we detected wins over the "aborted" noise that follows our own destroy(); a cancellation by the caller is ABORTED, never a retryable network error
      const reject = (e) => outerReject(fatal || (o.signal && o.signal.aborted ? new DownloadError('ABORTED', 'cancelled', false) : e));
      res.on('data', (c) => {
        n += c.length;
        if (n > item.bytes) { if (!fatal) { fatal = new DownloadError('SIZE_MISMATCH', 'more data than the pinned size', false); res.destroy(fatal); } return; }
        hash.update(c); if (!out.write(c)) { res.pause(); out.once('drain', () => res.resume()); }
        if (o.onProgress) { try { o.onProgress(n); } catch (_) { /* a progress callback must not break the download */ } }
      });
      res.on('error', (e) => reject(e instanceof DownloadError ? e : new DownloadError(e && e.name === 'AbortError' ? 'ABORTED' : 'NETWORK', (e && e.code) || 'connection lost', !(e && e.name === 'AbortError'))));
      res.on('aborted', () => reject(new DownloadError('NETWORK', 'connection closed early', true)));
      let ended = false;
      res.on('close', () => { if (!ended) reject(new DownloadError('NETWORK', 'connection closed early', true)); });
      res.on('end', () => { ended = true; resolve(); });
      out.on('error', reject);
    });
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
  } catch (e) { await closeOut(); try { fs.unlinkSync(part); } catch (_) { /* */ } throw e; }
  const digest = hash.digest('hex');
  if (n !== item.bytes) { try { fs.unlinkSync(part); } catch (_) { /* */ } throw new DownloadError('SIZE_MISMATCH', 'received ' + n + ' bytes, expected ' + item.bytes, true); }
  if (digest !== item.sha256) { try { fs.unlinkSync(part); } catch (_) { /* */ } throw new DownloadError('HASH_MISMATCH', 'SHA-256 differs from the pinned value', false); }
  fs.renameSync(part, dest);
  return { file: dest, reused: false, bytes: n, sha256: digest };
}

module.exports = { download, DownloadError, sha256File };

'use strict';
/* The hardened HTTP fetcher of the learning collector. It performs ONE kind of request: an unauthenticated, cookie-less GET of a URL that
 * belongs to an approved source. Properties (each covered by a test against a local test server):
 *   - destination vetted by ssrf.js: https + DNS name + port 443 (test mode only: http/loopback), the host must be the approved one;
 *   - DNS is resolved ONCE per hop, every address is vetted, and the connection goes to that vetted address (no second lookup);
 *   - redirects are followed by hand, at most MAX_HOPS, same host only, each hop re-vetted; no other host is ever contacted;
 *   - the response is read as a bounded stream: Content-Length over the cap is refused before reading, and an unannounced body is cut off
 *     at the cap; gzip bodies are decoded with a decoded-size cap (decompression bombs);
 *   - only allow-listed text content types are accepted;
 *   - fixed, generic request headers: no cookies, no credentials, no Referer, no query text, nothing derived from the user's data.
 * It never executes, parses or renders what it downloads. */
const http = require('http');
const https = require('https');
const dns = require('dns');
const zlib = require('zlib');
const crypto = require('crypto');
const ssrf = require('./ssrf');

const MAX_HOPS = 3;
const DEFAULT_TYPES = ['text/html', 'text/plain', 'text/markdown', 'text/xml', 'application/xml', 'application/json', 'application/rss+xml', 'application/atom+xml', 'application/feed+json'];
const UA = 'SovereignLearning/1 (local research tool; reads approved public documentation; contact: none)';

const defaultResolver = (host) => dns.promises.lookup(host, { all: true });

function createFetcher(opts) {
  const given = opts || {};
  // an option passed as `undefined` means "use the default" (it must never silently remove the resolver or the TLS settings)
  const o = { resolver: given.resolver || defaultResolver, testMode: given.testMode === true, allowLoopback: given.allowLoopback === true, tls: given.tls || {}, userAgent: given.userAgent || UA, now: given.now || Date.now };

  async function once(urlStr, ctx) {
    const v = ssrf.vetUrl(urlStr, { allowedHost: ctx.allowedHost, testMode: o.testMode });
    if (!v.ok) return { fail: v };
    const r = await ssrf.resolveVetted(v.host, o.resolver, { testMode: o.testMode, allowLoopback: o.allowLoopback });
    if (!r.ok) return { fail: r };
    const u = v.url; const isHttps = u.protocol === 'https:'; const lib = isHttps ? https : http;
    const headers = { 'user-agent': o.userAgent, accept: ctx.accept || DEFAULT_TYPES.join(', '), 'accept-encoding': 'gzip', connection: 'close' };
    if (ctx.etag) headers['if-none-match'] = ctx.etag;
    if (ctx.lastModified) headers['if-modified-since'] = ctx.lastModified;
    return new Promise((resolve) => {
      let done = false; const finish = (x) => { if (!done) { done = true; clearTimeout(timer); resolve(x); } };
      const req = lib.request({
        host: r.address, family: r.family, port: u.port || (isHttps ? 443 : 80), method: 'GET', path: u.pathname + u.search, headers: Object.assign({ host: u.host }, headers), agent: false,
        servername: isHttps && !require('net').isIP(u.hostname.replace(/^\[|\]$/g, '')) ? u.hostname : undefined, lookup: (_h, _o, cb) => (_o && _o.all ? cb(null, [{ address: r.address, family: r.family }]) : cb(null, r.address, r.family)),
        ca: o.tls.ca, rejectUnauthorized: o.tls.rejectUnauthorized !== false
      }, (res) => {
        const status = res.statusCode;
        if ([301, 302, 303, 307, 308].includes(status)) { res.resume(); return finish({ redirect: res.headers.location || '', status }); }
        if (status === 304) { res.resume(); return finish({ result: { status: 'not_modified', httpStatus: 304, etag: ctx.etag || null, lastModified: ctx.lastModified || null } }); }
        const meta = { httpStatus: status, etag: res.headers.etag || null, lastModified: res.headers['last-modified'] || null, contentType: String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase(), retryAfter: res.headers['retry-after'] || null };
        if (status === 429 || status === 503) { res.resume(); return finish({ result: Object.assign({ status: 'rate_limited' }, meta) }); }
        if (status < 200 || status >= 300) { res.resume(); return finish({ result: Object.assign({ status: 'http_error' }, meta) }); }
        const types = ctx.contentTypes || DEFAULT_TYPES;
        if (!types.includes(meta.contentType)) { res.resume(); return finish({ result: Object.assign({ status: 'bad_content_type', code: 'BAD_CONTENT_TYPE' }, meta) }); }
        const cap = ctx.maxBytes;
        const len = Number(res.headers['content-length']);
        if (Number.isFinite(len) && len > cap) { res.resume(); return finish({ result: Object.assign({ status: 'too_large', code: 'TOO_LARGE' }, meta) }); }
        const enc = String(res.headers['content-encoding'] || '').toLowerCase();
        if (enc && enc !== 'gzip' && enc !== 'identity') { res.resume(); return finish({ result: Object.assign({ status: 'error', code: 'BAD_ENCODING' }, meta) }); }
        const chunks = []; let n = 0;
        res.on('data', (c) => { n += c.length; if (n > cap) { res.destroy(); finish({ result: Object.assign({ status: 'too_large', code: 'TOO_LARGE' }, meta) }); } else chunks.push(c); });
        res.on('end', () => {
          if (done) return;
          let body = Buffer.concat(chunks);
          if (enc === 'gzip') { try { body = zlib.gunzipSync(body, { maxOutputLength: cap }); } catch (e) { return finish({ result: Object.assign({ status: 'too_large', code: 'DECODE_BOMB' }, meta) }); } }
          finish({ result: Object.assign({ status: 'fetched', bytes: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex'), body }, meta) });
        });
        res.on('error', () => finish({ result: Object.assign({ status: 'error', code: 'READ_ERROR' }, meta) }));
      });
      const timer = setTimeout(() => { req.destroy(); finish({ result: { status: 'timeout', code: 'TIMEOUT' } }); }, ctx.timeoutMs || 20000);
      req.on('error', () => finish({ result: { status: 'error', code: 'CONNECT_ERROR' } }));
      req.end();
    });
  }

  /* GET with manual, same-host redirects. -> { status, ... } where status is one of fetched | not_modified | blocked | rate_limited | too_large |
   * bad_content_type | http_error | timeout | error */
  async function get(urlStr, ctx) {
    const c = Object.assign({ maxBytes: 1024 * 1024, timeoutMs: 20000 }, ctx);
    let cur = urlStr; const trail = [];
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const r = await once(cur, c);
      if (r.fail) return { status: 'blocked', code: r.fail.code, reason: r.fail.reason, url: cur, trail };
      if (r.redirect !== undefined) {
        if (hop === MAX_HOPS) return { status: 'blocked', code: 'BLOCKED_REDIRECT', reason: 'too many redirects', url: cur, trail };
        let next; try { next = new URL(r.redirect, cur).toString(); } catch (_) { return { status: 'blocked', code: 'BLOCKED_REDIRECT', reason: 'bad redirect target', url: cur, trail }; }
        const nv = ssrf.vetUrl(next, { allowedHost: c.allowedHost, testMode: o.testMode });
        if (!nv.ok) return { status: 'blocked', code: 'BLOCKED_REDIRECT', reason: 'redirect refused: ' + nv.reason, url: next, trail };
        if (new URL(cur).protocol === 'https:' && nv.url.protocol !== 'https:') return { status: 'blocked', code: 'BLOCKED_REDIRECT', reason: 'redirect downgrades https', url: next, trail };
        trail.push(next); cur = next; continue;
      }
      return Object.assign({ url: cur, finalUrl: cur, trail }, r.result);
    }
    return { status: 'blocked', code: 'BLOCKED_REDIRECT', reason: 'too many redirects', url: cur, trail };
  }
  return { get, DEFAULT_TYPES, MAX_HOPS };
}

module.exports = { createFetcher, DEFAULT_TYPES, UA, MAX_HOPS };

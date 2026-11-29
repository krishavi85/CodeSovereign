'use strict';
const http = require('http');
const crypto = require('crypto');
const signed = require('./signed-request');

const MAX_BODY = 1024 * 1024;

function tokenOk(header, token) {
  const m = /^Bearer\s+(\S+)$/.exec(header || '');
  if (!m) return false;
  const a = crypto.createHash('sha256').update(m[1]).digest();
  const b = crypto.createHash('sha256').update(token).digest();
  return crypto.timingSafeEqual(a, b);
}

function readRaw(req) {
  return new Promise((resolve, reject) => {
    let n = 0; const parts = [];
    req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { reject(Object.assign(new Error('body too large'), { status: 413 })); req.destroy(); } else parts.push(c); });
    req.on('end', () => { const raw = Buffer.concat(parts); req.rawBody = raw; resolve(raw); });
    req.on('error', reject);
  });
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let n = 0; const parts = [];
    req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { reject(Object.assign(new Error('body too large'), { status: 413 })); req.destroy(); } else parts.push(c); });
    req.on('end', () => {
      const raw = Buffer.concat(parts); req.rawBody = raw;
      if (!parts.length) return resolve({});
      try { resolve(JSON.parse(raw.toString('utf8'))); } catch (_) { reject(Object.assign(new Error('body is not valid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

/* Local control API. Loopback only. Every route except /livez and /readyz needs the bearer token. Requests that carry an Origin header
 * (a browser page) or a Host other than loopback are refused, which blocks both drive-by web pages and DNS rebinding. */
function createApiServer(o) {
  const routes = o.routes; // [{method, path:'/v1/x/:id', auth:true, handler(ctx)}]
  const compiled = routes.map((r) => {
    const keys = [];
    const re = new RegExp('^' + r.path.replace(/:[a-zA-Z]+/g, (m) => { keys.push(m.slice(1)); return '([^/]+)'; }) + '$');
    return Object.assign({}, r, { re, keys });
  });
  let port = 0;
  const replay = signed.createReplayGuard();
  const srv = http.createServer(async (req, res) => {
    let sigNonce = null; // M3.15: set when the request carried a valid approver signature; the response is then signed so the caller can verify who answered
    const send = (status, obj) => { const b = JSON.stringify(obj); const hd = { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(b) }; if (sigNonce) hd['x-approver-rmac'] = signed.signResponse({ secret: o.approverSecret, audience: o.audience, nonce: sigNonce, status, body: b }); res.writeHead(status, hd); res.end(b); };
    let rawOnce = null; const getRaw = () => rawOnce || (rawOnce = readRaw(req));
    const getBody = async () => { const raw = await getRaw(); if (!raw.length) return {}; try { return JSON.parse(raw.toString('utf8')); } catch (_) { throw Object.assign(new Error('body is not valid JSON'), { status: 400 }); } };
    try {
      const host = String(req.headers.host || '');
      if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) return send(403, { error: 'host not allowed' });
      if (req.headers.origin) return send(403, { error: 'browser requests are not allowed' });
      const url = new URL(req.url, 'http://x');
      let hit = null, params = {};
      for (const r of compiled) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (m) { hit = r; r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); }); break; }
      }
      if (!hit) return send(compiled.some((r) => r.re.test(url.pathname)) ? 405 : 404, { error: 'not found' });
      // M3.12: the primary token is the owner's own control channel (origin 'direct'). A scoped channel token (a relay, a webhook receiver, a scheduler) is accepted only on routes
      // marked channel:true, and the origin it carries is fixed by the token, never by anything in the request.
      // M3.12 remediation: "direct" authority belongs to a SEPARATE owner credential (o.ownerToken). The general API token still opens every route (existing gateways keep
      // working) but is only an unscoped credential: it never yields direct authority and cannot decide a privileged approval.
      let channel = null;
      if (hit.auth !== false) {
        // M3.15: the approval panel proves possession of a narrow approver secret per request (see signed-request.js) instead of sending a bearer token. That credential opens only routes marked approver:true.
        if (req.headers['x-approver-mac'] !== undefined) {
          if (hit.approver !== true || typeof o.approverSecret !== 'string' || !o.approverSecret) return send(403, { error: 'the approver credential does not open this route' });
          if (req.method === 'POST' || req.method === 'PUT') await getRaw(); // raw bytes only: the signature is checked before anything is parsed
          const v = signed.verify({ secret: o.approverSecret, audience: o.audience, method: req.method, path: req.url, rawBody: req.rawBody || '', headers: req.headers, replay });
          if (!v.ok) return send(401, { error: v.reason });
          sigNonce = v.nonce;
        }
        if (sigNonce) channel = { id: 'approver', origin: 'direct', owner: false, approver: true };
        else if (typeof o.ownerToken === 'string' && o.ownerToken && tokenOk(req.headers.authorization, o.ownerToken)) channel = { id: 'owner', origin: 'direct', owner: true };
        else if (tokenOk(req.headers.authorization, o.token)) channel = { id: 'api', origin: 'unscoped', owner: false };
        else if (hit.channel === true) { for (const c of (o.channels || [])) if (c && typeof c.token === 'string' && c.token.length >= 16 && typeof c.origin === 'string' && c.origin !== 'direct' && tokenOk(req.headers.authorization, c.token)) { channel = { id: String(c.id), origin: String(c.origin) }; break; } }
        if (!channel) { res.setHeader('www-authenticate', 'Bearer'); return send(401, { error: 'authentication required' }); }
        // M3.14: a route marked owner:true is for the owner's own credential only; the general API token (held by gateways and relays) and scoped channel tokens are refused
        if (hit.owner === true && channel.owner !== true && !(hit.approver === true && channel.approver === true)) return send(403, { error: 'this operation needs the owner credential' });
      }
      const body = (req.method === 'POST' || req.method === 'PUT') ? await getBody() : {};
      const ctx = { req, res, params, query: Object.fromEntries(url.searchParams), body, send, channel };
      const out = await hit.handler(ctx);
      if (out !== undefined && !res.headersSent) send(200, out);
    } catch (e) {
      if (res.headersSent) { try { res.end(); } catch (_) { /* closed */ } return; }
      send(e.status || (e.code === 'BUSY' ? 409 : e.code === 'NOT_FOUND' ? 404 : e.code === 'BAD_REQUEST' ? 400 : 500), { error: e.status || e.code === 'BUSY' || e.code === 'NOT_FOUND' || e.code === 'BAD_REQUEST' ? e.message : 'internal error' });
      if (!e.status && !e.code && o.logger) o.logger.error('api handler failed', { message: e.message });
    }
  });
  srv.requestTimeout = 0; // streams and long runs are allowed; headers still time out
  srv.headersTimeout = 15000;
  return {
    listen(p) { return new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(p || 0, '127.0.0.1', () => { port = srv.address().port; resolve(port); }); }); },
    close() { return new Promise((resolve) => { srv.close(() => resolve()); srv.closeAllConnections && srv.closeAllConnections(); }); },
    get port() { return port; }
  };
}

module.exports = { createApiServer, tokenOk };

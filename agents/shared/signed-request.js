'use strict';
const crypto = require('crypto');

/* M3.15: authenticated, secret-free request signing between the approval panel and an agent.
 *
 * Problem (M3.14 finding A-F2): the panel used to send the agent's OWNER token as a bearer credential to whatever answered on the agent's port. A process that bound that port first
 * (or any look-alike endpoint) received a credential that opens every owner route (memory, skills, approvals).
 *
 * This mechanism keeps a separate, narrow "approver secret" that is NEVER sent. For each request the panel sends a MAC over exactly that request:
 *   mac = HMAC-SHA256(secret, 'approver-v1' | audience | method | path-and-query | timestamp | nonce | sha256(body))
 * The agent accepts it once (nonce) inside a short window, only on routes marked approver:true, and answers with a MAC over its response:
 *   rmac = HMAC-SHA256(secret, 'approver-v1-response' | audience | nonce | status | sha256(response body))
 * so the panel can tell the real agent (which holds the secret) from an endpoint that merely listens on the port. An endpoint that is not the agent receives one signed request
 * (useless for any other request, body or route, and for a replay after the window) and can neither read the secret nor produce an answer the panel will accept.
 *
 * What this is: authenticated endpoint identity and request integrity at the application layer. What it is not: OS isolation. The secret sits in a file the same OS user can read. */

const VERSION = 'approver-v1';
const WINDOW_MS = 30000;
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const hmac = (secret, parts) => crypto.createHmac('sha256', secret).update(parts.join('\n')).digest('hex');
const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function sign(o) { // { secret, audience, method, path, body (string|Buffer|undefined), now, nonce } -> headers
  const ts = String(o.now === undefined ? Date.now() : o.now), nonce = o.nonce || crypto.randomBytes(16).toString('hex');
  const mac = hmac(o.secret, [VERSION, o.audience, String(o.method).toUpperCase(), o.path, ts, nonce, sha(o.body || '')]);
  return { 'x-approver-ts': ts, 'x-approver-nonce': nonce, 'x-approver-mac': mac };
}

function createReplayGuard(clock, max) {
  clock = clock || Date.now; max = max || 4096;
  const seen = new Map();
  return {
    take(nonce) { // true the first time a nonce is presented inside its window; false for a repeat or when the table is full (fail closed)
      const t = clock();
      for (const [k, exp] of seen) if (exp <= t) seen.delete(k);
      if (seen.has(nonce) || seen.size >= max) return false;
      seen.set(nonce, t + 2 * WINDOW_MS); return true;
    }
  };
}

/* -> { ok: true, nonce } | { ok: false, reason } ; headers are the request's lower-cased headers */
function verify(o) { // { secret, audience, method, path, rawBody, headers, now, replay }
  const h = o.headers || {};
  const ts = String(h['x-approver-ts'] || ''), nonce = String(h['x-approver-nonce'] || ''), mac = String(h['x-approver-mac'] || '');
  if (!/^\d{10,16}$/.test(ts) || !/^[0-9a-f]{32}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(mac)) return { ok: false, reason: 'malformed approver headers' };
  const now = o.now === undefined ? Date.now() : o.now;
  if (Math.abs(now - Number(ts)) > WINDOW_MS) return { ok: false, reason: 'approver request outside its time window' };
  const want = hmac(o.secret, [VERSION, o.audience, String(o.method).toUpperCase(), o.path, ts, nonce, sha(o.rawBody || '')]);
  if (!eq(mac, want)) return { ok: false, reason: 'approver signature does not match this request' };
  if (o.replay && !o.replay.take(nonce)) return { ok: false, reason: 'approver request already used' };
  return { ok: true, nonce };
}

function signResponse(o) { // { secret, audience, nonce, status, body } -> hex
  return hmac(o.secret, [VERSION + '-response', o.audience, o.nonce, String(o.status), sha(o.body || '')]);
}
function verifyResponse(o) { // { secret, audience, nonce, status, body, mac }
  if (typeof o.mac !== 'string' || !/^[0-9a-f]{64}$/.test(o.mac)) return false;
  return eq(o.mac, signResponse(o));
}

module.exports = { sign, verify, signResponse, verifyResponse, createReplayGuard, WINDOW_MS };

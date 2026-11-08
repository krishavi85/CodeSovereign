'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { atomicWrite, readJson, now, err } = require('../shared/util');

const SCOPES = ['message', 'events'];
const MAX_CLIENTS = 50;
const MAX_WEBHOOKS = 50;
const SIG_TOLERANCE_S = 300;
const sha = (s) => crypto.createHash('sha256').update(s).digest();
const hex = (b) => b.toString('hex');

function safeEq(a, b) { const x = sha(a), y = sha(b); return crypto.timingSafeEqual(x, y); }

/* Gateway credentials, kept in <home>/gateway/ (mode 0600, inside the agent's data folder, which no tool can read).
 *   clients   bearer secrets "scg_<id>_<random>"; only the SHA-256 of the secret is stored. The secret is shown once, at creation.
 *   webhooks  HMAC-SHA256 secrets. HMAC needs the secret itself, so these are stored as-is in webhooks.json (0600) and shown once.
 * Revoked entries stay in the file (so a late delivery is reported as revoked, not as unknown) but never authenticate. */
function createAuth(home, diag) {
  const dir = path.join(home, 'gateway');
  fs.mkdirSync(dir, { recursive: true });
  const cfile = path.join(dir, 'clients.json'), wfile = path.join(dir, 'webhooks.json');
  let clients = readJson(cfile, []), webhooks = readJson(wfile, []);
  const saveC = () => atomicWrite(cfile, JSON.stringify(clients, null, 1), 0o600);
  const saveW = () => atomicWrite(wfile, JSON.stringify(webhooks, null, 1), 0o600);
  const fails = new Map(); // remote -> [timestamps]

  const bucket = (remote, id) => String(remote) + '|' + String(id || '?').slice(0, 48);
  function lockedOut(remote) {
    const t = Date.now(), w = (fails.get(remote) || []).filter((x) => t - x < 60000);
    fails.set(remote, w);
    return w.length >= 10;
  }
  function noteFail(remote, why) { const w = fails.get(remote) || []; w.push(Date.now()); fails.set(remote, w); diag.warn('auth.failed', { remote, why }); if (fails.size > 2000) fails.clear(); }

  const cleanName = (n) => { n = String(n || '').trim(); if (!/^[\w .:-]{2,60}$/.test(n)) throw err('BAD_REQUEST', 'name must be 2-60 characters (letters, digits, space, . _ : -)'); return n; };
  const pubC = (c) => ({ id: c.id, name: c.name, scopes: c.scopes, tools: c.tools, maxPerMinute: c.maxPerMinute, createdAt: c.createdAt, lastUsedAt: c.lastUsedAt || null, revokedAt: c.revokedAt || null });
  const pubW = (w) => ({ id: w.id, name: w.name, eventType: w.eventType, prompt: w.prompt, tools: w.tools, maxPerMinute: w.maxPerMinute, createdAt: w.createdAt, lastDeliveryAt: w.lastDeliveryAt || null, deliveries: w.deliveries || 0, revokedAt: w.revokedAt || null });

  return {
    clientsList: () => clients.map(pubC),
    webhooksList: () => webhooks.map(pubW),

    createClient(o, allowedTools) {
      if (clients.filter((c) => !c.revokedAt).length >= MAX_CLIENTS) throw err('BAD_REQUEST', 'too many active clients');
      const scopes = Array.isArray(o.scopes) && o.scopes.length ? o.scopes.map(String) : ['message'];
      const badScope = scopes.filter((s) => SCOPES.indexOf(s) < 0);
      if (badScope.length) throw err('BAD_REQUEST', 'unknown scopes: ' + badScope.join(', '));
      const tools = Array.isArray(o.tools) ? o.tools.map(String) : ['clock_now'];
      const badT = tools.filter((x) => (allowedTools || []).indexOf(x) < 0);
      if (badT.length) throw err('BAD_REQUEST', 'unknown tools: ' + badT.join(', '));
      const id = crypto.randomBytes(6).toString('hex'), secret = 'scg_' + id + '_' + crypto.randomBytes(24).toString('hex');
      const c = { id, name: cleanName(o.name), scopes, tools, maxPerMinute: Number(o.maxPerMinute) > 0 ? Math.min(Number(o.maxPerMinute), 600) : 30, hash: hex(sha(secret)), createdAt: now() };
      clients.push(c); saveC(); diag.info('client.created', { client: id, scopes });
      return Object.assign(pubC(c), { secret });
    },
    revokeClient(id) { const c = clients.find((x) => x.id === id); if (!c) throw err('NOT_FOUND', 'client not found'); c.revokedAt = c.revokedAt || now(); saveC(); diag.info('client.revoked', { client: id }); return pubC(c); },

    rotateClient(id) { const c = clients.find((x) => x.id === id && !x.revokedAt); if (!c) throw err('NOT_FOUND', 'client not found'); const secret = 'scg_' + id + '_' + crypto.randomBytes(24).toString('hex'); c.hash = hex(sha(secret)); c.rotatedAt = now(); saveC(); diag.info('client.rotated', { client: id }); return Object.assign(pubC(c), { secret }); },

    // Bearer authentication for the gateway listener. Returns the client, or throws { status }.
    authenticate(header, remote) {
      const claimed = /^Bearer\s+scg_([a-f0-9]{12})_/.exec(header || '');
      const bk = bucket(remote, claimed && claimed[1]);
      if (lockedOut(bk)) { diag.warn('auth.locked_out', { remote }); throw err('LOCKED', 'too many failed attempts; wait a minute', { status: 429 }); }
      const m = /^Bearer\s+(scg_([a-f0-9]{12})_[a-f0-9]{48})$/.exec(header || '');
      if (!m) { noteFail(bk, 'no or malformed credential'); throw err('UNAUTHENTICATED', 'authentication required', { status: 401 }); }
      const c = clients.find((x) => x.id === m[2]);
      if (!c || !safeEq(hex(sha(m[1])), c.hash)) { noteFail(bk, 'unknown client or wrong secret'); throw err('UNAUTHENTICATED', 'authentication required', { status: 401 }); }
      if (c.revokedAt) { noteFail(bk, 'revoked client'); throw err('UNAUTHENTICATED', 'authentication required', { status: 401 }); }
      c.lastUsedAt = now();
      return c;
    },
    requireScope(c, scope) { if (c.scopes.indexOf(scope) < 0) { diag.warn('auth.scope_denied', { client: c.id, scope }); throw err('FORBIDDEN', 'this credential does not have the "' + scope + '" scope', { status: 403 }); } },
    touchClients() { saveC(); },

    createWebhook(o, allowedTools) {
      if (webhooks.filter((w) => !w.revokedAt).length >= MAX_WEBHOOKS) throw err('BAD_REQUEST', 'too many active webhooks');
      const type = String(o.eventType || 'webhook.received');
      if (!/^[a-z][a-z0-9._-]{1,40}$/.test(type)) throw err('BAD_REQUEST', 'eventType must be 2-41 characters: lowercase letters, digits, . _ -');
      const prompt = String(o.prompt || 'Decide what, if anything, should be done about this event and report briefly.').slice(0, 2000);
      const tools = Array.isArray(o.tools) ? o.tools.map(String) : ['clock_now'];
      const badT = tools.filter((x) => (allowedTools || []).indexOf(x) < 0);
      if (badT.length) throw err('BAD_REQUEST', 'unknown tools: ' + badT.join(', '));
      const id = crypto.randomBytes(6).toString('hex'), secret = crypto.randomBytes(32).toString('hex');
      const w = { id, name: cleanName(o.name), eventType: type, prompt, tools, maxPerMinute: Number(o.maxPerMinute) > 0 ? Math.min(Number(o.maxPerMinute), 600) : 30, secret, createdAt: now(), deliveries: 0 };
      webhooks.push(w); saveW(); diag.info('webhook.created', { webhook: id, eventType: type });
      return Object.assign(pubW(w), { secret });
    },
    revokeWebhook(id) { const w = webhooks.find((x) => x.id === id); if (!w) throw err('NOT_FOUND', 'webhook not found'); w.revokedAt = w.revokedAt || now(); saveW(); diag.info('webhook.revoked', { webhook: id }); return pubW(w); },
    rotateWebhook(id) { const w = webhooks.find((x) => x.id === id && !x.revokedAt); if (!w) throw err('NOT_FOUND', 'webhook not found'); w.secret = crypto.randomBytes(32).toString('hex'); w.rotatedAt = now(); saveW(); diag.info('webhook.rotated', { webhook: id }); return Object.assign(pubW(w), { secret: w.secret }); },

    // Verify "x-sovereign-signature: t=<unix seconds>,v1=<hex hmac-sha256 over `t.body`>". Returns { webhook, signature }.
    verifyWebhook(id, header, raw, remote) {
      const bk = bucket(remote, 'wh:' + id);
      if (lockedOut(bk)) { diag.warn('auth.locked_out', { remote }); throw err('LOCKED', 'too many failed attempts; wait a minute', { status: 429 }); }
      const w = webhooks.find((x) => x.id === id);
      const m = /^t=(\d{9,12}),v1=([a-f0-9]{64})$/.exec(String(header || ''));
      const fail = (why) => { noteFail(bk, why); return err('UNAUTHENTICATED', 'invalid signature', { status: 401 }); };
      if (!w || w.revokedAt || !m) throw fail(!w ? 'unknown webhook' : w.revokedAt ? 'revoked webhook' : 'missing or malformed signature');
      if (Math.abs(Date.now() / 1000 - Number(m[1])) > SIG_TOLERANCE_S) throw fail('timestamp outside the ' + SIG_TOLERANCE_S + ' s window');
      const want = crypto.createHmac('sha256', w.secret).update(m[1] + '.').update(raw).digest('hex');
      if (!safeEq(want, m[2])) throw fail('signature mismatch');
      w.lastDeliveryAt = now(); w.deliveries = (w.deliveries || 0) + 1;
      return { webhook: w, signature: m[2] };
    },
    saveWebhooks: saveW,
    sign(secret, raw, tSeconds) { const t = String(tSeconds || Math.floor(Date.now() / 1000)); return 't=' + t + ',v1=' + crypto.createHmac('sha256', secret).update(t + '.').update(raw).digest('hex'); }
  };
}

module.exports = { createAuth, SCOPES };

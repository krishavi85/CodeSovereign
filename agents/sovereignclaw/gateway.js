'use strict';
const { createApiServer } = require('../shared/server');
const { err } = require('../shared/util');

const MAX_WEBHOOK_BODY = 64 * 1024;
const STATUS = { DISABLED: 403, RATE_LIMITED: 429, BUSY: 429, BAD_REQUEST: 400, FORBIDDEN: 403, UNAUTHENTICATED: 401, LOCKED: 429, NOT_FOUND: 404 };
const withStatus = (e) => { if (!e.status && STATUS[e.code]) e.status = STATUS[e.code]; return e; };

/* The authenticated gateway: a second HTTP listener, separate from the local control API and OFF unless config.gateway.enabled is true.
 * The "events" scope can read the status and result of any webhook-produced event. It binds to loopback only (put a reverse proxy in front for anything else). Everything except /gw/livez needs a credential:
 *   POST /gw/v1/messages              Bearer client secret with scope "message": routed to that client's own conversation
 *   GET  /gw/v1/events/:id            Bearer with scope "events": status of an event this credential's webhook/message produced
 *   POST /gw/v1/webhooks/:id          HMAC-SHA256 signature header (see auth.js); the body is delivered to the model as DATA
 * A message from a client may only use tools that are on BOTH the client's list and the "api" channel's list. */
function createGateway(rt, o) {
  const { auth, router, diag } = o;
  const events = rt.extra.events;
  const remoteOf = (c) => (c.req.socket && c.req.socket.remoteAddress) || 'unknown';
  const hookWindows = new Map();
  const hookRate = (id, max) => { const t = Date.now(), w = (hookWindows.get(id) || []).filter((x) => t - x < 60000); if (w.length >= max) { hookWindows.set(id, w); return false; } w.push(t); hookWindows.set(id, w); return true; };
  const wrap = (fn) => async (c) => { try { return await fn(c); } catch (e) { throw withStatus(e); } };

  const routes = [
    { method: 'GET', path: '/gw/livez', auth: false, handler: () => ({ ok: true, gateway: true }) },
    { method: 'POST', path: '/gw/v1/messages', auth: false, handler: wrap(async (c) => {
      const client = auth.authenticate(c.req.headers.authorization, remoteOf(c));
      auth.requireScope(client, 'message');
      if (typeof c.body.text !== 'string') throw err('BAD_REQUEST', 'text is required');
      const conv = String(c.body.conversation || 'default');
      if (!/^[\w.:-]{1,60}$/.test(conv)) throw err('BAD_REQUEST', 'conversation must be 1-60 characters (letters, digits, . _ : -)');
      const channel = 'api:' + client.id;
      const pol = router.channelPolicy('api');
      const tools = client.tools.filter((n) => pol.tools.indexOf(n) >= 0);
      try {
        const r = await router.handle({ channel, policyChannel: 'api', conversation: conv, sender: client.id, text: c.body.text, tools, maxPerMinute: client.maxPerMinute });
        return { status: r.status, text: r.text, runId: r.runId, sessionId: r.sessionId, error: r.error || null };
      } catch (e) { throw withStatus(e); }
    }) },
    { method: 'GET', path: '/gw/v1/events/:id', auth: false, handler: wrap(async (c) => {
      const client = auth.authenticate(c.req.headers.authorization, remoteOf(c));
      auth.requireScope(client, 'events');
      const e = events.get(c.params.id);
      if (!e || String(e.source).indexOf('webhook:') !== 0) throw err('NOT_FOUND', 'event not found');
      return { id: e.id, type: e.type, status: e.status, result: e.result || null, attempts: e.attempts };
    }) },
    { method: 'POST', path: '/gw/v1/webhooks/:id', auth: false, handler: wrap(async (c) => {
      const raw = c.req.rawBody || Buffer.alloc(0);
      if (raw.length > MAX_WEBHOOK_BODY) throw err('BAD_REQUEST', 'body larger than ' + MAX_WEBHOOK_BODY + ' bytes', { status: 413 });
      const { webhook, signature } = auth.verifyWebhook(c.params.id, c.req.headers['x-sovereign-signature'], raw, remoteOf(c));
      if (!hookRate(webhook.id, webhook.maxPerMinute)) { diag.warn('webhook.rate_limited', { webhook: webhook.id }); throw err('RATE_LIMITED', 'too many deliveries; slow down'); }
      // the queue holds the signature as its idempotency key, so a replayed delivery is acknowledged but not run twice
      const ev = events.enqueue(webhook.eventType, { webhook: webhook.id, body: c.body }, webhook.prompt, 'webhook:' + webhook.id, { key: 'wh:' + webhook.id + ':' + signature, tools: webhook.tools });
      auth.saveWebhooks();
      diag.info(ev.duplicate ? 'webhook.replayed' : 'webhook.accepted', { webhook: webhook.id, event: ev.id });
      c.send(202, { accepted: true, eventId: ev.id, duplicate: !!ev.duplicate });
      return undefined;
    }) }
  ];

  let api = null;
  return {
    async start(port) { api = createApiServer({ routes, token: 'unused-' + Math.random(), logger: rt.logger }); return api.listen(port); },
    async stop() { if (api) { await api.close(); api = null; } },
    get port() { return api ? api.port : 0; }
  };
}

module.exports = { createGateway, withStatus };

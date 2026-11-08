'use strict';
const fs = require('fs');
const path = require('path');
const { atomicWrite, readJson, now, err } = require('../shared/util');
const origins = require('./origins');

const MAX_ROUTES = 1000;
const MAX_PENDING_PER_ROUTE = 4;
const DEFAULT_CHANNEL = { enabled: true, tools: ['clock_now'], maxPerMinute: 10, maxTextChars: 4000 };
const SAFE_CLASSES = ['own', 'read'];

/* Session routing and channel permissions.
 *   route    = (channel, conversation) -> one session, kept across restarts (gateway/routes.json). Different channels or different
 *              conversations never share a session; /new in a channel starts a fresh session for that conversation only.
 *   channel  = config.channels[name] = { enabled, tools, maxPerMinute, maxTextChars }. `tools` is the whole list a message from that channel
 *              may use (default: clock_now only). A tool outside the registry, or of class command/network/external, is never granted.
 * Messages for one route are handled one at a time; a route with more than MAX_PENDING_PER_ROUTE waiting is told it is busy. */
function createRouter(rt, diag) {
  const file = path.join(rt.home, 'gateway', 'routes.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let routes = readJson(file, {});
  const chains = new Map();
  const windows = new Map();
  const save = () => atomicWrite(file, JSON.stringify(routes, null, 1));
  const keyOf = (channel, conv) => channel + '|' + conv;

  function channelPolicy(channel) {
    const c = Object.assign({}, DEFAULT_CHANNEL, ((rt.cfg.channels || {})[channel]) || {});
    const known = new Set(rt.registry.describe().filter((t) => SAFE_CLASSES.indexOf(t.perm) >= 0).map((t) => t.name));
    c.tools = (Array.isArray(c.tools) ? c.tools : []).filter((n) => known.has(n));
    return c;
  }

  function rateOk(channel, sender, max) {
    const k = channel + '|' + sender, t = Date.now();
    const w = (windows.get(k) || []).filter((x) => t - x < 60000);
    if (w.length >= max) { windows.set(k, w); return false; }
    w.push(t); windows.set(k, w);
    if (windows.size > 5000) for (const [kk, v] of windows) if (!v.length || t - v[v.length - 1] > 60000) windows.delete(kk);
    return true;
  }

  function resolve(channel, conv, create) {
    const k = keyOf(channel, conv);
    let r = routes[k];
    if (r && !rt.store.sessionMeta(r.sessionId)) r = null; // session was removed
    if (!r && create !== false) {
      if (Object.keys(routes).length >= MAX_ROUTES) {
        const oldest = Object.keys(routes).sort((a, b) => routes[a].lastAt.localeCompare(routes[b].lastAt))[0];
        delete routes[oldest];
      }
      const s = rt.store.createSession(channel + ':' + String(conv).slice(0, 40), { channel, conversation: String(conv).slice(0, 80) });
      r = routes[k] = { sessionId: s.id, channel, conversation: String(conv).slice(0, 80), createdAt: now(), lastAt: now(), count: 0 };
      save(); diag.info('route.created', { channel, session: s.id });
    }
    return r || null;
  }

  return {
    channelPolicy,
    resolve,
    list() { return Object.values(routes).map((r) => ({ channel: r.channel, conversation: r.conversation, sessionId: r.sessionId, count: r.count, createdAt: r.createdAt, lastAt: r.lastAt })); },
    reset(channel, conv) { const k = keyOf(channel, conv); if (routes[k]) { delete routes[k]; save(); diag.info('route.reset', { channel }); } return resolve(channel, conv); },

    /* One inbound message from a channel the caller has already authenticated. Returns { status, text, runId, sessionId } or throws
     * an error carrying `code` (DISABLED, RATE_LIMITED, BUSY, BAD_REQUEST). */
    async handle(m) {
      const pol = channelPolicy(m.policyChannel || m.channel);
      if (!pol.enabled) { diag.warn('message.refused', { channel: m.channel, reason: 'channel disabled' }); throw err('DISABLED', 'this channel is disabled'); }
      const text = String(m.text == null ? '' : m.text);
      if (!text.trim()) throw err('BAD_REQUEST', 'text is required');
      if (text.length > pol.maxTextChars) throw err('BAD_REQUEST', 'text is longer than ' + pol.maxTextChars + ' characters');
      if (!rateOk(m.channel, m.sender || m.conversation, m.maxPerMinute || pol.maxPerMinute)) { diag.warn('message.rate_limited', { channel: m.channel }); throw err('RATE_LIMITED', 'too many messages; slow down'); }
      const tools = m.tools ? pol.tools.filter((n) => m.tools.indexOf(n) >= 0) : pol.tools; // a client may narrow, never widen, the channel's list
      const k = keyOf(m.channel, m.conversation);
      const chain = chains.get(k) || { tail: Promise.resolve(), pending: 0 };
      if (chain.pending >= MAX_PENDING_PER_ROUTE) { diag.warn('message.busy', { channel: m.channel }); throw err('BUSY', 'this conversation has too many messages waiting'); }
      chain.pending++; chains.set(k, chain);
      const job = chain.tail.then(async () => {
        const route = resolve(m.channel, m.conversation);
        route.count++; route.lastAt = now(); save();
        const started = Date.now();
        const registry = rt.registry.subset(tools);
        const { promise } = rt.startRun(route.sessionId, '[channel: ' + m.channel + ']\n' + text, { registry, origin: origins.relayed(m.channel) }); // origin is fixed here, by the channel code path; m.origin from a caller is not read
        const r = await promise;
        diag.info('message.handled', { channel: m.channel, session: route.sessionId, status: r.status, ms: Date.now() - started, tools: tools.length });
        return Object.assign({ sessionId: route.sessionId }, r);
      });
      chain.tail = job.catch(() => {});
      try { return await job; } finally { chain.pending--; if (!chain.pending) chains.delete(k); }
    }
  };
}

module.exports = { createRouter, DEFAULT_CHANNEL };

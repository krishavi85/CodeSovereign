'use strict';
const fs = require('fs');
const path = require('path');
const { atomicWrite, readJson, now, err } = require('../shared/util');

const DEFAULT_BASE = 'https://api.telegram.org';
const CHUNK = 3800;
const AUTH_TEXT = 'I authorize SovereignClaw to connect to Telegram';

function baseOk(base) {
  let u; try { u = new URL(base); } catch (_) { return false; }
  if (u.origin === DEFAULT_BASE) return true;
  return (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]') && (u.protocol === 'http:' || u.protocol === 'https:'); // local test double
}

function chunks(text) {
  const out = []; let s = String(text || '');
  if (!s.trim()) return ['(no reply)'];
  while (s.length > CHUNK) { let cut = s.lastIndexOf('\n', CHUNK); if (cut < CHUNK / 2) cut = CHUNK; out.push(s.slice(0, cut)); s = s.slice(cut).replace(/^\n/, ''); }
  if (s) out.push(s);
  return out;
}

/* Telegram connector (Bot API, long polling). Nothing here runs until ALL of these are true:
 *   1. an administrator stored the bot token (control API; kept in <home>/secrets/telegram-token, 0600, never returned or logged)
 *   2. an administrator authorized the connection (control API) and said whether replies may be SENT (`send`) or only received
 *   3. config.channels.telegram.allowedChats lists at least one chat id
 * Only text messages from a listed chat are handled; everything else is ignored without a reply and counted. Replies go only to the chat
 * the message came from, as plain text. With send not authorized, replies are recorded in diagnostics as suppressed and nothing is sent. */
function createTelegram(rt, router, diag, o) {
  o = o || {};
  const dir = path.join(rt.home, 'gateway');
  const stateFile = path.join(dir, 'telegram-state.json');
  const authFile = path.join(dir, 'connections.json');
  const tokenFile = path.join(rt.home, 'secrets', 'telegram-token');
  let state = readJson(stateFile, { offset: 0 });
  let stopped = true, ctl = null, loop = null;
  const stats = { polls: 0, received: 0, handled: 0, ignored: 0, sent: 0, suppressed: 0, errors: 0, lastPollAt: null, lastError: null, running: false };
  const cfg = () => Object.assign({ allowedChats: [], pollSeconds: 25, apiBase: DEFAULT_BASE, commands: true }, (rt.cfg.channels || {}).telegram || {});
  const conns = () => readJson(authFile, {});
  const token = () => { try { return fs.readFileSync(tokenFile, 'utf8').trim(); } catch (_) { return process.env.SOVEREIGNCLAW_TELEGRAM_TOKEN || ''; } };
  const permission = () => (conns().telegram || {});

  async function api(method, body, signal) {
    const c = cfg();
    if (!baseOk(c.apiBase)) throw err('BAD_CONFIG', 'channels.telegram.apiBase must be https://api.telegram.org');
    const res = await fetch(c.apiBase.replace(/\/$/, '') + '/bot' + token() + '/' + method, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), signal });
    let j = null; try { j = await res.json(); } catch (_) { /* not JSON */ }
    if (!res.ok || !j || !j.ok) { const e = err('TELEGRAM_ERROR', 'Telegram ' + method + ' failed (HTTP ' + res.status + ')'); e.retryAfter = j && j.parameters && j.parameters.retry_after; e.httpStatus = res.status; throw e; }
    return j.result;
  }

  async function send(chatId, text) {
    const p = permission();
    if (!p.send) { stats.suppressed++; diag.info('telegram.reply_suppressed', { chat: chatId, chars: String(text).length, reason: 'sending is not authorized' }); return false; }
    for (const part of chunks(text)) {
      for (let attempt = 0; ; attempt++) {
        try { await api('sendMessage', { chat_id: chatId, text: part, disable_web_page_preview: true }, ctl && ctl.signal); stats.sent++; break; } catch (e) {
          if (e.httpStatus === 429 && attempt < 2) { await new Promise((r) => setTimeout(r, Math.min((e.retryAfter || 1) * 1000, 5000))); continue; }
          stats.errors++; stats.lastError = e.message; diag.error('telegram.send_failed', { chat: chatId, message: e.message }); return false;
        }
      }
    }
    diag.info('telegram.reply_sent', { chat: chatId });
    return true;
  }

  async function onUpdate(u) {
    const m = u && u.message;
    if (!m || typeof m.text !== 'string' || !m.chat) { stats.ignored++; return; }
    const chatId = m.chat.id, c = cfg();
    if (c.allowedChats.map(String).indexOf(String(chatId)) < 0) { stats.ignored++; diag.warn('telegram.ignored', { chat: chatId, reason: 'chat not on the allowlist' }); rt.audit.record({ tool: 'channel.inbound', decision: 'deny', ok: false, channel: 'telegram', sender: String(chatId) }); return; }
    if (m.chat.type !== 'private' && !c.allowGroups) { stats.ignored++; diag.warn('telegram.ignored', { chat: chatId, reason: 'group chats are not enabled' }); return; }
    stats.received++;
    const text = m.text.trim();
    if (c.commands && /^\/(start|help|new|status)(@\w+)?(\s|$)/.test(text)) {
      const cmd = /^\/(\w+)/.exec(text)[1];
      if (cmd === 'new') { router.reset('telegram', String(chatId)); await send(chatId, 'Started a new conversation.'); }
      else if (cmd === 'status') await send(chatId, 'SovereignClaw is running. Model: ' + rt.cfg.model + '.');
      else await send(chatId, 'SovereignClaw. Send a message to talk to me. /new starts a fresh conversation, /status shows my state.');
      stats.handled++; return;
    }
    try {
      const r = await router.handle({ channel: 'telegram', conversation: String(chatId), sender: String(m.from && m.from.id || chatId), text });
      stats.handled++;
      await send(chatId, r.status === 'done' ? r.text : 'I could not finish that (' + (r.error && r.error.code || r.status) + ').');
    } catch (e) {
      stats.errors++; stats.lastError = e.code || e.message;
      if (e.code === 'RATE_LIMITED' || e.code === 'BUSY') await send(chatId, 'Please slow down; try again in a minute.');
      else diag.error('telegram.handle_failed', { chat: chatId, code: e.code, message: e.message });
    }
  }

  async function poll() {
    let backoff = 1000;
    while (!stopped) {
      const c = cfg();
      try {
        const updates = await api('getUpdates', { offset: state.offset, timeout: c.pollSeconds, allowed_updates: ['message'] }, ctl.signal);
        stats.polls++; stats.lastPollAt = now(); backoff = 1000;
        for (const u of updates) {
          if (stopped) break;
          await onUpdate(u);
          state.offset = u.update_id + 1; atomicWrite(stateFile, JSON.stringify(state)); // after handling: a crash re-delivers at most the update in flight
        }
      } catch (e) {
        if (stopped || (e.name === 'AbortError')) break;
        stats.errors++; stats.lastError = e.message; diag.error('telegram.poll_failed', { message: e.message });
        await new Promise((r) => { const t = setTimeout(r, backoff); ctl.signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });
        backoff = Math.min(backoff * 2, 60000);
      }
    }
    stats.running = false;
  }

  function ready() {
    const p = permission(), c = cfg();
    if (!p.authorized) return { ok: false, reason: 'the connection has not been authorized' };
    if (!token()) return { ok: false, reason: 'no bot token stored' };
    if (!c.allowedChats.length) return { ok: false, reason: 'channels.telegram.allowedChats is empty' };
    if (!baseOk(c.apiBase)) return { ok: false, reason: 'channels.telegram.apiBase is not api.telegram.org' };
    if (c.enabled === false) return { ok: false, reason: 'channels.telegram.enabled is false' };
    return { ok: true };
  }

  return {
    ready,
    status() { const p = permission(); return { authorized: !!p.authorized, authorizedAt: p.authorizedAt || null, send: !!p.send, tokenStored: !!token(), allowedChats: cfg().allowedChats.length, ready: ready(), stats: Object.assign({}, stats), offset: state.offset }; },
    setToken(t) {
      t = String(t || '').trim();
      if (!/^\d{5,12}:[\w-]{20,60}$/.test(t)) throw err('BAD_REQUEST', 'that does not look like a Telegram bot token');
      fs.mkdirSync(path.dirname(tokenFile), { recursive: true }); atomicWrite(tokenFile, t, 0o600); diag.info('telegram.token_stored', {});
    },
    clearToken() { try { fs.unlinkSync(tokenFile); } catch (_) { /* none */ } diag.info('telegram.token_removed', {}); },
    authorize(o2) {
      if (!o2 || o2.confirm !== AUTH_TEXT) throw err('BAD_REQUEST', 'send {"confirm":"' + AUTH_TEXT + '","send":true|false} to authorize');
      const all = conns(); all.telegram = { authorized: true, authorizedAt: now(), send: o2.send === true }; atomicWrite(authFile, JSON.stringify(all, null, 1), 0o600);
      diag.info('telegram.authorized', { send: o2.send === true });
      return this.status();
    },
    revoke() { const all = conns(); all.telegram = { authorized: false, revokedAt: now(), send: false }; atomicWrite(authFile, JSON.stringify(all, null, 1), 0o600); diag.info('telegram.revoked', {}); this.stop(); return this.status(); },
    start() {
      const r = ready();
      if (!r.ok) { diag.info('telegram.not_started', { reason: r.reason }); return false; }
      if (!stopped) return true;
      stopped = false; ctl = new AbortController(); stats.running = true;
      loop = poll().catch((e) => diag.error('telegram.loop_crashed', { message: e.message }));
      diag.info('telegram.started', { send: !!permission().send });
      return true;
    },
    async stop() { if (stopped && !loop) return; stopped = true; if (ctl) ctl.abort(); if (loop) await loop; loop = null; stats.running = false; },
    // test hook: handle one update without polling
    _onUpdate: onUpdate
  };
}

module.exports = { createTelegram, AUTH_TEXT, chunks, baseOk };

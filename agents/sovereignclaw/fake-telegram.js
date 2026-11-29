'use strict';
/* A stand-in for the Telegram Bot API used ONLY by automated tests (loopback). It records every call so tests can prove what was and was not sent. */
const http = require('http');

function startFakeTelegram() {
  const state = { updates: [], sent: [], calls: [], token: null, rateLimitNext: 0, failPolls: 0, nextId: 1 };
  const srv = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', async () => {
      const m = /^\/bot([^/]+)\/(\w+)$/.exec(req.url);
      const send = (s, j) => { const b = JSON.stringify(j); res.writeHead(s, { 'content-type': 'application/json' }); res.end(b); };
      if (!m) return send(404, { ok: false });
      let body = {}; try { body = JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch (_) { /* empty */ }
      state.token = m[1]; state.calls.push({ method: m[2], body });
      if (m[2] === 'getUpdates') {
        if (state.failPolls > 0) { state.failPolls--; return send(500, { ok: false }); }
        const off = body.offset || 0;
        let list = state.updates.filter((u) => u.update_id >= off);
        if (!list.length) { await new Promise((r) => setTimeout(r, 60)); list = state.updates.filter((u) => u.update_id >= off); }
        return send(200, { ok: true, result: list });
      }
      if (m[2] === 'sendMessage') {
        if (state.rateLimitNext > 0) { state.rateLimitNext--; return send(429, { ok: false, parameters: { retry_after: 0 } }); }
        state.sent.push({ chat_id: body.chat_id, text: body.text });
        return send(200, { ok: true, result: { message_id: state.sent.length } });
      }
      return send(404, { ok: false });
    });
  });
  const api = {
    state,
    say(chatId, text, o) { const u = { update_id: state.nextId++, message: { message_id: state.nextId, text, chat: { id: chatId, type: (o && o.type) || 'private' }, from: { id: (o && o.from) || chatId } } }; state.updates.push(u); return u; },
    close: () => new Promise((r) => { srv.close(() => r()); srv.closeAllConnections && srv.closeAllConnections(); })
  };
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => { api.url = 'http://127.0.0.1:' + srv.address().port; resolve(api); }));
}

module.exports = { startFakeTelegram };

'use strict';
/* Minimal client for a LOCAL Ollama server. This is the only Dual-Brain file that opens a socket, and it can only reach 127.0.0.1.
 *   - fixed host (loopback), port 11434 unless a test passes another loopback port; no environment variable, no URL from the page;
 *   - only read/generate endpoints: /api/version, /api/tags, /api/ps, /api/chat. There is NO pull, create, copy, delete or push call in this file:
 *     this client cannot download, replace or remove a model (a static test checks that);
 *   - bounded: response size, wall-clock timeout, cancellation through an AbortSignal;
 *   - the model's "thinking" text is counted but never returned, stored or fed to anything else. */
const http = require('http');

const HOST = '127.0.0.1';
const DEFAULT_PORT = 11434;
const MAX_JSON_BYTES = 2 * 1024 * 1024;       // for version / tags / ps
const MAX_OUTPUT_CHARS = 60000;               // generated text per call
const err = (code, msg) => { const e = new Error(msg); e.code = code; return e; };

function createOllama(opts) {
  const port = (opts && opts.port) || DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw err('BAD_CONFIG', 'invalid port');
  const request = (method, pathName, body, { signal, timeoutMs, onLine } = {}) => new Promise((resolve, reject) => {
    let settled = false; const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: HOST, port, method, path: pathName, headers: payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}, agent: false }, (res) => {
      if (res.statusCode !== 200) { let b = ''; res.on('data', (c) => { if (b.length < 400) b += c; }); res.on('end', () => done(reject, err('OLLAMA_HTTP', 'Ollama answered ' + res.statusCode + ': ' + b.slice(0, 160)))); return; }
      let total = 0; let buf = ''; const chunks = [];
      res.setEncoding('utf8');
      res.on('data', (c) => {
        total += Buffer.byteLength(c);
        if (onLine) {
          buf += c; let i;
          while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) { try { if (onLine(JSON.parse(line)) === false) { req.destroy(); return; } } catch (e) { if (e && e.code) { req.destroy(); return done(reject, e); } done(reject, err('OLLAMA_PROTOCOL', 'unreadable line from Ollama')); req.destroy(); return; } } }
          if (buf.length > 200000) { req.destroy(); done(reject, err('OLLAMA_PROTOCOL', 'line too long')); }
        } else { if (total > MAX_JSON_BYTES) { req.destroy(); return done(reject, err('OLLAMA_PROTOCOL', 'response too large')); } chunks.push(c); }
      });
      res.on('end', () => { if (onLine) done(resolve, null); else { try { done(resolve, JSON.parse(chunks.join(''))); } catch (_) { done(reject, err('OLLAMA_PROTOCOL', 'unreadable response from Ollama')); } } });
      res.on('error', (e) => done(reject, err('OLLAMA_UNREACHABLE', e.message)));
    });
    req.on('error', (e) => done(reject, signal && signal.aborted ? err('CANCELLED', 'cancelled') : err(e.code === 'ECONNREFUSED' ? 'OLLAMA_NOT_RUNNING' : 'OLLAMA_UNREACHABLE', 'cannot reach the local model server (' + (e.code || e.message) + ')')));
    const timer = timeoutMs ? setTimeout(() => { req.destroy(); done(reject, err('TIMEOUT', 'the model server did not finish within ' + Math.round(timeoutMs / 1000) + ' s')); }, timeoutMs) : null;
    const abort = () => { req.destroy(); done(reject, err('CANCELLED', 'cancelled')); };
    req.on('close', () => { if (timer) clearTimeout(timer); if (signal) signal.removeEventListener('abort', abort); if (!settled) done(resolve, null); });
    if (signal) { if (signal.aborted) return abort(); signal.addEventListener('abort', abort, { once: true }); }
    if (payload) req.write(payload);
    req.end();
  });

  const version = async () => { const r = await request('GET', '/api/version', undefined, { timeoutMs: 5000 }); return typeof r.version === 'string' ? r.version.slice(0, 40) : null; };
  const tags = async () => { const r = await request('GET', '/api/tags', undefined, { timeoutMs: 10000 }); return (Array.isArray(r.models) ? r.models : []).map((m) => ({ name: String(m.name || m.model), size: Number(m.size) || 0, digest: String(m.digest || '').slice(0, 64) })); };
  const ps = async () => { const r = await request('GET', '/api/ps', undefined, { timeoutMs: 5000 }); return (Array.isArray(r.models) ? r.models : []).map((m) => ({ name: String(m.name || m.model), sizeBytes: Number(m.size) || 0, sizeVramBytes: Number(m.size_vram) || 0 })); };

  /* chat({ model, messages, format, options, think, keepAlive }, { signal, timeoutMs, onProgress }) -> { content, thinkingChars, evalCount, totalMs, truncated } */
  async function chat(req, io) {
    const started = Date.now(); let content = ''; let thinkingChars = 0; let evalCount = 0; let truncated = false; let doneSeen = false;
    const body = { model: req.model, messages: req.messages, stream: true, options: req.options || {}, keep_alive: req.keepAlive == null ? '30s' : req.keepAlive };
    if (req.format) body.format = req.format;
    if (req.think !== undefined) body.think = req.think;
    await request('POST', '/api/chat', body, {
      signal: io && io.signal, timeoutMs: (io && io.timeoutMs) || 600000,
      onLine: (msg) => {
        if (msg.error) throw err('OLLAMA_MODEL_ERROR', String(msg.error).slice(0, 200));
        const m = msg.message || {};
        if (typeof m.thinking === 'string') thinkingChars += m.thinking.length;
        if (typeof m.content === 'string' && m.content) { content += m.content; if (content.length > MAX_OUTPUT_CHARS) { truncated = true; return false; } }
        if (io && io.onProgress && (m.content || m.thinking)) { try { io.onProgress({ chars: content.length, thinkingChars }); } catch (_) { /* a progress sink must never break generation */ } }
        if (msg.done) { doneSeen = true; evalCount = Number(msg.eval_count) || 0; }
        return true;
      }
    });
    if (truncated) throw err('OUTPUT_TOO_LARGE', 'the model produced more than ' + MAX_OUTPUT_CHARS + ' characters');
    if (!doneSeen) throw err('OLLAMA_PROTOCOL', 'the stream ended before the model finished');
    return { content, thinkingChars, evalCount, totalMs: Date.now() - started };
  }

  /* Ask the server to drop a model from memory, then CONFIRM through /api/ps (the HTTP status alone proves nothing). Returns true when it is gone. */
  async function unload(model, waitMs) {
    try { await request('POST', '/api/chat', { model, messages: [], keep_alive: 0, stream: false }, { timeoutMs: 15000 }); } catch (_) { /* confirmed (or not) below */ }
    const end = Date.now() + (waitMs || 10000);
    for (;;) {
      try { if (!(await ps()).some((m) => m.name === model || m.name.split(':')[0] === model)) return true; } catch (_) { /* keep trying until the deadline */ }
      if (Date.now() > end) return false;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return { version, tags, ps, chat, unload, host: HOST, port };
}

module.exports = { createOllama, HOST, DEFAULT_PORT, MAX_OUTPUT_CHARS };

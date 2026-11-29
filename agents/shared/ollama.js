'use strict';
const { err, sleep, uid } = require('./util');

/* Model provider for a local Ollama server (also works with anything that speaks the same /api/chat NDJSON stream).
 * Provider interface used by the run loop:
 *   chat({messages, tools, signal, onDelta, options}) -> {text, toolCalls:[{id,name,arguments}], usage, recoveredFromText}
 *   health() -> {ok, modelPresent, models, ms, error?}
 *   info()   -> {contextLength, ...}
 * Errors carry a code: PROVIDER_UNREACHABLE, PROVIDER_HTTP, PROVIDER_TIMEOUT, PROVIDER_MODEL_MISSING, PROVIDER_ERROR, PROVIDER_TRUNCATED, ABORTED. */

function toWire(m) {
  if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length) {
    return { role: 'assistant', content: m.content || '', tool_calls: m.tool_calls.map((c) => ({ function: { name: c.name, arguments: c.arguments && typeof c.arguments === 'object' ? c.arguments : {} } })) };
  }
  if (m.role === 'tool') return { role: 'tool', content: String(m.content == null ? '' : m.content), tool_name: m.name };
  return { role: m.role, content: String(m.content == null ? '' : m.content) };
}

// some models print the tool call as JSON text instead of using the tool-call field; accept it only when the whole reply is one such object naming a known tool
function callFromText(text, tools) {
  if (!text || !tools || !tools.length) return null;
  let s = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(s);
  if (fence) s = fence[1].trim();
  if (s[0] !== '{' || s[s.length - 1] !== '}') return null;
  let o;
  try { o = JSON.parse(s); } catch (_) { return null; }
  const name = o && (o.name || o.tool || (o.function && o.function.name));
  let args = o && (o.arguments || o.parameters || (o.function && o.function.arguments) || {});
  if (typeof name !== 'string' || !tools.some((t) => t.name === name)) return null;
  if (typeof args === 'string') { try { args = JSON.parse(args); } catch (_) { return null; } }
  if (!args || typeof args !== 'object') return null;
  return { id: uid('call'), name, arguments: args };
}

// several calls written as text, one JSON object per line (what some models do instead of native calls); every line must be a valid call to a known tool
function callsFromText(text, tools) {
  if (!text || !tools || !tools.length) return null;
  let s = text.trim();
  if (s.startsWith('```') && s.endsWith('```') && s.length > 6) s = s.slice(3, -3).replace(/^json/, '').trim();
  const one = callFromText(s, tools);
  if (one) return [one];
  const parts = s.split(String.fromCharCode(10)).map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2 || parts.length > 8) return null;
  const out = [];
  for (const p of parts) { const c = callFromText(p, tools); if (!c) return null; out.push(c); }
  return out;
}

// anything that looks like the model TRIED to call a tool in text (used only to refuse to call it a finished answer, never to execute)
function looksLikeCall(text, tools) {
  if (!text || !tools || !tools.length) return null;
  if (/<tool_call>/.test(text)) return 'unknown';
  for (const t of tools) if (new RegExp('"name"[ ]*:[ ]*"' + t.name + '"').test(text)) return t.name;
  return null;
}

function createOllamaProvider(cfg) {
  const c = Object.assign({ toolCallMode: 'native', baseUrl: 'http://127.0.0.1:11434', model: '', timeoutMs: 180000, firstTokenMs: 180000, idleMs: 60000, retries: 2, backoffMs: 300, numCtx: 8192, temperature: 0.2, keepAlive: '10m' }, cfg || {});
  const base = c.baseUrl.replace(/\/+$/, '');
  const doFetch = c.fetch || fetch;

  async function once(body, signal, onDelta, toolSpecs) {
    const ctl = new AbortController();
    let external = false, timedOut = false, streamed = false;
    if (signal) {
      if (signal.aborted) throw err('ABORTED', 'aborted');
      signal.addEventListener('abort', () => { external = true; ctl.abort(); }, { once: true });
    }
    const total = setTimeout(() => { timedOut = true; ctl.abort(); }, c.timeoutMs);
    let idle;
    const arm = (ms) => { clearTimeout(idle); idle = setTimeout(() => { timedOut = true; ctl.abort(); }, ms); };
    const classify = (e) => {
      if (external) return err('ABORTED', 'aborted');
      if (timedOut) return err('PROVIDER_TIMEOUT', 'the model did not answer in time', { retryable: !streamed });
      return err('PROVIDER_UNREACHABLE', 'cannot reach the model server at ' + base + ' (' + (e && (e.cause && e.cause.code || e.message)) + ')', { retryable: !streamed });
    };
    const tStart = Date.now(); // time to first token counts from the request, including the server's prompt processing
    try {
      arm(c.firstTokenMs);
      let res;
      try { res = await doFetch(base + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal }); } catch (e) { throw classify(e); }
      if (!res.ok) {
        let t = ''; try { t = (await res.text()).slice(0, 300); } catch (_) { /* ignore */ }
        if (res.status === 404 && /model/i.test(t)) throw err('PROVIDER_MODEL_MISSING', 'model "' + c.model + '" is not available on the server: ' + t);
        throw err('PROVIDER_HTTP', 'model server answered HTTP ' + res.status + ' ' + t, { status: res.status, retryable: res.status >= 500 });
      }
      let text = '', calls = [], usage = null, done = false, buf = '', ttftMs = null;
      const dec = new TextDecoder();
      const handle = (line) => {
        if (!line.trim()) return;
        let o; try { o = JSON.parse(line); } catch (_) { throw err('PROVIDER_ERROR', 'unreadable stream line from the model server'); }
        if (o.error) throw err('PROVIDER_ERROR', 'model server error: ' + String(o.error).slice(0, 300));
        const m = o.message || {};
        if (m.content) { if (ttftMs == null) ttftMs = Date.now() - tStart; text += m.content; streamed = true; if (onDelta) onDelta(m.content); }
        for (const tc of m.tool_calls || []) {
          const f = tc.function || {};
          let a = f.arguments;
          if (typeof a === 'string') { try { a = JSON.parse(a); } catch (_) { a = {}; } }
          calls.push({ id: uid('call'), name: f.name, arguments: a || {} }); streamed = true;
        }
        if (o.done) { done = true; usage = { promptTokens: o.prompt_eval_count || 0, completionTokens: o.eval_count || 0, totalMs: o.total_duration ? Math.round(o.total_duration / 1e6) : null, loadMs: o.load_duration ? Math.round(o.load_duration / 1e6) : null, promptEvalMs: o.prompt_eval_duration ? Math.round(o.prompt_eval_duration / 1e6) : null, evalMs: o.eval_duration ? Math.round(o.eval_duration / 1e6) : null }; }
      };
      try {
        for await (const chunk of res.body) {
          arm(c.idleMs);
          buf += dec.decode(chunk, { stream: true });
          let i;
          while ((i = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 1); }
        }
        buf += dec.decode();
        if (buf.trim()) handle(buf);
      } catch (e) { if (typeof e.code === 'string' && e.code.indexOf('PROVIDER_') === 0) throw e; throw classify(e); }
      if (!done) throw err('PROVIDER_TRUNCATED', 'the model stream ended early', { retryable: !streamed });
      // Native mode (default): only structured tool_calls from the server are calls. A reply that merely LOOKS like a call is reported as
      // unparsedToolCall and is never executed. 'text-fallback' mode accepts exactly one well-formed JSON call naming a known tool; it goes
      // through the same validation and permission checks as a native call and is flagged recoveredFromText.
      let recovered = false, unparsed = null;
      if (!calls.length) {
        const tcs = callsFromText(text, toolSpecs);
        if (tcs && c.toolCallMode === 'text-fallback') { calls = tcs; text = ''; recovered = true; }
        else { const lk = looksLikeCall(text, toolSpecs); if (tcs || lk) unparsed = { name: (tcs && tcs[0].name) || lk }; }
      }
      return { text, toolCalls: calls, usage, ttftMs, recoveredFromText: recovered, unparsedToolCall: unparsed, nativeCalls: recovered ? 0 : calls.length };
    } finally { clearTimeout(total); clearTimeout(idle); }
  }

  return {
    kind: 'ollama', model: c.model, baseUrl: base, toolCallMode: c.toolCallMode,
    async chat(req) {
      const body = {
        model: c.model, stream: true, keep_alive: c.keepAlive,
        messages: (req.messages || []).map(toWire),
        options: Object.assign({ temperature: c.temperature, num_ctx: c.numCtx }, req.options || {})
      };
      if (req.format) body.format = req.format;
      if (req.tools && req.tools.length) body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
      for (let attempt = 0; ; attempt++) {
        try { return await once(body, req.signal, req.onDelta, req.tools); } catch (e) {
          if (e.retryable && attempt < c.retries) { await sleep(c.backoffMs * Math.pow(2, attempt), req.signal); continue; }
          throw e;
        }
      }
    },
    // who this is: used to key measured capabilities (provider, model, digest, runtime version)
    async identity() {
      const get = async (p, init) => { const res = await doFetch(base + p, Object.assign({ signal: AbortSignal.timeout(8000) }, init || {})); if (!res.ok) throw err('PROVIDER_HTTP', p + ' HTTP ' + res.status); return res.json(); };
      const [ver, tags, show] = await Promise.all([
        get('/api/version').catch(() => ({})),
        get('/api/tags').catch(() => ({ models: [] })),
        get('/api/show', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: c.model }) }).catch(() => ({}))
      ]);
      const tag = (tags.models || []).find((m) => m.name === c.model || m.name === c.model + ':latest');
      const mi = show.model_info || {}; const key = Object.keys(mi).find((k) => /\.context_length$/.test(k));
      const d = show.details || {};
      return { provider: 'ollama', model: c.model, digest: tag ? tag.digest : null, runtimeVersion: ver.version || null, family: d.family || null, parameterSize: d.parameter_size || null, quantization: d.quantization_level || null, modelContext: key ? mi[key] : null, advertised: show.capabilities || [], numCtx: c.numCtx };
    },
    // what the server currently has loaded for this model (memory), or null
    async ps() {
      try {
        const res = await doFetch(base + '/api/ps', { signal: AbortSignal.timeout(5000) }); if (!res.ok) return null;
        const j = await res.json(); const m = (j.models || []).find((x) => x.name === c.model || x.name === c.model + ':latest');
        return m ? { sizeBytes: m.size, sizeVramBytes: m.size_vram || 0, contextLength: m.context_length || null } : null;
      } catch (_) { return null; }
    },
    // ask the server to drop the model from memory (so the next call measures a cold start)
    async unload() {
      try { const res = await doFetch(base + '/api/generate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: c.model, keep_alive: 0 }), signal: AbortSignal.timeout(15000) }); await res.text(); return res.ok; } catch (_) { return false; }
    },
    async health() {
      const t0 = Date.now();
      try {
        const res = await doFetch(base + '/api/tags', { signal: AbortSignal.timeout(5000) });
        if (!res.ok) return { ok: false, ms: Date.now() - t0, error: 'HTTP ' + res.status };
        const j = await res.json();
        const names = (j.models || []).map((m) => m.name);
        return { ok: true, ms: Date.now() - t0, models: names, modelPresent: names.indexOf(c.model) >= 0 || names.indexOf(c.model + ':latest') >= 0 };
      } catch (e) { return { ok: false, ms: Date.now() - t0, error: String(e.cause && e.cause.code || e.message) }; }
    },
    async info() {
      try {
        const res = await doFetch(base + '/api/show', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: c.model }), signal: AbortSignal.timeout(8000) });
        if (!res.ok) return { contextLength: null, error: 'HTTP ' + res.status };
        const j = await res.json();
        const mi = j.model_info || {};
        const key = Object.keys(mi).find((k) => /\.context_length$/.test(k));
        return { contextLength: key ? mi[key] : null, capabilities: j.capabilities || [], family: j.details && j.details.family, parameterSize: j.details && j.details.parameter_size, configuredNumCtx: c.numCtx };
      } catch (e) { return { contextLength: null, error: String(e.message) }; }
    }
  };
}

module.exports = { createOllamaProvider, callFromText, callsFromText, looksLikeCall, toWire };

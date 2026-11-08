'use strict';
/* A scripted stand-in for an Ollama server, used ONLY by automated tests (it is a mock, so tests using it are not evidence of live-model behavior).
 * It speaks the real /api/tags, /api/show and streaming /api/chat wire format. What it replies depends on keywords in the last user message. */
const http = require('http');

function startFakeOllama(opts) {
  const o = opts || {};
  const state = { calls: 0, bodies: [], failNext: 0, hang: false, tokenDelayMs: 100, native: true, probe: 'native', digest: 'sha256:fakedigest0001', version: '0.0.0-fake' };
  const srv = http.createServer((req, res) => {
    const send = (s, j) => { const b = JSON.stringify(j); res.writeHead(s, { 'content-type': 'application/json' }); res.end(b); };
    if (req.url === '/api/version') return send(200, { version: state.version });
    if (req.url === '/api/ps') return send(200, { models: [{ name: o.model || 'fake:1b', size: 1048576 * 100, size_vram: 0, context_length: 4096 }] });
    if (req.url === '/api/tags') return send(200, { models: [{ name: o.model || 'fake:1b', digest: state.digest }] });
    if (req.url === '/api/show') return send(200, { model_info: { 'fake.context_length': 4096 }, capabilities: ['tools'], details: { family: 'fake', parameter_size: '1B', quantization_level: 'Q0' } });
    if (req.url !== '/api/chat') return send(404, { error: 'nope' });
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', async () => {
      state.calls++;
      let body; try { body = JSON.parse(Buffer.concat(parts).toString()); } catch (_) { return send(400, { error: 'bad json' }); }
      state.bodies.push(body);
      if (state.failNext > 0) { state.failNext--; return send(500, { error: 'injected failure' }); }
      if (state.hang) return; // never answers
      const msgs = body.messages || [];
      const last = msgs[msgs.length - 1] || {};
      const isSpecialist = /^You are a (research specialist|critical reviewer|summarizer)/.test((msgs[0] || {}).content || '');
      const line = (j) => res.write(JSON.stringify(j) + '\n');
      const done = (extra) => line(Object.assign({ model: body.model, message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: Math.max(10, Math.ceil(msgs.reduce((a, m) => a + String(m.content || '').length, 0) / 3.5)), eval_count: 5, total_duration: 1e6, load_duration: 0 }, extra));
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const say = async (text, slow) => {
        const toks = text.split(/(?<= )/);
        for (const t of toks) { line({ model: body.model, message: { role: 'assistant', content: t }, done: false }); if (slow) await new Promise((r) => setTimeout(r, state.tokenDelayMs)); }
        done();
        res.end();
      };
      const call = (name, args) => { if (!state.native) return say(JSON.stringify({ name, arguments: args })); line({ model: body.model, message: { role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] }, done: false }); done(); res.end(); };
      const calls = (list, perChunk) => { if (!state.native) return say(JSON.stringify(list[0])); if (perChunk) for (const c of list) line({ model: body.model, message: { role: 'assistant', content: '', tool_calls: [{ function: { name: c.name, arguments: c.arguments } }] }, done: false }); else line({ model: body.model, message: { role: 'assistant', content: '', tool_calls: list.map((c) => ({ function: { name: c.name, arguments: c.arguments } })) }, done: false }); done(); res.end(); };
      if (msgs.some((m) => m.role === 'user' && /BADLOOP/.test(m.content || ''))) return call('read_file', {});
      if (last.role === 'tool') return say('Tool said: ' + msgs.filter((m) => m.role === 'tool').map((m) => String(m.content).slice(0, 120)).join(' | '));
      const u = String(last.content || '');
      if (isSpecialist) return say('specialist says hi');
      let m;
      if (/Count from 1 to/.test(u)) return say(Array.from({ length: 12 }, (_, i) => i + 1).join(' ') + ' ', true);
      if (/very long story/.test(u)) { const n = 400; return say(Array.from({ length: n }, (_, i) => 'word' + i).join(' ') + ' ', true); }
      if ((m = /vault code is (K[0-9]+)/.exec(u))) return say(state.probe === 'none' ? 'I do not know' : m[1]);
      if (/Invent .* JSON object/.test(u)) return say(state.probe === 'none' ? 'Sure! Here is a person.' : JSON.stringify({ name: 'Ada', age: 36, tags: ['a', 'b'] }));
      if ((m = /What is ([0-9]+) plus ([0-9]+)?/.exec(u)) && (body.tools || []).some((t) => t.function && t.function.name === 'probe_add')) {
        if (state.probe === 'none') return say(String(Number(m[1]) + Number(m[2])));
        if (state.probe === 'text') return say(JSON.stringify({ name: 'probe_add', arguments: { a: Number(m[1]), b: Number(m[2]) } }));
        return call('probe_add', { a: Number(m[1]), b: Number(m[2]) });
      }
      if ((m = /I need two sums: ([0-9]+) plus ([0-9]+), and also ([0-9]+) plus ([0-9]+)/.exec(u)) && (body.tools || []).some((t) => t.function && t.function.name === 'probe_add')) {
        if (state.probe !== 'native') return say('I will add them.');
        return calls([{ name: 'probe_add', arguments: { a: Number(m[1]), b: Number(m[2]) } }, { name: 'probe_add', arguments: { a: Number(m[3]), b: Number(m[4]) } }], false);
      }
      if (/SLOW/.test(u)) { const n = 200; return say(Array.from({ length: n }, (_, i) => 'word' + i).join(' ') + ' ', true); }
      if ((m = /MULTI ([^ ]+) ([^ ]+)/.exec(u))) return calls([{ name: 'read_file', arguments: { path: m[1] } }, { name: 'read_file', arguments: { path: m[2] } }], false);
      if (/SPLITCALL/.test(u)) { line({ model: body.model, message: { role: 'assistant', content: 'checking. ' }, done: false }); return calls([{ name: 'clock_now', arguments: {} }, { name: 'clock_now', arguments: {} }], true); }
      if (/MANY/.test(u)) return calls(Array.from({ length: 12 }, (_, i) => ({ name: 'read_file', arguments: { path: '/no-such-file-' + i } })), false);
      if (/BADARGS/.test(u)) return call('read_file', {});
      if (/STRARGS/.test(u)) { line({ model: body.model, message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'clock_now', arguments: '{}' } }] }, done: false }); done(); return res.end(); }
      if (/TEXTMULTI/.test(u)) return say(['{"name":"clock_now","arguments":{}}', '{"name":"clock_now","arguments":{}}'].join(String.fromCharCode(10)));
      if (/TEXTPROSE/.test(u)) return say('Sure, I will call {"name": "clock_now", "arguments": {}} for you now.');
      if (/TEXTCALL/.test(u)) return say('{"name":"clock_now","arguments":{}}');
      if (/TIME/.test(u)) return call('clock_now', {});
      if ((m = /READ (\S+)/.exec(u))) return call('read_file', { path: m[1] });
      if ((m = /REMEMBER (.+)$/.exec(u))) return call('memory_propose', { text: m[1] });
      if ((m = /RECALL (.+)$/.exec(u))) return call('memory_search', { query: m[1] });
      if (/DELEGATE/.test(u)) return call('delegate_task', { role: 'researcher', task: 'find out about the project' });
      if (/SHELL/.test(u)) return call('run_shell', { command: 'whoami' });
      if (/LOOP/.test(u)) return call('clock_now', {});
      return say('echo: ' + u.slice(0, 200));
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({
    url: 'http://127.0.0.1:' + srv.address().port, state,
    close: () => new Promise((r) => { srv.close(() => r()); srv.closeAllConnections && srv.closeAllConnections(); })
  })));
}

module.exports = { startFakeOllama };

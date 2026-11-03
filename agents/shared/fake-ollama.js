'use strict';
/* A scripted stand-in for an Ollama server, used ONLY by automated tests (it is a mock, so tests using it are not evidence of live-model behavior).
 * It speaks the real /api/tags, /api/show and streaming /api/chat wire format. What it replies depends on keywords in the last user message. */
const http = require('http');

function startFakeOllama(opts) {
  const o = opts || {};
  const state = { calls: 0, bodies: [], failNext: 0, hang: false, tokenDelayMs: 100 };
  const srv = http.createServer((req, res) => {
    const send = (s, j) => { const b = JSON.stringify(j); res.writeHead(s, { 'content-type': 'application/json' }); res.end(b); };
    if (req.url === '/api/tags') return send(200, { models: [{ name: o.model || 'fake:1b' }] });
    if (req.url === '/api/show') return send(200, { model_info: { 'fake.context_length': 4096 }, capabilities: ['tools'], details: { family: 'fake', parameter_size: '1B' } });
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
      const done = (extra) => line(Object.assign({ model: body.model, message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 10, eval_count: 5, total_duration: 1e6, load_duration: 0 }, extra));
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const say = async (text, slow) => {
        const toks = text.split(/(?<= )/);
        for (const t of toks) { line({ model: body.model, message: { role: 'assistant', content: t }, done: false }); if (slow) await new Promise((r) => setTimeout(r, state.tokenDelayMs)); }
        done();
        res.end();
      };
      const call = (name, args) => { line({ model: body.model, message: { role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] }, done: false }); done(); res.end(); };
      if (last.role === 'tool') return say('Tool said: ' + String(last.content).slice(0, 200));
      const u = String(last.content || '');
      if (isSpecialist) return say('specialist says hi');
      let m;
      if (/SLOW/.test(u)) { const n = 200; return say(Array.from({ length: n }, (_, i) => 'word' + i).join(' ') + ' ', true); }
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

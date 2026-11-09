'use strict';
/* Live check of the Sovereign agents as the app runs them: electron/lib/sovereign-manager.js starts the REAL SovereignMind and SovereignClaw processes against the REAL local Ollama.
 * It runs under plain Node (not inside Electron's window), in a disposable folder, on free ports, and changes nothing outside that folder. It does not touch the user's own agent folders.
 *
 *   node scripts/app-agents-live-check.js [--model qwen2.5:7b-instruct] [--out docs/evidence/app/live-check.json]
 *
 * Every step records what happened (not what should have). Steps that depend on the model's wording only check that an answer exists. */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { createManager } = require('../electron/lib/sovereign-manager');

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const MODEL = arg('--model', 'qwen2.5:7b-instruct');
const OUT = arg('--out', path.join(__dirname, '..', 'docs', 'evidence', 'app', 'live-check.json'));
const OLLAMA = 'http://127.0.0.1:11434';
const steps = [];
const rec = (name, ok, detail) => { steps.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  -> ' + detail : '')); };
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rd = (f) => fs.readFileSync(f, 'utf8').trim();

(async () => {
  const tags = await fetch(OLLAMA + '/api/tags').then((r) => r.json()).catch(() => null);
  if (!tags || !(tags.models || []).some((m) => m.name === MODEL)) { console.log('Ollama or model ' + MODEL + ' not available; nothing was run.'); process.exit(2); }
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'live-agents-')));
  const mindHome = path.join(base, 'sovereignmind'), clawHome = path.join(base, 'sovereignclaw');
  fs.mkdirSync(mindHome, { recursive: true }); fs.mkdirSync(clawHome, { recursive: true });
  const ports = { sovereignmind: await freePort(), sovereignclaw: await freePort() }, gwPort = await freePort();
  fs.writeFileSync(path.join(mindHome, 'config.json'), JSON.stringify({ model: MODEL, ollamaUrl: OLLAMA }));
  fs.writeFileSync(path.join(clawHome, 'config.json'), JSON.stringify({ model: MODEL, ollamaUrl: OLLAMA, gateway: { enabled: true, port: gwPort }, scheduler: { enabled: false } }));
  const mgr = createManager({ baseHome: base, agentsDir: path.join(__dirname, '..', 'agents'), enabled: () => true, ports, timeoutMs: 60000 });
  const http = async (port, token, method, p, body) => { const r = await fetch('http://127.0.0.1:' + port + p, { method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); let j = null; try { j = await r.json(); } catch (_) { /* */ } return { status: r.status, body: j }; };
  try {
    /* lifecycle: both agents, same time */
    const s0 = [await mgr.status('sovereignmind'), await mgr.status('sovereignclaw')];
    rec('both agents start as stopped', s0.every((s) => s.state === 'stopped'));
    const t0 = Date.now();
    const [m, c] = await Promise.all([mgr.start('sovereignmind'), mgr.start('sovereignclaw')]);
    rec('both start at the same time and report running', m.state === 'running' && c.state === 'running', 'mind pid ' + m.pid + ' port ' + m.port + ', claw pid ' + c.pid + ' port ' + c.port + ', ' + (Date.now() - t0) + ' ms');
    rec('two different processes, ports and model-server reachability', m.pid !== c.pid && m.port !== c.port && m.modelServer === 'reachable' && c.modelServer === 'reachable', 'mind modelServer ' + m.modelServer + ', claw modelServer ' + c.modelServer);
    const tokens = [rd(path.join(mindHome, 'owner-token')), rd(path.join(mindHome, 'api-token')), rd(path.join(clawHome, 'owner-token')), rd(path.join(clawHome, 'api-token'))];
    rec('independent credentials: four distinct tokens, and Mind\'s token is refused by Claw (and the reverse)', new Set(tokens).size === 4 && (await http(c.port, tokens[0], 'GET', '/v1/sessions')).status === 401 && (await http(m.port, tokens[2], 'GET', '/v1/sessions')).status === 401);

    /* Mind: a real answer through the manager */
    const sess = await mgr.createSession('sovereignmind', 'Live check');
    const q0 = Date.now();
    const a1 = await mgr.send('sovereignmind', sess.id, 'In one short sentence, what are you?');
    rec('Mind answers a real question with the real model', a1.status === 'done' && a1.modelText.length > 5 && Array.isArray(a1.runtimeNotes), 'answer in ' + (Date.now() - q0) + ' ms: ' + JSON.stringify(a1.modelText.slice(0, 160)) + '; runtimeNotes ' + a1.runtimeNotes.length);

    /* Stop generating, on the real model */
    const long = mgr.send('sovereignmind', sess.id, 'Write a very long, detailed essay (at least 1500 words) about the history of the bicycle.');
    let cc = { cancelled: false }; const c0 = Date.now();
    await sleep(3000);
    for (let i = 0; i < 30 && !cc.cancelled; i++) { cc = await mgr.cancel('sovereignmind', sess.id); if (!cc.cancelled) await sleep(200); }
    const cres = await long; const took = Date.now() - c0;
    rec('Stop generating cancels a long real generation', cc.cancelled === true && cres.status === 'cancelled', 'status ' + cres.status + ', returned ' + took + ' ms after the request');
    const after = await mgr.status('sovereignmind');
    rec('the agent keeps running after the cancel', after.state === 'running' && after.pid === m.pid);
    const a2 = await mgr.send('sovereignmind', sess.id, 'Reply with the single word: ready');
    rec('the same chat answers again after a cancel', a2.status === 'done' && a2.modelText.length > 0, JSON.stringify(a2.modelText.slice(0, 80)));

    /* Claw: independent sessions, gateway */
    const cs = await http(c.port, tokens[2], 'POST', '/v1/sessions', { title: 'claw-only' });
    const mindSessionsOnClaw = (await http(c.port, tokens[2], 'GET', '/v1/sessions')).body.sessions.map((x) => x.id);
    const clawSessionsOnMind = (await http(m.port, tokens[0], 'GET', '/v1/sessions')).body.sessions.map((x) => x.id);
    rec('sessions are independent: Mind\'s chat is not on Claw and Claw\'s is not on Mind', cs.status < 300 && !mindSessionsOnClaw.includes(sess.id) && !clawSessionsOnMind.includes(cs.body.id));
    const cl = await http(c.port, tokens[2], 'POST', '/v1/gateway/clients', { name: 'live-check', scopes: ['message'], tools: ['clock_now'] });
    rec('Claw gateway: a client can be created by the owner', cl.status < 300 && typeof (cl.body && cl.body.secret) === 'string', 'status ' + cl.status);
    if (cl.body && cl.body.secret) {
      const g0 = Date.now();
      const gm = await fetch('http://127.0.0.1:' + gwPort + '/gw/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + cl.body.secret }, body: JSON.stringify({ text: 'What time is it? Use your tool.', conversation: 'live' }) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
      rec('Claw gateway: a message sent through the gateway is answered by the real model', gm.status === 200 && gm.body && gm.body.status === 'done' && String(gm.body.text || '').length > 0, 'status ' + gm.status + ' in ' + (Date.now() - g0) + ' ms: ' + JSON.stringify(String(gm.body && gm.body.text || '').slice(0, 120)));
      const bad = await fetch('http://127.0.0.1:' + gwPort + '/gw/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tokens[0] }, body: JSON.stringify({ text: 'x' }) });
      rec('Claw gateway: Mind\'s owner token is refused', bad.status === 401 || bad.status === 403, 'status ' + bad.status);
    }

    /* independent stop */
    const cStop = await mgr.stop('sovereignclaw');
    const mStill = await mgr.status('sovereignmind');
    rec('stopping Claw leaves Mind running and answering', cStop.state === 'stopped' && mStill.state === 'running' && (await mgr.send('sovereignmind', sess.id, 'Reply with the single word: ok')).status === 'done');

    /* restart restore */
    const mStop = await mgr.stop('sovereignmind');
    rec('Mind stops', mStop.state === 'stopped');
    const m2 = await mgr.start('sovereignmind');
    const list = await mgr.sessions('sovereignmind'); const tr = await mgr.transcript('sovereignmind', sess.id);
    rec('after a restart the chat and its turns are restored', m2.state === 'running' && m2.pid !== m.pid && list.some((x) => x.id === sess.id) && tr.filter((e) => e.role === 'user').length >= 3 && tr.some((e) => e.role === 'assistant' && /./.test(e.modelText)), 'turns restored: ' + tr.length);
    const secretsOut = JSON.stringify([s0, m, c, sess, a1, a2, list, tr]);
    rec('nothing returned to the app contains a token or a folder path', tokens.every((t) => !secretsOut.includes(t)) && !secretsOut.includes(base));
  } catch (e) {
    rec('unexpected error', false, e.message);
  } finally {
    try { await mgr.stop('sovereignmind'); await mgr.stop('sovereignclaw'); mgr.shutdown(); } catch (_) { /* */ }
    await sleep(300);
    try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* */ }
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), model: MODEL, ollama: OLLAMA, note: 'Real agent processes and real Ollama, started through electron/lib/sovereign-manager.js under plain Node; not the Electron window.', steps }, null, 2));
    console.log('\n' + steps.filter((s) => s.ok).length + '/' + steps.length + ' steps passed. Evidence: ' + OUT);
    process.exit(steps.every((s) => s.ok) ? 0 : 1);
  }
})();

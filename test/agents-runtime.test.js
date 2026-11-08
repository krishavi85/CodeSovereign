'use strict';
/* SovereignClaw and SovereignMind as real, separate OS processes, driven through their CLI and authenticated local API.
 * The model is a scripted server (a mock): this proves process independence, auth, permissions, persistence and crash recovery,
 * not live-model quality. Live-model results come from agents/acceptance-m2.js. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { startFakeOllama } = require('../agents/shared/fake-ollama');

const CLAW = path.join(__dirname, '..', 'agents', 'sovereignclaw', 'bin.js');
const MIND = path.join(__dirname, '..', 'agents', 'sovereignmind', 'bin.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agr-'));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* handle may linger */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, step) { const end = Date.now() + (ms || 15000); for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(step || 100); } }
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

module.exports = async function (t) {
  const fake = await startFakeOllama({ model: 'fake:1b' });
  const rootA = tmp(), rootB = tmp(), homeA = tmp(), homeB = tmp();
  fs.writeFileSync(path.join(rootA, 'note.txt'), 'claw-note-content');
  fs.writeFileSync(path.join(rootB, 'note.txt'), 'mind-note-content');
  // independent policies: Claw may read rootA and may NOT call clock_now; Mind may read rootB and may call everything
  fs.writeFileSync(path.join(homeA, 'permissions.json'), JSON.stringify({ version: 1, tools: { clock_now: 'deny' }, readRoots: [rootA], maxFileBytes: 200000, askTimeoutMs: 120000 }));
  fs.writeFileSync(path.join(homeB, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [rootB], maxFileBytes: 200000, askTimeoutMs: 120000 }));
  fs.writeFileSync(path.join(homeA, 'config.json'), JSON.stringify({ model: 'fake:1b', ollamaUrl: fake.url, port: 0, channels: { allow: { telegram: ['u1'] } } }));
  fs.writeFileSync(path.join(homeB, 'config.json'), JSON.stringify({ model: 'fake:1b', ollamaUrl: fake.url, port: 0, toolCallMode: 'text-fallback' }));

  const procs = {};
  const info = (home) => { try { return JSON.parse(fs.readFileSync(path.join(home, 'runtime.json'), 'utf8')); } catch (_) { return null; } };
  const tokenOf = (home) => { try { return fs.readFileSync(path.join(home, 'owner-token'), 'utf8').trim(); } catch (_) { return fs.readFileSync(path.join(home, 'api-token'), 'utf8').trim(); } }; // M3.14: memory, skill and approval routes need the owner credential (a superset of the API token for every other route)
  async function boot(name, bin, home) {
    try { fs.unlinkSync(path.join(home, 'runtime.json')); } catch (_) { /* none */ }
    const c = spawn(process.execPath, [bin, 'start', '--home', home], { stdio: 'ignore', windowsHide: true });
    procs[name] = c;
    return await until(() => { const i = info(home); return i && i.pid === c.pid ? i : null; }, 15000);
  }
  const call = async (home, method, p, body, tok) => {
    const i = info(home);
    const res = await fetch('http://127.0.0.1:' + i.port + p, { method, headers: { authorization: 'Bearer ' + (tok === undefined ? tokenOf(home) : tok), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    let j = null; try { j = await res.json(); } catch (_) { /* no body */ }
    return { status: res.status, body: j };
  };
  const chat = async (home, text, sid) => {
    if (!sid) sid = (await call(home, 'POST', '/v1/sessions', { title: text.slice(0, 30) })).body.id;
    const r = await call(home, 'POST', '/v1/sessions/' + sid + '/messages', { text });
    const s = await call(home, 'GET', '/v1/sessions/' + sid);
    return { sid, result: r.body, status: r.status, messages: s.body.messages };
  };
  const toolMsgs = (m) => m.filter((x) => x.role === 'tool');

  try {
    const ia = await boot('claw', CLAW, homeA), ib = await boot('mind', MIND, homeB);
    t.ok('both agents start as separate processes', ia && ib && ia.pid !== ib.pid && ia.pid !== process.pid && ib.pid !== process.pid);
    t.ok('they listen on different ports', ia.port !== ib.port);
    t.ok('each has its own identity', ia.agent === 'sovereignclaw' && ib.agent === 'sovereignmind' && ia.agentId !== ib.agentId);

    /* ---- authentication ---- */
    const raw = (port, opts) => new Promise((resolve) => { const r = http.request({ host: '127.0.0.1', port, path: opts.path, method: 'GET', headers: opts.headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }); r.on('error', () => resolve(0)); r.end(); });
    t.equal('liveness needs no token', (await call(homeA, 'GET', '/livez', null, '')).status, 200);
    t.equal('readiness reports ready', (await call(homeA, 'GET', '/readyz', null, '')).status, 200);
    t.equal('health without a token is refused', (await call(homeA, 'GET', '/health', null, '')).status, 401);
    t.equal('health with a wrong token is refused', (await call(homeA, 'GET', '/health', null, 'nope')).status, 401);
    t.equal('Claw refuses Mind\'s token', (await call(homeA, 'GET', '/health', null, tokenOf(homeB))).status, 401);
    t.equal('Mind refuses Claw\'s token', (await call(homeB, 'GET', '/health', null, tokenOf(homeA))).status, 401);
    t.equal('sessions without a token are refused', (await call(homeB, 'GET', '/v1/sessions', null, '')).status, 401);
    t.equal('a browser-style request (Origin header) is refused', await raw(ia.port, { path: '/livez', headers: { origin: 'http://evil.example' } }), 403);
    t.equal('a request with a foreign Host header is refused', await raw(ia.port, { path: '/livez', headers: { host: 'evil.example' } }), 403);
    const hA = (await call(homeA, 'GET', '/health')).body;
    t.ok('health with the token reports identity, model, provider and tools', hA.agent.name === 'sovereignclaw' && hA.provider.ok === true && hA.model === 'fake:1b' && hA.tools.indexOf('read_file') >= 0 && hA.tools.indexOf('run_shell') < 0);
    t.ok('no shell tool exists in either agent', (await call(homeB, 'GET', '/v1/tools')).body.tools.every((x) => ['command', 'network', 'external'].indexOf(x.perm) < 0));
    t.ok('the API token file is not echoed in /v1/config', !JSON.stringify((await call(homeA, 'GET', '/v1/config')).body).includes(tokenOf(homeA)));

    /* ---- conversations and independent tool permissions ---- */
    const c1 = await chat(homeA, 'hello claw');
    t.ok('Claw answers a plain message', c1.result.status === 'done' && /echo: hello claw/.test(c1.result.text));
    const cTime = await chat(homeA, 'TIME');
    t.ok('Claw\'s policy denies clock_now (and says so to the model)', toolMsgs(cTime.messages).some((m) => m.denied && /denied by the permission policy/.test(m.content)));
    const mTime = await chat(homeB, 'TIME');
    t.ok('Mind\'s policy allows the same tool', toolMsgs(mTime.messages).some((m) => m.ok && /UTC/.test(m.content)));
    const cRead = await chat(homeA, 'READ ' + path.join(rootA, 'note.txt'));
    t.ok('Claw reads a file in its authorized folder', toolMsgs(cRead.messages).some((m) => m.ok && /claw-note-content/.test(m.content)));
    const cReadB = await chat(homeA, 'READ ' + path.join(rootB, 'note.txt'));
    t.ok('Claw cannot read Mind\'s authorized folder', toolMsgs(cReadB.messages).some((m) => !m.ok && /outside the authorized folders/.test(m.content)));
    const mReadA = await chat(homeB, 'READ ' + path.join(rootA, 'note.txt'));
    t.ok('Mind cannot read Claw\'s authorized folder', toolMsgs(mReadA.messages).some((m) => !m.ok));
    const mReadTok = await chat(homeB, 'READ ' + path.join(homeA, 'api-token'));
    t.ok('Mind cannot read Claw\'s API token', toolMsgs(mReadTok.messages).some((m) => !m.ok) && !JSON.stringify(mReadTok.messages).includes(tokenOf(homeA)));
    const cShell = await chat(homeA, 'SHELL');
    t.ok('a request for a shell tool is refused as an unknown tool', toolMsgs(cShell.messages).some((m) => /unknown tool/.test(m.content)));
    const cText = await chat(homeA, 'TEXTCALL');
    t.ok('Claw (native mode) does not execute a call written as text and fails the run with a clear code', cText.result.status === 'failed' && cText.result.error.code === 'TOOL_CALL_NOT_NATIVE' && toolMsgs(cText.messages).length === 0);
    const mText = await chat(homeB, 'TEXTCALL');
    t.ok('Mind (text-fallback mode) recovers and executes the same text, validated like a native call, and records it as recovered', mText.messages.some((m) => m.role === 'assistant' && m.recoveredFromText) && toolMsgs(mText.messages).some((m) => m.ok));
    const audit = (await call(homeA, 'GET', '/v1/audit?limit=200')).body.entries;
    t.ok('the audit log records allowed and denied calls with decisions', audit.some((e) => e.tool === 'clock_now' && e.decision === 'deny') && audit.some((e) => e.tool === 'read_file' && e.decision === 'allow'));

    /* ---- SovereignMind memory, skills, delegation ---- */
    const rem = await chat(homeB, 'REMEMBER the user cat is called Miso');
    const items = (await call(homeB, 'GET', '/v1/memory')).body.items;
    t.ok('a model-proposed memory is stored as pending', items.length === 1 && items[0].status === 'pending' && items[0].source.sessionId === rem.sid);
    const rec0 = await chat(homeB, 'RECALL cat name');
    t.ok('a pending memory is NOT recalled', !/Miso/.test(JSON.stringify(toolMsgs(rec0.messages))));
    t.equal('approving needs the token', (await call(homeB, 'POST', '/v1/memory/' + items[0].id + '/approve', {}, '')).status, 401);
    t.equal('the user approves it through the API', (await call(homeB, 'POST', '/v1/memory/' + items[0].id + '/approve', {})).body.status, 'approved');
    const rec1 = await chat(homeB, 'RECALL cat name');
    t.ok('an approved memory is recalled', /Miso/.test(JSON.stringify(toolMsgs(rec1.messages))));
    t.equal('Claw has no memory interface and holds none of Mind\'s notes', (await call(homeA, 'GET', '/v1/memory')).status, 404);
    t.ok('installing a skill is a user API action', (await call(homeB, 'POST', '/v1/skills', { name: 'greeter', description: 'how to greet', body: 'Say hello.' })).body.version === 1);
    t.ok('a skill name with a path is refused', (await call(homeB, 'POST', '/v1/skills', { name: '../evil', description: 'x', body: 'y' })).status === 400);
    t.ok('reinstalling keeps the old version (versions are v1.md, v2.md, never edited)', (await call(homeB, 'POST', '/v1/skills', { name: 'greeter', description: 'how to greet', body: 'Say hello nicely.' })).body.version === 2 && fs.existsSync(path.join(homeB, 'skills', 'greeter', 'v1.md')));
    const del = await chat(homeB, 'DELEGATE');
    const specialists = (await call(homeB, 'GET', '/v1/sessions')).body.sessions.filter((s) => s.parentSessionId === del.sid);
    t.ok('delegation runs a specialist in its own session and returns its report', specialists.length === 1 && toolMsgs(del.messages).some((m) => /specialist says hi/.test(m.content)));
    t.ok('the specialist session did not receive the parent conversation', (await call(homeB, 'GET', '/v1/sessions/' + specialists[0].id)).body.messages.every((m) => !/DELEGATE/.test(m.content || '')));

    /* ---- SovereignClaw events and the inbound gate ---- */
    const e1 = (await call(homeA, 'POST', '/v1/events', { type: 'ping', payload: { a: 1 }, prompt: 'say pong' })).body;
    const e1done = await until(async () => { const e = (await call(homeA, 'GET', '/v1/events/' + e1.id)).body; return e.status === 'done' || e.status === 'failed' ? e : null; }, 10000);
    t.ok('an event is queued, handled by a run and recorded', e1done && e1done.status === 'done' && /say pong/.test(e1done.result.text));
    t.equal('an inbound message from an unknown sender is refused', (await call(homeA, 'POST', '/v1/channels/telegram/inbound', { sender: 'evil', text: 'hi' })).status, 403);
    t.equal('an inbound message from an allowlisted sender becomes an event', (await call(homeA, 'POST', '/v1/channels/telegram/inbound', { sender: 'u1', text: 'hi' })).status, 200);
    t.equal('an inbound message on a channel with no allowlist is refused', (await call(homeA, 'POST', '/v1/channels/discord/inbound', { sender: 'u1', text: 'hi' })).status, 403);
    t.equal('Mind has no event or channel interface', (await call(homeB, 'POST', '/v1/events', { type: 'ping' })).status, 404);

    /* ---- CLI ---- */
    // async on purpose: the scripted model server lives in this process, so a blocking spawn would deadlock it
    const cli = (bin, home, args) => new Promise((resolve) => {
      const c = spawn(process.execPath, [bin, '--home', home].concat(args), { windowsHide: true });
      let stdout = '', stderr = '';
      c.stdout.on('data', (d) => { stdout += d; }); c.stderr.on('data', (d) => { stderr += d; });
      const to = setTimeout(() => c.kill('SIGKILL'), 30000);
      c.on('close', (status) => { clearTimeout(to); resolve({ status, stdout, stderr }); });
    });
    const st = await cli(CLAW, homeA, ['status']);
    t.ok('CLI status reads the running agent', st.status === 0 && /"name": "sovereignclaw"/.test(st.stdout));
    const ch = await cli(MIND, homeB, ['chat', '--no-stream', 'hello from cli']);
    t.ok('CLI chat completes a conversation', ch.status === 0 && /echo: hello from cli/.test(ch.stdout));
    const chs = await cli(MIND, homeB, ['chat', 'streamed hello']);
    t.ok('CLI chat streams the reply', chs.status === 0 && /echo: streamed hello/.test(chs.stdout));
    const dup = await cli(CLAW, homeA, ['start']);
    t.ok('a second instance on the same home refuses to start', dup.status === 1 && /already running/i.test(dup.stdout + dup.stderr));
    t.ok('the running instance is unaffected by the refused second start', (await call(homeA, 'GET', '/readyz', null, '')).status === 200);

    /* ---- stopping one does not stop the other; persistence across a graceful restart ---- */
    const sessionsBefore = (await call(homeA, 'GET', '/v1/sessions')).body.sessions.length;
    const stop = await cli(CLAW, homeA, ['stop']);
    t.ok('CLI stop stops Claw', stop.status === 0 && !alive(ia.pid));
    t.ok('Mind keeps running and answering', alive(ib.pid) && (await call(homeB, 'GET', '/readyz', null, '')).status === 200);
    t.ok('the stop removed Claw\'s runtime file and lock', !fs.existsSync(path.join(homeA, 'runtime.json')) && !fs.existsSync(path.join(homeA, 'lock')));
    const ia2 = await boot('claw', CLAW, homeA);
    t.ok('Claw restarts with the same identity and all sessions', ia2 && ia2.agentId === ia.agentId && (await call(homeA, 'GET', '/v1/sessions')).body.sessions.length === sessionsBefore);
    const cAgain = await chat(homeA, 'follow up', c1.sid);
    t.ok('an old session continues after the restart, with its earlier messages', cAgain.messages.length === c1.messages.length + 2 && cAgain.messages[0].content === 'hello claw');
    t.ok('the same API token still works after restart', (await call(homeA, 'GET', '/health')).status === 200);

    /* ---- crash recovery: kill -9 in the middle of work ---- */
    fake.state.tokenDelayMs = 40;
    const sid = (await call(homeB, 'POST', '/v1/sessions', { title: 'crash test' })).body.id;
    const started = (await call(homeB, 'POST', '/v1/sessions/' + sid + '/messages', { text: 'SLOW please', wait: false })).body;
    t.ok('a long run starts in the background', started.status === 'running' && !!started.runId);
    await until(async () => fake.state.calls > 0 && (await call(homeB, 'GET', '/v1/runs/' + started.runId)).body.status === 'running', 5000);
    await sleep(500);
    procs.mind.kill('SIGKILL');
    await until(() => !alive(ib.pid), 5000);
    t.ok('Mind was killed without a graceful stop (lock file left behind)', !alive(ib.pid) && fs.existsSync(path.join(homeB, 'lock')));
    t.ok('Claw is unaffected by Mind\'s crash', alive(ia2.pid) && (await call(homeA, 'GET', '/readyz', null, '')).status === 200);
    fake.state.tokenDelayMs = 0;
    const ib2 = await boot('mind', MIND, homeB);
    t.ok('Mind restarts over the stale lock', !!ib2 && ib2.agentId === ib.agentId);
    const hB2 = (await call(homeB, 'GET', '/health')).body;
    t.ok('startup recovery found the interrupted run', hB2.recovery.some((r) => r.runId === started.runId && r.action === 'resume'));
    t.equal('the interrupted run is closed as interrupted', (await call(homeB, 'GET', '/v1/runs/' + started.runId)).body.status, 'interrupted');
    const resumed = await until(async () => { const rs = (await call(homeB, 'GET', '/v1/runs')).body.runs; return rs.find((r) => r.sessionId === sid && r.resumed && r.status !== 'running') || null; }, 15000);
    t.ok('the work resumed automatically and finished', resumed && resumed.status === 'done' && resumed.parentRunId === started.runId);
    const sMsgs = (await call(homeB, 'GET', '/v1/sessions/' + sid)).body.messages;
    t.ok('the user message was kept exactly once and the answer was written', sMsgs.filter((m) => m.role === 'user').length === 1 && sMsgs[sMsgs.length - 1].role === 'assistant' && /word199/.test(sMsgs[sMsgs.length - 1].content));
    t.ok('approved memory and skills survived the crash', (await call(homeB, 'GET', '/v1/memory')).body.items.some((i) => i.status === 'approved') && (await call(homeB, 'GET', '/v1/skills')).body.skills.length === 1);

    /* ---- Claw: a queued event survives a crash ---- */
    fake.state.tokenDelayMs = 40;
    const e2 = (await call(homeA, 'POST', '/v1/events', { type: 'slow.job', payload: {}, prompt: 'SLOW job' })).body;
    await until(async () => (await call(homeA, 'GET', '/v1/events/' + e2.id)).body.status === 'running', 5000);
    await sleep(400);
    procs.claw.kill('SIGKILL');
    await until(() => !alive(ia2.pid), 5000);
    fake.state.tokenDelayMs = 0;
    const ia3 = await boot('claw', CLAW, homeA);
    const e2done = await until(async () => { const e = (await call(homeA, 'GET', '/v1/events/' + e2.id)).body; return e.status === 'done' || e.status === 'failed' ? e : null; }, 15000);
    t.ok('an event that was running at the crash is re-queued and completes', !!ia3 && e2done && e2done.status === 'done' && e2done.attempts === 2);
    t.ok('Mind kept running through Claw\'s crash too', alive(ib2.pid));

    /* ---- a failing model does not crash the agent ---- */
    fake.state.failNext = 10;
    const f1 = await chat(homeB, 'will fail');
    t.ok('a model failure is reported as a failed run with a code, and the agent stays up', f1.result.status === 'failed' && /PROVIDER_HTTP/.test(f1.result.error.code) && (await call(homeB, 'GET', '/readyz', null, '')).status === 200);
    fake.state.failNext = 0;
    t.ok('and recovers on the next request', (await chat(homeB, 'back again')).result.status === 'done');
  } finally {
    for (const c of Object.values(procs)) { try { c.kill('SIGKILL'); } catch (_) { /* gone */ } }
    await sleep(300);
    await fake.close();
    [rootA, rootB, homeA, homeB].forEach(rm);
  }
};

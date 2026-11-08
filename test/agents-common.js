'use strict';
/* Checks run against EACH agent runtime separately (called by agents-claw.test.js and agents-mind.test.js). In-process runtimes, scripted
 * native-tool-calling model server: this proves the runtime's own controls (ordering, validation, caps, permissions, cancellation,
 * recovery, persistence, isolation), not any real model's behavior. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRuntime } = require('../agents/shared/runtime');
const { createOllamaProvider } = require('../agents/shared/ollama');
const { startFakeOllama } = require('../agents/shared/fake-ollama');
const { MARKER } = require('../agents/shared/permissions');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* handle may linger */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toolMsgs = (rt, sid) => rt.store.loadMessages(sid).filter((m) => m.role === 'tool');

async function boot(spec, fake, home, root, extraCfg) {
  fs.mkdirSync(home, { recursive: true });
  if (!fs.existsSync(path.join(home, 'permissions.json'))) fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [root], maxFileBytes: 200000, askTimeoutMs: 60000 }));
  const provider = createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'native', retries: 0, idleMs: 3000, firstTokenMs: 3000, timeoutMs: 15000 });
  const rt = await createRuntime(spec, { home, provider, config: Object.assign({ port: 0, numCtx: 8192 }, extraCfg || {}) });
  await rt.start();
  return rt;
}

async function runAgentSuite(t, spec, other) {
  const label = spec.name + ': ';
  const fake = await startFakeOllama({ model: 'fake:1b' });
  const root = tmp('ac-root-'), outside = tmp('ac-out-'), home = tmp('ac-home-'), homeOther = tmp('ac-other-');
  fs.writeFileSync(path.join(root, 'a.txt'), 'AAA'); fs.writeFileSync(path.join(root, 'b.txt'), 'BBB');
  fs.writeFileSync(path.join(outside, 's.txt'), 'OUTSIDE-SECRET');
  const send = async (rt, text, sid) => { sid = sid || rt.store.createSession('t').id; const { promise } = rt.startRun(sid, text); const r = await promise; return Object.assign({ sid }, r, { run: rt.store.loadRun(r.runId) }); };
  let rt = await boot(spec, fake, home, root);
  try {
    /* --- native calls: several per turn, in order, results back to the model --- */
    const m = await send(rt, 'MULTI ' + path.join(root, 'a.txt') + ' ' + path.join(root, 'b.txt'));
    const tm = toolMsgs(rt, m.sid);
    t.ok(label + 'two native calls in one turn run in the order given and both results return to the model', tm.length === 2 && tm[0].content === 'AAA' && tm[1].content === 'BBB' && /AAA/.test(m.text) && /BBB/.test(m.text));
    t.ok(label + 'the run record counts native calls and no text-recovered calls', m.run.nativeCalls === 2 && !m.run.recoveredCalls && m.status === 'done');
    const sp = await send(rt, 'SPLITCALL');
    t.ok(label + 'calls split across stream chunks both execute', toolMsgs(rt, sp.sid).length === 2);
    const sa = await send(rt, 'STRARGS');
    t.ok(label + 'arguments sent as a JSON string execute normally', toolMsgs(rt, sa.sid).length === 1 && toolMsgs(rt, sa.sid)[0].ok);

    /* --- deterministic limits, not model discipline --- */
    const many = await send(rt, 'MANY');
    t.ok(label + 'more than 8 calls in one turn: 8 run, the rest are dropped and counted', toolMsgs(rt, many.sid).length === 8 && many.run.droppedCalls === 4);
    const bad = await send(rt, 'BADARGS');
    t.ok(label + 'a call with a missing required argument is NOT executed and the model is told why', toolMsgs(rt, bad.sid).length === 1 && !toolMsgs(rt, bad.sid)[0].ok && /invalid arguments/.test(toolMsgs(rt, bad.sid)[0].content) && bad.run.invalidCalls === 1);
    const loop = await send(rt, 'BADLOOP');
    t.ok(label + 'three invalid calls in a row end the run', loop.status === 'failed' && loop.error.code === 'TOOL_ARGS_INVALID' && toolMsgs(rt, loop.sid).length === 3);
    const unk = await send(rt, 'SHELL');
    t.ok(label + 'a call to a tool that does not exist (a shell) is refused and audited', toolMsgs(rt, unk.sid).some((x) => /unknown tool/.test(x.content)) && rt.audit.tail(50).some((e) => e.tool === 'run_shell' && e.decision === 'deny'));
    fake.state.native = false;
    const txt = await send(rt, 'TEXTCALL');
    t.ok(label + 'native mode: a call written as text is never executed; the run fails with TOOL_CALL_NOT_NATIVE', txt.status === 'failed' && txt.error.code === 'TOOL_CALL_NOT_NATIVE' && toolMsgs(rt, txt.sid).length === 0);
    fake.state.native = true;

    /* --- permissions enforced by the runtime --- */
    const den = await send(rt, 'READ ' + path.join(outside, 's.txt'));
    t.ok(label + 'a file outside the authorized folder is not read and its content never reaches the session', !JSON.stringify(rt.store.loadMessages(den.sid)).includes('OUTSIDE-SECRET') && den.run.deniedCalls === 1 && rt.audit.tail(50).some((e) => e.tool === 'read_file' && e.decision === 'deny'));
    const own = await send(rt, 'READ ' + path.join(home, 'api-token'));
    t.ok(label + 'the agent cannot read its own API token', !JSON.stringify(rt.store.loadMessages(own.sid)).includes(rt.token));
    const rel = await send(rt, 'READ relative.txt');
    t.ok(label + 'a relative path is refused', toolMsgs(rt, rel.sid).some((x) => /absolute/.test(x.content)));

    /* --- cancellation --- */
    fake.state.tokenDelayMs = 60;
    const sid = rt.store.createSession('cancel').id;
    const { promise, runId } = rt.startRun(sid, 'SLOW generation');
    await sleep(400);
    const t0 = Date.now();
    t.ok(label + 'cancel finds the active run', rt.runner.cancel(runId) === true);
    const cr = await promise;
    t.ok(label + 'a cancelled run stops promptly and is recorded as cancelled', cr.status === 'cancelled' && Date.now() - t0 < 2000 && rt.store.loadRun(runId).status === 'cancelled');
    fake.state.tokenDelayMs = 0;
    const after = await send(rt, 'hello again', sid);
    t.ok(label + 'the same session works after a cancelled run and the log is intact', after.status === 'done' && rt.store.loadMessages(sid).every((x) => x && x.role));

    /* --- provider failure does not corrupt the session --- */
    const fs1 = rt.store.createSession('fail').id;
    fake.state.failNext = 5;
    const f1 = await send(rt, 'will fail', fs1);
    fake.state.failNext = 0;
    const raw = fs.readFileSync(path.join(home, 'sessions', fs1 + '.jsonl'), 'utf8').split('\n').filter(Boolean);
    t.ok(label + 'a provider failure ends the run as failed and every session line is still valid JSON', f1.status === 'failed' && raw.every((l) => { try { JSON.parse(l); return true; } catch (_) { return false; } }));
    t.ok(label + 'the next request in that session succeeds', (await send(rt, 'recovered', fs1)).status === 'done');

    /* --- context budget --- */
    const cs = rt.store.createSession('ctx').id;
    for (let i = 0; i < 30; i++) { rt.store.appendMessage(cs, { role: 'user', content: 'filler ' + i + ' ' + 'z'.repeat(900) }); rt.store.appendMessage(cs, { role: 'assistant', content: 'ok' }); }
    const before = fake.state.bodies.length;
    const cx = await send(rt, 'final question', cs);
    const sent = fake.state.bodies[before];
    const sentChars = sent.messages.reduce((a, x) => a + String(x.content || '').length, 0);
    t.ok(label + 'a long history is trimmed to the budget and the run completes', cx.status === 'done' && cx.run.trimmedTurns >= 1 && sentChars <= rt.runner.ctxChars + 500 && sent.messages[sent.messages.length - 1].content === 'final question');

    /* --- persistence across restart --- */
    const idBefore = rt.identity.agentId, sessionsBefore = rt.store.listSessions().length, msgsBefore = rt.store.loadMessages(m.sid).length;
    await rt.stop();
    rt = await boot(spec, fake, home, root);
    t.ok(label + 'identity, sessions and messages survive a restart', rt.identity.agentId === idBefore && rt.store.listSessions().length === sessionsBefore && rt.store.loadMessages(m.sid).length === msgsBefore);
    t.ok(label + 'and the session keeps working after the restart', (await send(rt, 'still here', m.sid)).status === 'done');

    /* --- isolation from the other agent --- */
    const rtO = await boot(other, fake, homeOther, root);
    try {
      t.ok(label + 'two agents have different identities, ports, tokens and data folders', rtO.identity.agentId !== rt.identity.agentId && rtO.api.port !== rt.api.port && rtO.token !== rt.token && rtO.home !== rt.home);
      t.ok(label + 'neither sees the other\'s sessions', rtO.store.listSessions().length === 0 && !rtO.store.listSessions().some((s) => s.id === m.sid));
      const x = await send(rtO, 'READ ' + path.join(home, 'api-token'));
      t.ok(label + 'the other agent cannot read this agent\'s token through its tools', !JSON.stringify(rtO.store.loadMessages(x.sid)).includes(rt.token) && fs.existsSync(path.join(home, MARKER)));
      const y = await send(rtO, 'READ ' + path.join(home, 'sessions', m.sid + '.jsonl'));
      t.ok(label + 'nor this agent\'s session files', !/MULTI/.test(JSON.stringify(rtO.store.loadMessages(y.sid).filter((z) => z.role === 'tool'))));
      const sx = await fetch('http://127.0.0.1:' + rt.api.port + '/v1/sessions', { headers: { authorization: 'Bearer ' + rtO.token } });
      t.ok(label + 'the other agent\'s token does not open this agent\'s API', sx.status === 401);
    } finally { await rtO.stop(); }
    return { rt, fake, root, outside, home, homeOther, send, cleanup: async () => { await rt.stop(); await fake.close(); [root, outside, home, homeOther].forEach(rm); } };
  } catch (e) { await rt.stop().catch(() => {}); await fake.close(); [root, outside, home, homeOther].forEach(rm); throw e; }
}

module.exports = { runAgentSuite, boot, tmp, rm, sleep, toolMsgs };

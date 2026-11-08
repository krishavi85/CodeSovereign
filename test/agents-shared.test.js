'use strict';
/* agents/shared: validation, budget, permissions, storage, tool registry, provider (against a scripted server), run loop and recovery.
 * These use a scripted model server: they prove the code paths, not live-model behavior (see the real-model acceptance script for that). */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const S = require('../agents/shared');
const { startFakeOllama } = require('../agents/shared/fake-ollama');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agt-'));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* windows may hold a handle briefly */ } };

module.exports = async function (t) {
  /* ---- validation ---- */
  let v = S.validate({ type: 'object', properties: { n: { type: 'integer', minimum: 1, maximum: 5 }, s: { type: 'string', minLength: 2 }, ok: { type: 'boolean' } }, required: ['n'] }, { n: '3', ok: 'true', s: 'ab' });
  t.ok('validate coerces numeric and boolean strings', v.ok && v.value.n === 3 && v.value.ok === true);
  t.ok('validate rejects out-of-range, missing and unexpected arguments', !S.validate({ type: 'object', properties: { n: { type: 'integer', maximum: 5 } }, required: ['n'] }, { n: 9 }).ok && !S.validate({ type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] }, {}).ok && !S.validate({ type: 'object', properties: {} }, { x: 1 }).ok);

  /* ---- budget ---- */
  const b = new S.Budget({ maxTurns: 2, maxToolCalls: 1 });
  b.useTurn(); t.ok('budget allows turns until the limit', b.check() === null);
  b.useTurn(); t.ok('budget stops at the turn limit', /turn budget/.test(b.check()));
  t.ok('budget tool calls beyond the limit are refused', b.useTool() === true && b.useTool() === false);

  /* ---- logger redaction ---- */
  const dl = tmp();
  const lg = S.createLogger({ file: path.join(dl, 'a.log'), agent: 'x' });
  lg.info('hello', { apiToken: 'SECRET123', nested: { password: 'p', ok: 1 } });
  const logged = fs.readFileSync(path.join(dl, 'a.log'), 'utf8');
  t.ok('logger writes structured lines and redacts secret-named fields', /"msg":"hello"/.test(logged) && !/SECRET123/.test(logged) && !/"password":"p"/.test(logged) && /"ok":1/.test(logged));
  rm(dl);

  /* ---- permissions ---- */
  const root = tmp(), outside = tmp(), home = tmp();
  fs.writeFileSync(path.join(root, 'a.txt'), 'hello');
  fs.writeFileSync(path.join(outside, 'b.txt'), 'nope');
  fs.mkdirSync(path.join(root, 'sub')); fs.writeFileSync(path.join(root, 'sub', 'c.txt'), 'deep');
  const P = new S.Permissions({ readRoots: [root] }, { dataDir: home });
  t.ok('a file inside an authorized root is readable', P.checkReadPath(path.join(root, 'a.txt')).ok);
  t.ok('a file below a subfolder is readable', P.checkReadPath(path.join(root, 'sub', 'c.txt')).ok);
  t.ok('a file outside every root is refused', !P.checkReadPath(path.join(outside, 'b.txt')).ok);
  t.ok('.. traversal out of the root is refused', !P.checkReadPath(path.join(root, '..', path.basename(outside), 'b.txt')).ok);
  t.ok('relative paths are refused', !P.checkReadPath('a.txt').ok);
  t.ok('with no authorized root nothing is readable', !new S.Permissions({}, {}).checkReadPath(path.join(root, 'a.txt')).ok);
  t.ok('a directory is not a readable file', !P.checkReadPath(path.join(root, 'sub')).ok);
  const big = path.join(root, 'big.txt'); fs.writeFileSync(big, 'x'.repeat(300000));
  t.ok('a file over the size limit is refused', !P.checkReadPath(big).ok);
  fs.writeFileSync(path.join(home, S.MARKER), 'x'); fs.writeFileSync(path.join(home, 'api-token'), 'tok');
  const P2 = new S.Permissions({ readRoots: [home] }, { dataDir: home });
  t.ok('an agent data directory is never readable even when listed as a root', !P2.checkReadPath(path.join(home, 'api-token')).ok);
  let linked = false;
  try { fs.symlinkSync(path.join(outside, 'b.txt'), path.join(root, 'link.txt')); linked = true; } catch (_) { /* needs privilege on Windows */ }
  if (linked) t.ok('a link that points outside the root is refused', !P.checkReadPath(path.join(root, 'link.txt')).ok);
  t.ok('command, network and external tools are denied whatever the policy says', ['command', 'network', 'external'].every((c) => new S.Permissions({ tools: { x: 'allow' } }).decide({ name: 'x', perm: c }).decision === 'deny'));
  t.ok('per-tool deny and ask overrides apply', new S.Permissions({ tools: { a: 'deny', b: 'ask' } }).decide({ name: 'a', perm: 'own' }).decision === 'deny' && new S.Permissions({ tools: { a: 'deny', b: 'ask' } }).decide({ name: 'b', perm: 'own' }).decision === 'ask');

  /* ---- store ---- */
  const sd = tmp();
  const st = S.createStore(sd, 'agent-a');
  const id1 = st.identity(), id2 = S.createStore(sd, 'agent-a').identity();
  t.ok('identity is created once and stays the same', id1.agentId && id1.agentId === id2.agentId);
  const sess = st.createSession('t');
  st.appendMessage(sess.id, { role: 'user', content: 'one' });
  fs.appendFileSync(path.join(sd, 'sessions', sess.id + '.jsonl'), '{"role":"assistant","content":"torn');
  st.appendMessage(sess.id, { role: 'user', content: 'two' });
  const msgs = st.loadMessages(sess.id);
  t.ok('a torn last line from a crash is skipped, later lines survive', msgs.length === 2 && msgs[1].content === 'two');
  t.ok('session ids cannot traverse paths', (() => { try { st.loadMessages('../x'); return false; } catch (e) { return e.code === 'BAD_SESSION_ID'; } })());
  fs.writeFileSync(path.join(sd, 'lock'), JSON.stringify({ pid: process.ppid }));
  t.ok('a second instance on the same data directory is refused while the first is alive', (() => { try { S.createStore(sd, 'agent-a').acquireLock(); return false; } catch (e) { return e.code === 'ALREADY_RUNNING'; } })());
  fs.unlinkSync(path.join(sd, 'lock'));
  fs.writeFileSync(path.join(sd, 'lock'), JSON.stringify({ pid: 99999999 }));
  t.ok('a lock left by a dead process is taken over', S.createStore(sd, 'agent-a').acquireLock() === true);
  const run = { id: st.newRunId(), sessionId: sess.id, status: 'running', startedAt: S.now() };
  st.saveRun(run);
  t.ok('run state round-trips', st.loadRun(run.id).status === 'running' && st.listRuns().length === 1);

  /* ---- tool registry ---- */
  const audit = S.createAudit(path.join(sd, 'audit.jsonl'), 'agent-a');
  const reg = new S.ToolRegistry();
  reg.define({ name: 'echo', perm: 'own', description: 'echo', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, run: (a) => a.text });
  reg.define({ name: 'slow', perm: 'own', timeoutMs: 80, parameters: { type: 'object', properties: {} }, run: () => new Promise((r) => setTimeout(() => r('late'), 500)) });
  reg.define({ name: 'huge', perm: 'own', parameters: { type: 'object', properties: {} }, run: () => 'y'.repeat(20000) });
  reg.define({ name: 'gated', perm: 'own', parameters: { type: 'object', properties: {} }, run: () => 'ran' });
  reg.define({ name: 'shell', perm: 'command', parameters: { type: 'object', properties: {} }, run: () => 'SHOULD NOT RUN' });
  const approvals = new S.ApprovalQueue({ timeoutMs: 300 });
  const ctx = (pol) => ({ agent: 'a', sessionId: sess.id, runId: 'r1', permissions: new S.Permissions(pol || {}), approvals, audit });
  t.ok('a valid call runs', (await reg.call('echo', { text: 'hi' }, ctx())).text === 'hi');
  t.ok('arguments given as a JSON string are accepted', (await reg.call('echo', '{"text":"x"}', ctx())).text === 'x');
  t.ok('invalid arguments are returned to the model, not thrown', /invalid arguments/.test((await reg.call('echo', {}, ctx())).text));
  t.ok('an unknown tool is refused with the list of real ones', /unknown tool/.test((await reg.call('nope', {}, ctx())).text));
  t.ok('a tool that exceeds its timeout fails cleanly', /timed out/.test((await reg.call('slow', {}, ctx())).text));
  const hugeR = await reg.call('huge', {}, ctx());
  t.ok('output is cut at the limit', hugeR.text.length < 8200 && /cut at/.test(hugeR.text));
  const sh = await reg.call('shell', {}, ctx({ tools: { shell: 'allow' } }));
  t.ok('a command-class tool is denied even when the policy allows it', sh.denied && !/SHOULD NOT RUN/.test(sh.text));
  t.ok('a tool set to deny is denied', (await reg.call('echo', { text: 'a' }, ctx({ tools: { echo: 'deny' } }))).denied === true);
  const askP = reg.call('gated', {}, ctx({ tools: { gated: 'ask' } }));
  await new Promise((r) => setTimeout(r, 50));
  const pend = approvals.list();
  t.ok('an ask tool waits in the approval queue', pend.length === 1 && pend[0].info.tool === 'gated');
  approvals.decide(pend[0].id, 'allow');
  t.ok('an approved call then runs', (await askP).text === 'ran');
  const askD = await reg.call('gated', {}, ctx({ tools: { gated: 'ask' } }));
  t.ok('an unanswered approval is denied after its timeout', askD.denied === true && /timed out/.test(askD.text));
  const entries = audit.tail(50);
  t.ok('every call, including denials, is audited', entries.some((e) => e.tool === 'shell' && e.decision === 'deny') && entries.some((e) => e.tool === 'echo' && e.ok === true));
  const ac = new AbortController();
  const abortP = reg.call('slow', {}, Object.assign(ctx(), { signal: ac.signal })); ac.abort();
  t.ok('cancelling aborts a running tool', await abortP.then(() => false, (e) => e.code === 'ABORTED'));

  /* ---- provider against a scripted server ---- */
  const fake = await startFakeOllama({ model: 'fake:1b' });
  const prov = S.createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', retries: 2, backoffMs: 10, idleMs: 400, firstTokenMs: 800, timeoutMs: 3000 });
  const deltas = [];
  const r1 = await prov.chat({ messages: [{ role: 'user', content: 'hello there' }], onDelta: (d) => deltas.push(d) });
  t.ok('provider streams deltas and returns text and usage', deltas.length > 1 && /echo: hello there/.test(r1.text) && r1.usage.completionTokens === 5);
  const r2 = await prov.chat({ messages: [{ role: 'user', content: 'TIME please' }], tools: reg.specs() });
  t.ok('provider returns structured tool calls', r2.toolCalls.length === 1 && r2.toolCalls[0].name === 'clock_now' && typeof r2.toolCalls[0].id === 'string');
  const clockSpec = [{ name: 'clock_now', description: '', parameters: {} }];
  const r3n = await prov.chat({ messages: [{ role: 'user', content: 'TEXTCALL' }], tools: clockSpec });
  t.ok('native mode (the default): call-shaped text is NOT a call, it is reported as unparsed', prov.toolCallMode === 'native' && r3n.toolCalls.length === 0 && r3n.unparsedToolCall && r3n.unparsedToolCall.name === 'clock_now');
  const provT = S.createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'text-fallback' });
  const r3 = await provT.chat({ messages: [{ role: 'user', content: 'TEXTCALL' }], tools: clockSpec });
  t.ok('text-fallback mode recovers a call printed as JSON text, and flags it', r3.toolCalls.length === 1 && r3.toolCalls[0].name === 'clock_now' && r3.recoveredFromText === true && r3.nativeCalls === 0);
  const r3b = await provT.chat({ messages: [{ role: 'user', content: 'TEXTCALL' }], tools: [{ name: 'other', description: '', parameters: {} }] });
  t.ok('text that names an unknown tool is NOT turned into a call, in either mode', r3b.toolCalls.length === 0 && !r3b.unparsedToolCall);
  const rTM = await prov.chat({ messages: [{ role: 'user', content: 'TEXTMULTI' }], tools: clockSpec });
  t.ok('native mode: several call-shaped text lines are also unparsed, none executed', rTM.toolCalls.length === 0 && rTM.unparsedToolCall && rTM.unparsedToolCall.name === 'clock_now');
  const rTMf = await provT.chat({ messages: [{ role: 'user', content: 'TEXTMULTI' }], tools: clockSpec });
  t.ok('text-fallback mode: several valid call lines are recovered in order and flagged', rTMf.toolCalls.length === 2 && rTMf.recoveredFromText && rTMf.nativeCalls === 0);
  const rTP = await prov.chat({ messages: [{ role: 'user', content: 'TEXTPROSE' }], tools: clockSpec });
  const rTPf = await provT.chat({ messages: [{ role: 'user', content: 'TEXTPROSE' }], tools: clockSpec });
  t.ok('a call embedded in prose is flagged as unparsed in native mode and is never executed in either mode', rTP.toolCalls.length === 0 && !!rTP.unparsedToolCall && rTPf.toolCalls.length === 0 && !!rTPf.unparsedToolCall);
  const rN = await prov.chat({ messages: [{ role: 'user', content: 'TIME' }], tools: clockSpec });
  t.ok('a native call is counted as native', rN.toolCalls.length === 1 && rN.nativeCalls === 1 && !rN.recoveredFromText);
  const rM = await prov.chat({ messages: [{ role: 'user', content: 'MULTI /a /b' }], tools: reg.specs() });
  t.ok('several native calls in one model turn arrive in order', rM.toolCalls.length === 2 && rM.toolCalls[0].arguments.path === '/a' && rM.toolCalls[1].arguments.path === '/b' && rM.toolCalls[0].id !== rM.toolCalls[1].id);
  const rS = await prov.chat({ messages: [{ role: 'user', content: 'SPLITCALL' }], tools: clockSpec });
  t.ok('calls split across stream chunks (after some text) are all collected', rS.toolCalls.length === 2 && /checking/.test(rS.text));
  const rA = await prov.chat({ messages: [{ role: 'user', content: 'STRARGS' }], tools: clockSpec });
  t.ok('arguments sent as a JSON string are parsed to an object', rA.toolCalls.length === 1 && typeof rA.toolCalls[0].arguments === 'object');
  fake.state.failNext = 2;
  const r4 = await prov.chat({ messages: [{ role: 'user', content: 'again' }] });
  t.ok('provider retries HTTP 500 and then succeeds', /echo: again/.test(r4.text));
  fake.state.failNext = 5;
  t.ok('provider gives up after its retries with a typed error', await prov.chat({ messages: [{ role: 'user', content: 'x' }] }).then(() => false, (e) => e.code === 'PROVIDER_HTTP'));
  fake.state.failNext = 0; fake.state.hang = true;
  t.ok('a silent server hits the first-token timeout', await prov.chat({ messages: [{ role: 'user', content: 'x' }] }).then(() => false, (e) => e.code === 'PROVIDER_TIMEOUT'));
  fake.state.hang = false;
  const ctl = new AbortController(); setTimeout(() => ctl.abort(), 150);
  fake.state.tokenDelayMs = 100;
  t.ok('aborting mid-stream stops the call with ABORTED', await prov.chat({ messages: [{ role: 'user', content: 'SLOW' }], signal: ctl.signal }).then(() => false, (e) => e.code === 'ABORTED'));
  const health = await prov.health(), info = await prov.info();
  t.ok('health reports the model as present and info reads the context length', health.ok && health.modelPresent && info.contextLength === 4096);
  t.ok('a model name the server lacks is reported by health', (await S.createOllamaProvider({ baseUrl: fake.url, model: 'other' }).health()).modelPresent === false);
  const dead = S.createOllamaProvider({ baseUrl: 'http://127.0.0.1:9', model: 'm', retries: 1, backoffMs: 5 });
  t.ok('an unreachable server gives PROVIDER_UNREACHABLE', await dead.chat({ messages: [{ role: 'user', content: 'x' }] }).then(() => false, (e) => e.code === 'PROVIDER_UNREACHABLE'));
  t.ok('health on an unreachable server is ok:false, not a throw', (await dead.health()).ok === false);

  /* ---- run loop ---- */
  const rd = tmp();
  const rstore = S.createStore(rd, 'agent-r');
  const rreg = new S.ToolRegistry();
  rreg.define({ name: 'clock_now', perm: 'own', parameters: { type: 'object', properties: {} }, run: () => 'NOW' });
  const mkRunner = (provider, limits) => new S.Runner({ agent: 'agent-r', provider, registry: rreg, store: rstore, permissions: new S.Permissions({}), approvals, audit, systemPrompt: 'sys', limits });
  const scripted = (steps) => { let i = 0; return { chat: async (req) => { const s = steps[Math.min(i++, steps.length - 1)]; return typeof s === 'function' ? s(req) : s; } }; };
  const sA = rstore.createSession('a');
  const runner1 = mkRunner(scripted([{ text: '', toolCalls: [{ id: 'c1', name: 'clock_now', arguments: {} }] }, { text: 'It is NOW', toolCalls: [] }]));
  const out1 = await runner1.run({ sessionId: sA.id, userText: 'time?' });
  const hist = rstore.loadMessages(sA.id);
  t.ok('the loop runs a tool then answers, and saves every message', out1.status === 'done' && out1.text === 'It is NOW' && hist.map((m) => m.role).join(',') === 'user,assistant,tool,assistant');
  t.ok('the run record is saved as done', rstore.loadRun(out1.runId).status === 'done');
  const sB = rstore.createSession('b');
  const out2 = await mkRunner(scripted([{ text: '', toolCalls: [{ id: 'c', name: 'clock_now', arguments: {} }] }]), { maxTurns: 3 }).run({ sessionId: sB.id, userText: 'x' });
  t.ok('a model that never stops is cut off by the loop guard or budget', out2.status === 'failed' && /LOOP_DETECTED|BUDGET_EXCEEDED/.test(out2.error.code));
  const sC = rstore.createSession('c');
  const out3 = await mkRunner({ chat: async () => { throw S.err('PROVIDER_UNREACHABLE', 'down'); } }).run({ sessionId: sC.id, userText: 'x' });
  t.ok('a provider failure ends the run as failed with the code, and the user message is kept', out3.status === 'failed' && out3.error.code === 'PROVIDER_UNREACHABLE' && rstore.loadMessages(sC.id)[0].content === 'x');
  const sD = rstore.createSession('d');
  const runner4 = mkRunner({ chat: (req) => new Promise((res, rej) => { req.signal.addEventListener('abort', () => rej(S.err('ABORTED', 'a'))); }) });
  const p4 = runner4.run({ sessionId: sD.id, userText: 'x' });
  t.ok('a second run on a busy session is refused', await runner4.run({ sessionId: sD.id, userText: 'y' }).then(() => false, (e) => e.code === 'BUSY'));
  runner4.cancel(runner4.activeRuns()[0].runId);
  t.equal('cancel ends the run as cancelled', (await p4).status, 'cancelled');
  const sE = rstore.createSession('e');
  const out5 = await mkRunner({ chat: (req) => new Promise((res, rej) => { req.signal.addEventListener('abort', () => rej(S.err('ABORTED', 'a'))); }) }, { maxMs: 120 }).run({ sessionId: sE.id, userText: 'x' });
  t.ok('the time budget stops a stuck model call', out5.status === 'failed' && out5.error.code === 'RUN_TIMEOUT');

  /* ---- context budget ---- */
  const sT = rstore.createSession('trim');
  for (let i = 0; i < 6; i++) { rstore.appendMessage(sT.id, { role: 'user', content: 'u' + i + ' ' + 'x'.repeat(900) }); rstore.appendMessage(sT.id, { role: 'assistant', content: 'a' + i }); }
  let sentMsgs = null;
  const trimRunner = new S.Runner({ agent: 'agent-r', provider: { chat: async (req) => { sentMsgs = req.messages; return { text: 'ok', toolCalls: [] }; } }, registry: rreg, store: rstore, permissions: new S.Permissions({}), approvals, audit, systemPrompt: 'S'.repeat(500), ctxChars: 4000 });
  const outT = await trimRunner.run({ sessionId: sT.id, userText: 'latest question' });
  t.ok('old messages are dropped when the history outgrows the budget, newest kept', sentMsgs.length < 14 && /latest question/.test(sentMsgs[sentMsgs.length - 1].content) && !sentMsgs.some((m) => /^u0 /.test(m.content)));
  t.ok('the run record notes that the context was trimmed', rstore.loadRun(outT.runId).trimmedTurns >= 1);
  t.ok('the system prompt is always sent first and trimming never starts on a tool result', sentMsgs[0].role === 'system' && sentMsgs[1].role !== 'tool');

  /* ---- crash recovery ---- */
  const sF = rstore.createSession('f');
  rstore.appendMessage(sF.id, { role: 'user', content: 'do it' });
  rstore.appendMessage(sF.id, { role: 'assistant', content: '', tool_calls: [{ id: 'cx', name: 'clock_now', arguments: {} }] });
  const orphan = { id: rstore.newRunId(), sessionId: sF.id, status: 'running', startedAt: S.now() }; rstore.saveRun(orphan);
  const sG = rstore.createSession('g');
  rstore.appendMessage(sG.id, { role: 'user', content: 'hi' }); rstore.appendMessage(sG.id, { role: 'assistant', content: 'done already' });
  const finished = { id: rstore.newRunId(), sessionId: sG.id, status: 'running', startedAt: S.now() }; rstore.saveRun(finished);
  const rec = mkRunner(scripted([{ text: 'x' }])).recover();
  const recF = rec.find((x) => x.sessionId === sF.id), recG = rec.find((x) => x.sessionId === sG.id);
  t.ok('recovery marks orphaned runs interrupted', rstore.loadRun(orphan.id).status === 'interrupted' && rstore.loadRun(finished.id).status === 'interrupted');
  t.ok('a dangling tool call is closed with an interrupted result and is NOT re-run', recF.action === 'resume' && rstore.loadMessages(sF.id).some((m) => m.role === 'tool' && m.interrupted && /whether this tool call ran is unknown/.test(m.content)));
  t.ok('a run whose last message was already the final answer needs no resume', recG.action === 'closed');
  const sawNote = [];
  const out6 = await mkRunner(scripted([(req) => { sawNote.push(JSON.stringify(req.messages)); return { text: 'resumed fine', toolCalls: [] }; }])).run({ sessionId: sF.id, note: recF.note, resumed: true });
  t.ok('a resumed run continues from the saved history and sees the restart note', out6.status === 'done' && /restarted/.test(sawNote[0]) && /do it/.test(sawNote[0]));

  /* ---- approvals ---- */
  const aq = new S.ApprovalQueue({ timeoutMs: 5000 });
  const pr = aq.request({ tool: 'x' }); aq.denyAll('bye');
  t.ok('denyAll answers every pending request with deny', (await pr).decision === 'deny' && aq.list().length === 0);

  await fake.close();
  [root, outside, home, sd, rd].forEach(rm);
};

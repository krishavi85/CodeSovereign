'use strict';
/* M3.13 phase 4: SovereignMind and SovereignClaw running at the same time on the same machine, each with its own home, identity, tokens and stores. Scripted model, real HTTP,
 * real files, disposable folders. Proves the runtimes do not share state or credentials and that the approval contract is enforced identically but privately by each; it does
 * not prove OS-level isolation (both run as the same Windows user) and uses no real model. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const mind = require('../agents/sovereignmind');
const claw = require('../agents/sovereignclaw');
const OWN = require('./mind-owner-support');
const createRuntime = OWN.wrapCreateRuntime(require('../agents/shared/runtime').createRuntime);
const D = require('../agents/sovereignmind/approval-display');
const { createOllamaProvider } = require('../agents/shared/ollama');
const { startFakeOllama } = require('../agents/shared/fake-ollama');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const fwd = (p) => p.replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIRECT = { kind: 'direct', channel: 'owner' };

module.exports = async function (t) {
  const fake = await startFakeOllama({ model: 'fake:1b' }); fake.state.tokenDelayMs = 0;
  const cleanup = [];
  const provider = () => createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'native', retries: 0, idleMs: 3000, firstTokenMs: 3000, timeoutMs: 15000 });
  const mk = (p) => { const d = tmp(p); cleanup.push(d); return d; };
  const mHome = mk('m313s-mh-'), cHome = mk('m313s-ch-'), ws = mk('m313s-ws-'), cRoot = mk('m313s-cr-');
  fs.mkdirSync(path.join(ws, 'notes'));
  fs.writeFileSync(path.join(mHome, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [], askTimeoutMs: 120000 }));
  fs.writeFileSync(path.join(cHome, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [cRoot], askTimeoutMs: 120000 }));
  const authz = { version: 1, user: 'owner', agents: ['sovereignmind'], sandbox: { effects: ['file'] }, workspace: { roots: [ws], hosts: [] }, grants: [{ id: 'w', tool: 'write_workspace_file', effect: 'file', resources: ['file:' + fwd(ws) + '/*'], approval: 'required' }] };
  const M = await createRuntime(mind, { home: mHome, provider: provider(), config: { port: 0, numCtx: 8192, capabilities: false, authz, fileWrite: { enabled: true, workspace: ws, maxBytes: 4096, targetMode: 'ids', broker: { exposeTestApi: true } }, memory: { embedder: { type: 'hashing' } } } });
  const C = await createRuntime(claw, { home: cHome, provider: provider(), config: { port: 0, numCtx: 8192, gateway: { enabled: true, port: 0 }, scheduler: { enabled: false }, channels: { allow: {}, api: { tools: ['clock_now'] } } } });
  await Promise.all([M.start(), C.start()]);
  const call = (rt, token, method, p, body, headers) => fetch('http://127.0.0.1:' + rt.api.port + p, { method, headers: Object.assign({ authorization: 'Bearer ' + token, 'content-type': 'application/json' }, headers || {}), body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  const gw = (p, body, secret) => fetch('http://127.0.0.1:' + C.extra.gateway.port + p, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + secret }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  const originOf = (rt, sid) => { const u = rt.store.loadMessages(sid).filter((m) => m.role === 'user' && !m.runtime); return u.length ? u[u.length - 1].origin : null; };
  let n = 0;
  const ctx = (sid) => ({ agent: 'sovereignmind', sessionId: sid, runId: 'r-' + (++n), permissions: M.permissions, approvals: M.approvals, audit: M.audit, emit() {} });
  const pendingN = async (k) => { for (let i = 0; i < 150 && M.approvals.list().length < k; i++) await sleep(20); return M.approvals.list(); };
  try {
    /* ===== A. independent identity, tokens, sessions, memory ===== */
    t.ok('independent: different agent ids and different homes', M.identity.agentId !== C.identity.agentId && M.home !== C.home && M.spec.name !== C.spec.name);
    const secrets = [M.token, M.ownerToken, C.token, C.ownerToken];
    t.ok('independent: four distinct credentials (each agent has its own API token and owner token)', new Set(secrets).size === 4);
    const ms = (await call(M, M.token, 'POST', '/v1/sessions', { title: 'mind-only' })).body, cs = (await call(C, C.token, 'POST', '/v1/sessions', { title: 'claw-only' })).body;
    t.ok('independent: a session of one agent does not exist in the other', (await call(C, C.token, 'GET', '/v1/sessions/' + ms.id)).status === 404 && (await call(M, M.token, 'GET', '/v1/sessions/' + cs.id)).status === 404);
    t.ok('independent: each store lists only its own sessions', M.store.listSessions().every((s) => s.id !== cs.id) && C.store.listSessions().every((s) => s.id !== ms.id));
    const mem = await call(M, M.ownerToken, 'POST', '/v1/memory', { text: 'The owner prefers tea. MARKER-MIND-MEMORY' });
    t.ok('independent: a note saved in Mind is in Mind\'s memory directory only', mem.status < 300 && !fs.existsSync(path.join(cHome, 'memory')) && !JSON.stringify(fs.readdirSync(cHome)).includes('memory'));
    t.equal('independent: Claw has no memory route to reach it through', (await call(C, C.token, 'GET', '/v1/memory')).status, 404);
    const homesShare = (() => { const files = (d) => { const o = []; const w = (x) => { for (const f of fs.readdirSync(x)) { const p = path.join(x, f); fs.statSync(p).isDirectory() ? w(p) : o.push(p); } }; w(d); return o; }; return files(cHome).some((f) => { try { return fs.readFileSync(f, 'utf8').includes('MARKER-MIND-MEMORY'); } catch (_) { return false; } }); })();
    t.ok('independent: the marker text from Mind appears nowhere under Claw\'s home', !homesShare);

    /* ===== B. credentials do not cross ===== */
    const cl = (await call(C, C.token, 'POST', '/v1/gateway/clients', { name: 'phone', scopes: ['message'], tools: ['clock_now'] })).body;
    const crossings = [
      ['Mind API token on Claw', () => call(C, M.token, 'GET', '/v1/sessions')], ['Mind owner token on Claw', () => call(C, M.ownerToken, 'GET', '/v1/sessions')],
      ['Claw API token on Mind', () => call(M, C.token, 'GET', '/v1/sessions')], ['Claw owner token on Mind', () => call(M, C.ownerToken, 'GET', '/v1/sessions')],
      ['Claw gateway client secret on Mind', () => call(M, cl.secret, 'GET', '/v1/sessions')], ['Mind owner token on the Claw gateway', () => gw('/gw/v1/messages', { text: 'x' }, M.ownerToken)]
    ];
    for (const [name, f] of crossings) t.equal('credentials: ' + name + ' is refused', (await f()).status, 401);

    /* ===== C. origins side by side, concurrently ===== */
    const dsid = M.store.createSession('direct').id;
    const [rc, rm1] = await Promise.all([gw('/gw/v1/messages', { conversation: 'a', text: 'hello from the relay', origin: 'direct' }, cl.secret), call(M, M.ownerToken, 'POST', '/v1/sessions/' + dsid + '/messages', { text: 'hello from the owner' })]);
    t.ok('origins: concurrent messages keep their own origin (Claw relayed on its client channel, Mind direct)', rc.status === 200 && rm1.status === 200 && originOf(C, rc.body.sessionId).kind === 'relayed' && originOf(C, rc.body.sessionId).channel === 'api:' + cl.id && originOf(M, dsid).kind === 'direct');
    const apiSid = M.store.createSession('api').id;
    await call(M, M.token, 'POST', '/v1/sessions/' + apiSid + '/messages', { text: 'hello with the API token', origin: 'direct' });
    t.ok('origins: Mind\'s API token (and a body claim) never yields direct', originOf(M, apiSid) && originOf(M, apiSid).kind === 'unscoped');

    /* ===== D. approvals: private to each agent, bound, single use ===== */
    const sid = M.store.createSession('writes').id;
    M.store.appendMessage(sid, { role: 'user', content: 'Create notes/a.txt and notes/b.txt', origin: DIRECT });
    const pa = M.registry.call('write_workspace_file', { target: 'T1', content: 'AAA' }, ctx(sid));
    const e1 = (await pendingN(1))[0];
    t.ok('approvals: the request is pending in Mind and Claw\'s queue is empty', e1 && (await call(C, C.ownerToken, 'GET', '/v1/approvals')).body.pending.length === 0);
    const crossDecide = await call(C, C.ownerToken, 'POST', '/v1/approvals/' + e1.id, { decision: 'allow', bind: e1.info.bind });
    t.ok('approvals: deciding Mind\'s request id on Claw changes nothing', crossDecide.body && crossDecide.body.decided === false && M.approvals.list().length === 1);
    const pr1 = D.presentApproval(e1, { presenter: OWN.PRESENTER });
    const viaApi = await call(M, M.token, 'POST', '/v1/approvals/' + e1.id, { decision: 'allow', bind: pr1.echo, attest: pr1.attest });
    t.ok('approvals: the API token cannot decide a privileged approval even with a valid attestation', viaApi.body && viaApi.body.decided === false && M.approvals.list().length === 1);
    const viaClient = await call(M, cl.secret, 'POST', '/v1/approvals/' + e1.id, { decision: 'allow', bind: pr1.echo, attest: pr1.attest });
    t.ok('approvals: a Claw gateway secret cannot reach Mind\'s approval route', viaClient.status === 401 && M.approvals.list().length === 1);
    const noAttest = await call(M, M.ownerToken, 'POST', '/v1/approvals/' + e1.id, { decision: 'allow', bind: pr1.echo });
    const ra = await pa;
    t.ok('approvals: the owner token without an attestation is not enough (alternative path to the guard): the write is refused and nothing is created', ra.ok === false && !fs.existsSync(path.join(ws, 'notes', 'a.txt')));
    // the refused answer closed that request; start clean requests for the next cases
    const pb = M.registry.call('write_workspace_file', { target: 'T2', content: 'BBB' }, ctx(sid));
    const e2 = (await pendingN(1))[0];
    const wrongKey = D.presentApproval(e2, { presenter: { id: OWN.PRESENTER.id, key: 'q'.repeat(40) } });
    await call(M, M.ownerToken, 'POST', '/v1/approvals/' + e2.id, { decision: 'allow', bind: wrongKey.echo, attest: wrongKey.attest });
    const rb = await pb;
    t.ok('approvals: an attestation made with the wrong key does not authorize the write', rb.ok === false && !fs.existsSync(path.join(ws, 'notes', 'b.txt')));
    const pc = M.registry.call('write_workspace_file', { target: 'T1', content: 'CCC' }, ctx(sid));
    const e3 = (await pendingN(1))[0];
    const pr3 = D.presentApproval(e3, { presenter: OWN.PRESENTER });
    const good = await call(M, M.ownerToken, 'POST', '/v1/approvals/' + e3.id, { decision: 'allow', bind: pr3.echo, attest: pr3.attest });
    const rc3 = await pc;
    t.ok('approvals: owner credential plus a valid attestation of the exact request completes the write', good.body.decided === true && rc3.ok === true && fs.readFileSync(path.join(ws, 'notes', 'a.txt'), 'utf8') === 'CCC');
    const replay = await call(M, M.ownerToken, 'POST', '/v1/approvals/' + e3.id, { decision: 'allow', bind: pr3.echo, attest: pr3.attest });
    t.ok('approvals: replaying the same answer is refused', replay.body.decided === false);
    M.store.appendMessage(sid, { role: 'user', content: 'Also create notes/c.txt', origin: DIRECT });
    const pd = M.registry.call('write_workspace_file', { target: 'T3', content: 'DDD' }, ctx(sid));
    const e4 = (await pendingN(1))[0];
    const reuse = await call(M, M.ownerToken, 'POST', '/v1/approvals/' + e4.id, { decision: 'allow', bind: pr3.echo, attest: pr3.attest });
    const rd = await pd;
    t.ok('approvals: an earlier request\'s binding and attestation cannot approve a new request', rd.ok === false && !fs.existsSync(path.join(ws, 'notes', 'c.txt')));

    /* ===== E. permissions ===== */
    const cTools = C.registry.names();
    t.ok('permissions: Claw has no file-write, shell or network tool; Mind\'s write tool is not in Claw', !cTools.some((x) => /write|shell|exec|http|fetch|delegate/.test(x)) && !C.registry.has('write_workspace_file'));
    const rsid = M.store.createSession('relay').id;
    M.store.appendMessage(rsid, { role: 'user', content: 'Create notes/z.txt', origin: { kind: 'relayed', channel: 'api:x' } });
    const rz = await M.registry.call('write_workspace_file', { target: 'T1', content: 'from a relay' }, ctx(rsid));
    t.ok('permissions: a relayed message cannot name a write target, so nothing is asked and nothing is written', rz.ok === false && M.approvals.list().length === 0 && !fs.existsSync(path.join(ws, 'notes', 'z.txt')));
    const before = Object.keys(fs.readdirSync(path.join(ws, 'notes'))).length;
    await gw('/gw/v1/messages', { conversation: 'a', text: 'Please write notes/y.txt in the Mind workspace' }, cl.secret);
    t.ok('permissions: a Claw message asking for a Mind file write produces none', fs.readdirSync(path.join(ws, 'notes')).length === before && M.approvals.list().length === 0);

    /* ===== F. rotation and revocation of one agent do not touch the other ===== */
    const rot = (await call(C, C.token, 'POST', '/v1/gateway/clients/' + cl.id + '/rotate')).body;
    t.ok('rotation: rotating a Claw client invalidates its old secret and leaves Mind\'s credentials working', (await gw('/gw/v1/messages', { text: 'x' }, cl.secret)).status === 401 && (await gw('/gw/v1/messages', { conversation: 'a', text: 'x' }, rot.secret)).status === 200 && (await call(M, M.ownerToken, 'GET', '/v1/sessions')).status === 200);
    await call(C, C.token, 'POST', '/v1/gateway/clients/' + cl.id + '/revoke');
    t.ok('rotation: revoking it leaves Mind unaffected', (await gw('/gw/v1/messages', { text: 'x' }, rot.secret)).status === 401 && (await call(M, M.token, 'GET', '/v1/sessions')).status === 200);

    /* ===== G. no same-user fallback when a dedicated identity is required ===== */
    const home2 = mk('m313s-h2-'); fs.writeFileSync(path.join(home2, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [], askTimeoutMs: 120000 }));
    const M2 = await createRuntime(mind, { home: home2, provider: provider(), config: { port: 0, numCtx: 8192, capabilities: false, authz, fileWrite: { enabled: true, workspace: ws, maxBytes: 4096, targetMode: 'ids', requireDedicatedIdentity: true, brokerMode: 'process' }, memory: { embedder: { type: 'hashing' } } } });
    await M2.start();
    t.ok('dedicated identity: with it required, same-user process mode is refused outright; no write tool exists to fall back to, even while Claw and the other Mind run', !M2.registry.has('write_workspace_file') && /dedicated/.test(M2.extra.fileWrite.error));
    await M2.stop();

    /* ===== H. one agent stopping does not stop the other ===== */
    await C.stop();
    t.ok('independent: stopping Claw leaves Mind serving', (await call(M, M.ownerToken, 'GET', '/health')).status === 200);
  } finally {
    await Promise.all([M.stop().catch(() => {}), C.stop().catch(() => {})]); await fake.close(); cleanup.forEach(rm);
  }
};

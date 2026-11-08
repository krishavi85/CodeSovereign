'use strict';
/* M3.13 phase 2: the local approval panel, exercised over real HTTP against a real SovereignMind runtime (scripted model, disposable folders). It checks that what the
 * panel shows comes from the bound record, that blocked / changed / stale requests cannot be approved even by a page that lies, and that approve and deny reach the agent
 * through the normal owner-credential API. Not covered: a human reading the screen, a browser rendering (checked separately by hand), accessibility, OS isolation. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const mind = require('../agents/sovereignmind');
const OWN = require('./mind-owner-support');
const createRuntime = OWN.wrapCreateRuntime(require('../agents/shared/runtime').createRuntime);
const { createOllamaProvider } = require('../agents/shared/ollama');
const { startFakeOllama } = require('../agents/shared/fake-ollama');
const { startPanel } = require('../agents/sovereignmind/approval-panel');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const fwd = (p) => p.replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIRECT = { kind: 'direct', channel: 'owner' };

module.exports = async function (t) {
  const fake = await startFakeOllama({ model: 'fake:1b' });
  const cleanup = [];
  const provider = () => createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'native', retries: 0, idleMs: 3000, firstTokenMs: 3000, timeoutMs: 15000 });
  const home = tmp('m313p-home-'), ws = tmp('m313p-ws-'); cleanup.push(home, ws);
  fs.mkdirSync(path.join(ws, 'notes'));
  fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [], askTimeoutMs: 120000 }));
  const authz = { version: 1, user: 'owner', agents: ['sovereignmind'], sandbox: { effects: ['file'] }, workspace: { roots: [ws], hosts: [] }, grants: [{ id: 'w', tool: 'write_workspace_file', effect: 'file', resources: ['file:' + fwd(ws) + '/*'], approval: 'required' }] };
  const rt = await createRuntime(mind, { home, provider: provider(), config: { port: 0, numCtx: 8192, capabilities: false, authz, fileWrite: { enabled: true, workspace: ws, maxBytes: 4096, targetMode: 'ids', broker: { exposeTestApi: true } }, memory: { embedder: { type: 'hashing' } } } });
  await rt.start();
  const agentUrl = 'http://127.0.0.1:' + rt.api.port;
  let panel = null, panelLate = null, n = 0;
  const sid = rt.store.createSession('t').id;
  rt.store.appendMessage(sid, { role: 'user', content: 'Create notes/a.txt, notes/b.txt, notes/c.txt, notes/d.txt, notes/e.txt', origin: DIRECT });
  const ctx = () => ({ agent: 'sovereignmind', sessionId: sid, runId: 'r-' + (++n), permissions: rt.permissions, approvals: rt.approvals, audit: rt.audit, emit() {} });
  const pendingN = async (k) => { for (let i = 0; i < 150 && rt.approvals.list().length < k; i++) await sleep(20); return rt.approvals.list(); };
  const H = () => ({ 'x-panel-token': panel.token, 'content-type': 'application/json' });
  const pj = async (method, p, body, headers, base) => { const r = await fetch((base || panel.url).replace(/\/$/, '') + p, { method, headers: headers || H(), body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null), headers: r.headers }; };
  const start = async (target, content) => { const p = rt.registry.call('write_workspace_file', { target, content }, ctx()); await pendingN(1); const list = await pendingN(1); return { p, id: list[list.length - 1].id }; };
  try {
    t.ok('panel: refuses to start without a registered presenter key or an owner token', await startPanel({ agentUrl, approverSecret: rt.approverSecret, audience: 'sovereignmind', presenter: { id: 'x', key: 'short' } }).then(() => false, () => true) && await startPanel({ agentUrl, ownerToken: '', presenter: OWN.PRESENTER }).then(() => false, () => true));
    panel = await startPanel({ agentUrl, approverSecret: rt.approverSecret, audience: 'sovereignmind', presenter: OWN.PRESENTER });

    /* page and browser safety */
    const pageRes = await fetch(panel.url);
    const page = await pageRes.text();
    t.ok('page: served on loopback with a strict content-security-policy and no caching', pageRes.status === 200 && /default-src 'none'/.test(pageRes.headers.get('content-security-policy')) && /frame-ancestors 'none'/.test(pageRes.headers.get('content-security-policy')) && pageRes.headers.get('cache-control') === 'no-store');
    t.ok('page: the owner token and the presenter key are not in the page', !page.includes(rt.ownerToken) && !page.includes(OWN.PRESENTER.key) && !page.includes(rt.token));
    t.ok('page: the DOM is built with textContent only (no innerHTML, no document.write, no eval)', !/innerHTML|outerHTML|document\.write|eval\(|insertAdjacentHTML/.test(page));
    t.equal('api: no panel token is refused', (await pj('GET', '/api/pending', null, {})).status, 401);
    t.equal('api: a wrong panel token is refused', (await pj('GET', '/api/pending', null, { 'x-panel-token': 'a'.repeat(48) })).status, 401);
    t.equal('api: a foreign Origin is refused', (await pj('GET', '/api/pending', null, Object.assign(H(), { origin: 'http://evil.example' }))).status, 403);
    t.equal('api: a cross-site request is refused', (await pj('GET', '/api/pending', null, Object.assign(H(), { 'sec-fetch-site': 'cross-site' }))).status, 403);
    // fetch() cannot set Host, so this one uses a raw request
    const rawStatus = (host) => new Promise((resolve, reject) => { const rq = require('http').request({ host: '127.0.0.1', port: panel.port, path: '/api/pending', headers: { host, 'x-panel-token': panel.token } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }); rq.on('error', reject); rq.end(); });
    t.equal('api: a different Host header (DNS rebinding) is refused', await rawStatus('evil.example:' + panel.port), 403);
    t.equal('api: the panel\'s own host name is accepted', await rawStatus('localhost:' + panel.port), 200);
    t.equal('api: nothing pending shows an empty list', (await pj('GET', '/api/pending')).body.items.length, 0);

    /* approve: shown record, then the approval reaches the agent and the file is written exactly */
    const hostile = '<img src=x onerror=alert(1)> line two\n"quoted" & more';
    const a1 = await start('T1', hostile);
    const list1 = (await pj('GET', '/api/pending')).body.items;
    const it = list1[0];
    t.ok('pending: one item, presented ok, for the request the agent holds', list1.length === 1 && it.ok && it.id === a1.id);
    t.ok('pending: the fields come from the bound record (operation, tool, agent, user, target, hash, expiry)', it.fields.tool === 'write_workspace_file' && it.fields.agent === 'sovereignmind' && it.fields.user === 'owner' && it.fields.targets.length === 1 && /notes[\\/]a\.txt$/.test(it.fields.targets[0].replace(/^file:/, '')) && /^[a-f0-9]{64}$/.test(it.fields.argsHash) && it.fields.expiresAt > Date.now());
    t.ok('pending: the complete proposed content is shown, including markup, as plain text', it.text.includes('onerror=alert(1)') && it.text.includes('line two') && it.text.includes('quoted'));
    t.ok('pending: permission consequences are stated and are built from the bound fields', it.consequences.length === 4 && /once/.test(it.consequences[1]) && it.consequences[0].includes('write_workspace_file'));
    t.ok('pending: the text shown is exactly the canonical rendering the guard verifies', it.text === require('../agents/sovereignmind/approval-display').render(rt.approvals.list()[0].info.display));
    const mismatch = await pj('POST', '/api/decide', { id: it.id, decision: 'allow', bind: it.bind, textHash: 'f'.repeat(64) });
    t.ok('approve: a page that reports a different text hash than the agent now holds is refused, request stays pending', mismatch.status === 409 && /on screen/.test(mismatch.body.reason) && rt.approvals.list().length === 1);
    const wrongBind = await pj('POST', '/api/decide', { id: it.id, decision: 'allow', bind: 'e'.repeat(64), textHash: it.textHash });
    t.ok('approve: a wrong binding hash is refused, request stays pending', wrongBind.status === 409 && rt.approvals.list().length === 1);
    t.ok('approve: nothing was written by refused attempts', !fs.existsSync(path.join(ws, 'notes', 'a.txt')));
    const ok1 = await pj('POST', '/api/decide', { id: it.id, decision: 'allow', bind: it.bind, textHash: it.textHash });
    const r1 = await a1.p;
    t.ok('approve: the approval is accepted through the owner-credential API and the write happens', ok1.body.decided === true && r1.ok === true && fs.existsSync(path.join(ws, 'notes', 'a.txt')));
    t.equal('approve: the file holds exactly the content that was shown', fs.readFileSync(path.join(ws, 'notes', 'a.txt'), 'utf8'), hostile);
    t.equal('approve: a second approval for the same request is refused (no longer pending)', (await pj('POST', '/api/decide', { id: it.id, decision: 'allow', bind: it.bind, textHash: it.textHash })).status, 409);

    /* deny */
    const a2 = await start('T2', 'should never be written');
    const it2 = (await pj('GET', '/api/pending')).body.items[0];
    const d2 = await pj('POST', '/api/decide', { id: it2.id, decision: 'deny', bind: it2.bind });
    const r2 = await a2.p;
    t.ok('deny: denial reaches the agent, nothing is written and the run is told so', d2.body.decided === true && !fs.existsSync(path.join(ws, 'notes', 'b.txt')) && r2.ok === false && r2.denied === true);

    /* blocked: the queue's record was altered (content no longer matches the bound hash) */
    const a3 = await start('T3', 'original content');
    const entry3 = rt.approvals.list().find((e) => e.id !== it.id && e.id !== it2.id);
    entry3.info.fullArgs = entry3.info.fullArgs.replace('original content', 'DIFFERENT content');
    const it3 = (await pj('GET', '/api/pending')).body.items.find((x) => x.id === entry3.id);
    t.ok('blocked: changed content is listed as blocked with the reason and shows no approvable text', it3 && it3.ok === false && /changed or shortened/.test(it3.problems.join(' ')) && !it3.text && !it3.bind);
    const b3 = await pj('POST', '/api/decide', { id: entry3.id, decision: 'allow', bind: entry3.info.bind, textHash: 'x' });
    t.ok('blocked: a page that tries to approve it anyway is refused and nothing is written', b3.status === 409 && /blocked/.test(b3.body.reason) && !fs.existsSync(path.join(ws, 'notes', 'c.txt')) && rt.approvals.list().some((e) => e.id === entry3.id));
    const dn3 = await pj('POST', '/api/decide', { id: entry3.id, decision: 'deny' });
    await a3.p.catch(() => {});
    t.ok('blocked: the owner can still deny it', dn3.body.decided === true && !fs.existsSync(path.join(ws, 'notes', 'c.txt')));

    /* stale: a panel whose clock is past the expiry cannot approve */
    const a4 = await start('T4', 'stale content');
    panelLate = await startPanel({ agentUrl, approverSecret: rt.approverSecret, audience: 'sovereignmind', presenter: OWN.PRESENTER, clock: () => Date.now() + 24 * 3600 * 1000 });
    const lateItem = (await pj('GET', '/api/pending', null, { 'x-panel-token': panelLate.token }, panelLate.url)).body.items[0];
    t.ok('stale: an expired request is blocked as stale', lateItem && lateItem.ok === false && /stale|expired/.test(lateItem.problems.join(' ')));
    const lateTry = await pj('POST', '/api/decide', { id: lateItem.id, decision: 'allow', bind: 'x', textHash: 'y' }, { 'x-panel-token': panelLate.token, 'content-type': 'application/json' }, panelLate.url);
    t.ok('stale: approving it is refused', lateTry.status === 409 && !fs.existsSync(path.join(ws, 'notes', 'd.txt')));
    await pj('POST', '/api/decide', { id: lateItem.id, decision: 'deny' });
    await a4.p.catch(() => {});

    /* a request the agent no longer holds */
    t.equal('gone: deciding an unknown request id is refused', (await pj('POST', '/api/decide', { id: 'apr-doesnotexist', decision: 'allow', bind: 'x', textHash: 'y' })).status, 409);
    t.equal('input: a malformed decision is rejected', (await pj('POST', '/api/decide', { id: 'x', decision: 'maybe' })).status, 400);
  } finally {
    if (panel) await panel.close(); if (panelLate) await panelLate.close();
    await rt.stop(); await fake.close(); cleanup.forEach(rm);
  }
};

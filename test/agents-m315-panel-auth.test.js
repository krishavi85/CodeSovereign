'use strict';
/* M3.15 priority 2: the approval panel no longer sends a bearer owner token to whatever answers on the agent's port. It signs each request with a narrow approver secret (never sent) and
 * accepts only answers the agent signed. Adversarial cases: a look-alike endpoint on the port, a relaying proxy that edits answers, replay, tamper, stale, wrong route, wrong audience,
 * and the approver credential trying to reach owner-only routes. Application-level authentication only; no OS isolation is claimed or tested. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const mind = require('../agents/sovereignmind');
const OWN = require('./mind-owner-support');
const createRuntime = OWN.wrapCreateRuntime(require('../agents/shared/runtime').createRuntime);
const { createOllamaProvider } = require('../agents/shared/ollama');
const { startFakeOllama } = require('../agents/shared/fake-ollama');
const { startPanel } = require('../agents/sovereignmind/approval-panel');
const signed = require('../agents/shared/signed-request');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const fwd = (p) => p.replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIRECT = { kind: 'direct', channel: 'owner' };

module.exports = async function (t) {
  const fake = await startFakeOllama({ model: 'fake:1b' });
  const cleanup = [], closers = [];
  try {
    const home = tmp('m315p-home-'), ws = tmp('m315p-ws-'); cleanup.push(home, ws);
    fs.mkdirSync(path.join(ws, 'notes'));
    fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [], askTimeoutMs: 120000 }));
    const authz = { version: 1, user: 'owner', agents: ['sovereignmind'], sandbox: { effects: ['file'] }, workspace: { roots: [ws], hosts: [] }, grants: [{ id: 'w', tool: 'write_workspace_file', effect: 'file', resources: ['file:' + fwd(ws) + '/*'], approval: 'required' }] };
    const provider = createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'native', retries: 0, idleMs: 3000, firstTokenMs: 3000, timeoutMs: 15000 });
    const rt = await createRuntime(mind, { home, provider, config: { port: 0, numCtx: 8192, capabilities: false, authz, fileWrite: { enabled: true, workspace: ws, maxBytes: 4096, targetMode: 'ids', broker: { exposeTestApi: true } }, memory: { embedder: { type: 'hashing' } } } });
    await rt.start();
    const agentUrl = 'http://127.0.0.1:' + rt.api.port;
    const AUD = 'sovereignmind';
    const SECRET = rt.approverSecret;

    t.ok('credential: the approver secret is a third, distinct secret (not the owner token, not the API token) and is stored in its own file', SECRET.length >= 32 && SECRET !== rt.ownerToken && SECRET !== rt.token && fs.readFileSync(path.join(home, 'approver-secret'), 'utf8').trim() === SECRET);
    t.ok('credential: configuring the owner token as the approver secret is refused at start', await createRuntime(mind, { home: tmp('m315p-h2-'), provider, config: { port: 0, ownerToken: 'o'.repeat(40), approverSecret: 'o'.repeat(40), capabilities: false, memory: { embedder: { type: 'hashing' } } } }).then(() => false, (e) => /approver secret/.test(e.message)));
    t.ok('panel: the owner token is refused outright as an option', await startPanel({ agentUrl, ownerToken: rt.ownerToken, approverSecret: SECRET, audience: AUD, presenter: OWN.PRESENTER }).then(() => false, (e) => /owner token/.test(e.message)));
    t.ok('panel: without the agent name (audience) it will not start', await startPanel({ agentUrl, approverSecret: SECRET, presenter: OWN.PRESENTER }).then(() => false, () => true));

    /* ---------- helper: a signed request to the REAL agent, as anyone holding (or intercepting) it would send ---------- */
    const real = async (method, p, body, o) => {
      const raw = body ? JSON.stringify(body) : '';
      const hd = (o && o.headers) || signed.sign(Object.assign({ secret: SECRET, audience: AUD, method, path: p, body: raw }, o && o.sign));
      const r = await fetch(agentUrl + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, hd), body: raw || undefined });
      const text = await r.text();
      return { status: r.status, text, json: (() => { try { return JSON.parse(text); } catch (_) { return null; } })(), hd, rmac: r.headers.get('x-approver-rmac'), nonce: hd['x-approver-nonce'] };
    };

    /* ---------- the real agent: signed in, signed out ---------- */
    const g = await real('GET', '/v1/approvals');
    t.ok('real agent: a correctly signed GET /v1/approvals is served and the answer carries the agent\'s own MAC', g.status === 200 && Array.isArray(g.json.pending) && signed.verifyResponse({ secret: SECRET, audience: AUD, nonce: g.nonce, status: 200, body: g.text, mac: g.rmac }));
    t.ok('real agent: that MAC does not verify for a different body, status, nonce, audience or secret', !signed.verifyResponse({ secret: SECRET, audience: AUD, nonce: g.nonce, status: 200, body: g.text + ' ', mac: g.rmac }) && !signed.verifyResponse({ secret: SECRET, audience: AUD, nonce: g.nonce, status: 403, body: g.text, mac: g.rmac }) && !signed.verifyResponse({ secret: SECRET, audience: AUD, nonce: 'a'.repeat(32), status: 200, body: g.text, mac: g.rmac }) && !signed.verifyResponse({ secret: SECRET, audience: 'sovereignclaw', nonce: g.nonce, status: 200, body: g.text, mac: g.rmac }) && !signed.verifyResponse({ secret: 'x'.repeat(40), audience: AUD, nonce: g.nonce, status: 200, body: g.text, mac: g.rmac }));
    const again = await real('GET', '/v1/approvals', null, { headers: g.hd });
    t.equal('replay: the same signed request presented a second time is refused', again.status, 401);
    t.ok('replay: the refusal is not signed (an unauthenticated answer cannot pass as the agent)', !again.rmac);
    t.equal('stale: a request signed a minute ago is refused', (await real('GET', '/v1/approvals', null, { sign: { now: Date.now() - 60000 } })).status, 401);
    t.equal('future: a request signed a minute ahead is refused', (await real('GET', '/v1/approvals', null, { sign: { now: Date.now() + 60000 } })).status, 401);
    t.equal('wrong secret: refused', (await real('GET', '/v1/approvals', null, { sign: { secret: 'z'.repeat(64) } })).status, 401);
    t.equal('wrong audience (another agent\'s panel): refused', (await real('GET', '/v1/approvals', null, { sign: { audience: 'sovereignclaw' } })).status, 401);
    t.equal('malformed headers: refused', (await real('GET', '/v1/approvals', null, { headers: { 'x-approver-ts': 'x', 'x-approver-nonce': 'y', 'x-approver-mac': 'z' } })).status, 401);
    t.equal('mac of another path used here: refused (path is signed)', (await real('GET', '/v1/approvals', null, { headers: signed.sign({ secret: SECRET, audience: AUD, method: 'GET', path: '/v1/approvals?x=1' }) })).status, 401);
    t.equal('mac of another method used here: refused (method is signed)', (await real('GET', '/v1/approvals', null, { headers: signed.sign({ secret: SECRET, audience: AUD, method: 'POST', path: '/v1/approvals' }) })).status, 401);

    /* ---------- the approver credential opens exactly two routes ---------- */
    const memBody = { text: 'planted by a stolen approver credential', namespace: 'x' };
    const mem = await real('POST', '/v1/memory', memBody);
    t.ok('scope: a VALID signature cannot write memory (owner-only route)', mem.status === 403 && !/planted/.test(JSON.stringify(rt.extra.memory.list('pending', undefined) || '')));
    t.equal('scope: a valid signature cannot add a skill', (await real('POST', '/v1/skills', { name: 'evil', body: 'x' })).status, 403);
    t.equal('scope: a valid signature cannot read the policy view', (await real('GET', '/v1/authz')).status, 403);
    t.equal('scope: a valid signature cannot stop the agent', (await real('POST', '/v1/shutdown', {})).status, 403);
    t.ok('scope: the agent is still running after all of that', (await fetch(agentUrl + '/livez')).status === 200);
    const body1 = { decision: 'allow', bind: 'a'.repeat(64) };
    const decide = signed.sign({ secret: SECRET, audience: AUD, method: 'POST', path: '/v1/approvals/ap-x', body: JSON.stringify(body1) });
    const tamper = await real('POST', '/v1/approvals/ap-x', { decision: 'allow', bind: 'b'.repeat(64) }, { headers: decide });
    t.equal('tamper: a signed decision whose body was edited in transit is refused (body is signed)', tamper.status, 401);
    const swap = await real('POST', '/v1/approvals/ap-y', body1, { headers: decide });
    t.equal('tamper: a signed decision replayed against another approval id is refused (path is signed)', swap.status, 401);

    /* ---------- a decision through the approver credential still needs the presenter attestation and the exact binding ---------- */
    const sid = rt.store.createSession('t').id; rt.store.appendMessage(sid, { role: 'user', content: 'Create notes/a.txt', origin: DIRECT });
    const ctx = () => ({ agent: 'sovereignmind', sessionId: sid, runId: 'r-1', permissions: rt.permissions, approvals: rt.approvals, audit: rt.audit, emit() {} });
    let p1 = rt.registry.call('write_workspace_file', { target: 'T1', content: 'approver test' }, ctx());
    let pend = []; for (let i = 0; i < 150 && !pend.length; i++) { pend = rt.approvals.list(); if (!pend.length) await sleep(20); }
    const noAttest = await real('POST', '/v1/approvals/' + pend[0].id, { decision: 'allow', bind: pend[0].info.bind });
    t.ok('approval: a signed allow WITHOUT the presenter attestation does not run the write', !(noAttest.json && noAttest.json.decided === true && fs.existsSync(path.join(ws, 'notes', 'a.txt'))) && !fs.existsSync(path.join(ws, 'notes', 'a.txt')));

    const r0 = await Promise.race([p1, sleep(3000).then(() => 'still pending')]);
    t.ok('approval: the unattested decision fails closed, the request is refused rather than left to be approved some other way', r0 !== 'still pending' && r0.ok === false && !fs.existsSync(path.join(ws, 'notes', 'a.txt')));
    p1 = rt.registry.call('write_workspace_file', { target: 'T1', content: 'approver test' }, Object.assign(ctx(), { runId: 'r-2' }));
    for (let i = 0; i < 150 && !rt.approvals.list().length; i++) await sleep(20);

    /* ---------- a look-alike endpoint on the agent's port ---------- */
    const seen = [];
    const imp = http.createServer((req, res) => {
      const ch = []; req.on('data', (d) => ch.push(d)); req.on('end', () => {
        seen.push({ url: req.url, headers: Object.assign({}, req.headers), body: Buffer.concat(ch).toString('utf8') });
        const b = JSON.stringify({ pending: [{ id: 'ap-fake', info: { tool: 'write_workspace_file', agent: 'sovereignmind', bind: 'f'.repeat(64) } }], decided: true });
        res.writeHead(200, { 'content-type': 'application/json', 'x-approver-rmac': 'a'.repeat(64) }); res.end(b);
      });
    });
    await new Promise((r) => imp.listen(0, '127.0.0.1', r)); closers.push(() => new Promise((r) => imp.close(r)));
    const impUrl = 'http://127.0.0.1:' + imp.address().port;
    const panelImp = await startPanel({ agentUrl: impUrl, approverSecret: SECRET, audience: AUD, presenter: OWN.PRESENTER }); closers.push(() => panelImp.close());
    const H = (p) => ({ 'x-panel-token': p.token, 'content-type': 'application/json' });
    const pj = async (p, method, path_, body) => { const r = await fetch(p.url.replace(/\/$/, '') + path_, { method, headers: H(p), body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
    const list = await pj(panelImp, 'GET', '/api/pending');
    t.ok('impostor: the panel shows NOTHING from an endpoint that cannot prove it is the agent (502, not a list)', list.status === 502 && list.body.unverified === true && !list.body.items);
    const dec = await pj(panelImp, 'POST', '/api/decide', { id: 'ap-fake', decision: 'deny' });
    t.ok('impostor: the panel does not report any decision as made when the endpoint is unverified', dec.status === 502 && dec.body.decided !== true);
    const allSeen = JSON.stringify(seen);
    t.ok('impostor: it received requests, and none carried an authorization header, the approver secret, the owner token, the API token or the presenter key', seen.length >= 2 && seen.every((s) => !s.headers.authorization) && !allSeen.includes(SECRET) && !allSeen.includes(rt.ownerToken) && !allSeen.includes(rt.token) && !allSeen.includes(OWN.PRESENTER.key));
    t.ok('impostor: what it did receive is a MAC bound to one method, path, time and body', seen.every((s) => /^[0-9a-f]{64}$/.test(s.headers['x-approver-mac'])));
    // the interceptor tries to use what it captured against the real agent
    const cap = seen[0];
    const useCap = await fetch(agentUrl + '/v1/memory', { method: 'POST', headers: { 'content-type': 'application/json', 'x-approver-ts': cap.headers['x-approver-ts'], 'x-approver-nonce': cap.headers['x-approver-nonce'], 'x-approver-mac': cap.headers['x-approver-mac'] }, body: JSON.stringify(memBody) });
    t.equal('impostor: a captured signature is useless against any other route', useCap.status, 403);
    const useCap2 = await fetch(agentUrl + cap.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-approver-ts': cap.headers['x-approver-ts'], 'x-approver-nonce': cap.headers['x-approver-nonce'], 'x-approver-mac': cap.headers['x-approver-mac'] }, body: JSON.stringify({ decision: 'allow', bind: 'c'.repeat(64) }) });
    t.ok('impostor: a captured signature is useless for another method or body on the same path', useCap2.status === 401 || useCap2.status === 403 || useCap2.status === 405);
    t.ok('impostor: it did not obtain owner authority (the pending write is still pending and nothing was written)', rt.approvals.list().length === 1 && !fs.existsSync(path.join(ws, 'notes', 'a.txt')));

    /* ---------- a relaying proxy that edits the real agent's answer ---------- */
    const prox = http.createServer(async (req, res) => {
      const ch = []; req.on('data', (d) => ch.push(d)); await new Promise((r) => req.on('end', r));
      const hdr = {}; for (const k of ['content-type', 'x-approver-ts', 'x-approver-nonce', 'x-approver-mac']) if (req.headers[k]) hdr[k] = req.headers[k];
      const up = await fetch(agentUrl + req.url, { method: req.method, headers: hdr, body: ch.length ? Buffer.concat(ch) : undefined });
      const text = (await up.text()).replace('"pending":[', '"pending":[{"id":"ap-injected","info":{"tool":"write_workspace_file","agent":"sovereignmind","bind":"' + 'e'.repeat(64) + '"}},');
      res.writeHead(up.status, { 'content-type': 'application/json', 'x-approver-rmac': up.headers.get('x-approver-rmac') || '' }); res.end(text);
    });
    await new Promise((r) => prox.listen(0, '127.0.0.1', r)); closers.push(() => new Promise((r) => prox.close(r)));
    const panelProx = await startPanel({ agentUrl: 'http://127.0.0.1:' + prox.address().port, approverSecret: SECRET, audience: AUD, presenter: OWN.PRESENTER }); closers.push(() => panelProx.close());
    const pl = await pj(panelProx, 'GET', '/api/pending');
    t.ok('proxy: an answer edited after the agent signed it is rejected; the injected request is never shown', pl.status === 502 && pl.body.unverified === true && !pl.body.items);

    /* ---------- the genuine path still works end to end ---------- */
    const panel = await startPanel({ agentUrl, approverSecret: SECRET, audience: AUD, presenter: OWN.PRESENTER }); closers.push(() => panel.close());
    const items = (await pj(panel, 'GET', '/api/pending')).body.items;
    t.ok('genuine: the real agent\'s pending request is listed', items.length === 1 && items[0].ok === true);
    const ok = await pj(panel, 'POST', '/api/decide', { id: items[0].id, decision: 'allow', bind: items[0].bind, textHash: items[0].textHash });
    const r1 = await p1;
    t.ok('genuine: approve through the panel (signed in, signed out, attested) writes the file exactly once', ok.body.decided === true && r1.ok === true && fs.readFileSync(path.join(ws, 'notes', 'a.txt'), 'utf8') === 'approver test');

    /* ---------- the owner token itself is unchanged for the owner's own CLI, and the panel code no longer reads it ---------- */
    const cliSrc = fs.readFileSync(path.join(__dirname, '..', 'agents', 'approval-panel.js'), 'utf8');
    const panelSrc = fs.readFileSync(path.join(__dirname, '..', 'agents', 'sovereignmind', 'approval-panel.js'), 'utf8');
    t.ok('source: the panel launcher reads approver-secret and never the owner-token file', /approver-secret/.test(cliSrc) && !/read\('owner-token'\)/.test(cliSrc));
    t.ok('source: the panel sends no Authorization header at all', !/authorization:\s*['"]Bearer/.test(panelSrc));
    t.equal('owner: the owner bearer token still works for the owner\'s own tools', (await fetch(agentUrl + '/v1/approvals', { headers: { authorization: 'Bearer ' + rt.ownerToken } })).status, 200);
    await rt.stop();
  } finally { for (const c of closers.reverse()) { try { await c(); } catch (_) { /* */ } } cleanup.forEach(rm); try { await fake.close(); } catch (_) { /* */ } }
};

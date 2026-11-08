'use strict';
/* M3.14 remediation: regression tests for defects reproduced by the independent review (see docs/agents/M3_14_SECURITY_ACCEPTANCE_REPORT.md). Each check below failed on the
 * M3.13 baseline (ec85466) when the reviewer's scripts were run against it; the reviewers' scripts are the primary evidence, these tests keep the fixes from regressing.
 *   A. approval / memory / skill routes are owner-only; the log does not carry pending requests      (review A F3, F4; B F3)
 *   B. the panel does not hand its token to a caller that lacks the launch secret                    (review A F1)
 *   C. the approval text shows invisible and bidi characters as visible escapes                      (review A F5)
 *   D. an event the agent emits for itself never has more tools than the run that emitted it         (review B F1)
 *   E. a batch whose broker died or was aborted reports what is actually on disk                     (review C F1)
 * Scripted model, real HTTP, disposable folders. Not covered: the broker being killed for real (reviewer script a9-e2e-batch-kill.js reproduced it; here a stub broker raises the same errors). */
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
const { startPanel } = require('../agents/sovereignmind/approval-panel');
const { createFileWriteTools } = require('../agents/sovereignmind/filewrite');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const fwd = (p) => p.replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => require('crypto').createHash('sha256').update(s).digest('hex');
const DIRECT = { kind: 'direct', channel: 'owner' };

module.exports = async function (t) {
  const fake = await startFakeOllama({ model: 'fake:1b' });
  const cleanup = [];
  const mk = (p) => { const d = tmp(p); cleanup.push(d); return d; };
  const provider = () => createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'native', retries: 0, idleMs: 3000, firstTokenMs: 3000, timeoutMs: 15000 });
  const stops = [];
  try {
    const home = mk('m314-home-'), ws = mk('m314-ws-'); fs.mkdirSync(path.join(ws, 'notes'));
    fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [], askTimeoutMs: 120000 }));
    const authz = { version: 1, user: 'owner', agents: ['sovereignmind'], sandbox: { effects: ['file'] }, workspace: { roots: [ws], hosts: [] }, grants: [{ id: 'w', tool: 'write_workspace_file', effect: 'file', resources: ['file:' + fwd(ws) + '/*'], approval: 'required' }] };
    const rt = await createRuntime(mind, { home, provider: provider(), config: { port: 0, numCtx: 8192, capabilities: false, authz, fileWrite: { enabled: true, workspace: ws, maxBytes: 4096, targetMode: 'ids', broker: { exposeTestApi: true } }, memory: { embedder: { type: 'hashing' } } } });
    await rt.start(); stops.push(() => rt.stop());
    const call = (token, method, p, body) => fetch('http://127.0.0.1:' + rt.api.port + p, { method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

    /* ===== A. owner-only routes, no pending content in the log ===== */
    const MARK = 'PENDING-CONTENT-MARKER-' + Date.now();
    const sid = rt.store.createSession('t').id; rt.store.appendMessage(sid, { role: 'user', content: 'Create notes/a.txt', origin: DIRECT });
    const pw = rt.registry.call('write_workspace_file', { target: 'T1', content: MARK }, { agent: 'sovereignmind', sessionId: sid, runId: 'r-1', permissions: rt.permissions, approvals: rt.approvals, audit: rt.audit, emit() {} });
    for (let i = 0; i < 150 && !rt.approvals.list().length; i++) await sleep(20);
    const ent = rt.approvals.list()[0];
    t.equal('routes: GET /v1/approvals with the general API token is refused (it listed full pending content before)', (await call(rt.token, 'GET', '/v1/approvals')).status, 403);
    const own = await call(rt.ownerToken, 'GET', '/v1/approvals');
    t.ok('routes: the owner credential still lists pending approvals', own.status === 200 && own.body.pending.length === 1 && JSON.stringify(own.body).includes(MARK));
    t.equal('routes: deciding any approval with the API token is refused outright (non-privileged ones included)', (await call(rt.token, 'POST', '/v1/approvals/' + ent.id, { decision: 'allow' })).status, 403);
    t.ok('routes: the refused attempt did not decide it', rt.approvals.list().length === 1);
    const ownedRoutes = [['POST', '/v1/memory', { text: 'x' }], ['POST', '/v1/memory/mem-x/approve', {}], ['POST', '/v1/memory/mem-x/reject', {}], ['POST', '/v1/memory/mem-x/attest', {}], ['POST', '/v1/memory/mem-x/delete', {}],
      ['POST', '/v1/skills', { name: 'helper', description: 'd', body: 'b' }], ['POST', '/v1/skills/helper/versions', { description: 'd', body: 'b' }], ['POST', '/v1/skills/helper/versions/1/approve', {}], ['POST', '/v1/skills/helper/versions/1/reject', {}], ['POST', '/v1/skills/helper/rollback', { version: 1 }]];
    for (const [m, p, b] of ownedRoutes) t.equal('routes: ' + m + ' ' + p + ' needs the owner credential (API token gets 403)', (await call(rt.token, m, p, b)).status, 403);
    const planted = await call(rt.ownerToken, 'POST', '/v1/memory', { text: 'The owner prefers tea.' });
    t.ok('routes: the owner credential can still add a note, as a user note', planted.status === 200 && planted.body.status === 'approved');
    t.ok('routes: read-only memory and skill routes still open to the API token', (await call(rt.token, 'GET', '/v1/memory')).status === 200 && (await call(rt.token, 'GET', '/v1/skills')).status === 200);
    const logs = (() => { const out = []; const w = (d) => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); fs.statSync(p).isDirectory() ? w(p) : /\.log$/.test(n) && out.push(p); } }; w(home); return out; })();
    t.ok('log: the pending request\'s content, binding and nonce are not written to the agent log', logs.length > 0 && logs.every((f) => { const s = fs.readFileSync(f, 'utf8'); return !s.includes(MARK) && !s.includes(ent.info.bind) && !s.includes(ent.info.binding.nonce); }));
    await call(rt.ownerToken, 'POST', '/v1/approvals/' + ent.id, { decision: 'deny' }); await pw;

    /* ===== B. panel launch secret ===== */
    const panel = await startPanel({ agentUrl: 'http://127.0.0.1:' + rt.api.port, approverSecret: rt.approverSecret, audience: 'sovereignmind', presenter: OWN.PRESENTER }); stops.push(() => panel.close());
    const page = await (await fetch(panel.url)).text();
    t.ok('panel: an unauthenticated GET / returns a page that does not contain the panel token (it did before)', !page.includes(panel.token) && !page.includes(rt.ownerToken) && !page.includes(OWN.PRESENTER.key));
    t.ok('panel: the launch link carries the secret in the URL fragment, which is never sent to the server', /#[a-f0-9]{12}\.[a-f0-9]{48}$/.test(panel.launchUrl) && !page.includes(panel.launchUrl.split('#')[1]));
    const sess = (b) => fetch(panel.url + 'api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
    t.equal('panel: no launch secret gets no token', (await sess({})).status, 401);
    t.equal('panel: a wrong launch secret gets no token', (await sess({ launch: 'f'.repeat(48) })).status, 401);
    const good = await sess({ launch: panel.launchUrl.split('#')[1] });
    t.ok('panel: the right launch secret returns the session token, which works on the API', good.status === 200 && good.body.token === panel.token && (await fetch(panel.url + 'api/pending', { headers: { 'x-panel-token': good.body.token } })).status === 200);
    t.equal('panel: the API without the token is still refused', (await fetch(panel.url + 'api/pending')).status, 401);
    for (let i = 0; i < 12; i++) await sess({ launch: 'e'.repeat(48) });
    t.equal('panel: repeated wrong launch secrets are rate limited', (await sess({ launch: 'e'.repeat(48) })).status, 429);

    /* ===== C. invisible characters are shown ===== */
    const tricky = 'safe' + String.fromCharCode(0x202e) + 'txt.exe' + String.fromCharCode(0x200b, 0x2028) + 'end' + String.fromCharCode(0x85);
    const sid2 = rt.store.createSession('t2').id; rt.store.appendMessage(sid2, { role: 'user', content: 'Create notes/b.txt', origin: DIRECT });
    const p2 = rt.registry.call('write_workspace_file', { target: 'T1', content: tricky }, { agent: 'sovereignmind', sessionId: sid2, runId: 'r-2', permissions: rt.permissions, approvals: rt.approvals, audit: rt.audit, emit() {} });
    for (let i = 0; i < 150 && !rt.approvals.list().length; i++) await sleep(20);
    const e2 = rt.approvals.list()[0];
    const pr = D.presentApproval(e2, { presenter: OWN.PRESENTER });
    t.ok('display: bidi override, zero-width, line separator and next-line characters appear as visible escapes in the approval text', pr.ok && !new RegExp('[' + String.fromCharCode(0x202e, 0x200b, 0x2028, 0x85) + ']').test(pr.text) && pr.text.indexOf(String.fromCharCode(92) + 'u202e') >= 0 && pr.text.indexOf(String.fromCharCode(92) + 'u200b') >= 0 && pr.text.indexOf(String.fromCharCode(92) + 'u2028') >= 0 && pr.text.indexOf(String.fromCharCode(92) + 'u0085') >= 0);
    const ok2 = await call(rt.ownerToken, 'POST', '/v1/approvals/' + e2.id, { decision: 'allow', bind: pr.echo, attest: pr.attest });
    const r2 = await p2;
    t.ok('display: the attestation over the escaped text is still accepted and the exact bytes are written', ok2.body.decided === true && r2.ok === true && fs.readFileSync(path.join(ws, 'notes', 'b.txt'), 'utf8') === tricky);

    /* ===== D. emit_event cannot widen tools ===== */
    {
      const cHome = mk('m314-ch-'), cRoot = mk('m314-cr-'); fs.writeFileSync(path.join(cHome, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [cRoot], askTimeoutMs: 120000 }));
      const C = await createRuntime(claw, { home: cHome, provider: provider(), config: { port: 0, numCtx: 8192, scheduler: { enabled: false }, gateway: { enabled: false, port: 0 } } });
      await C.start(); stops.push(() => C.stop());
      const sidc = C.store.createSession('c').id;
      const res = await C.registry.subset(['emit_event']).call('emit_event', { type: 'child.event', note: 'x' }, { agent: 'sovereignclaw', sessionId: sidc, runId: 'r-c', permissions: C.permissions, approvals: C.approvals, audit: C.audit, emit() {}, registry: C.registry.subset(['emit_event']) });
      const ev = C.extra.events.list(10).find((x) => x.type === 'child.event');
      t.ok('emit_event: the event the agent emits carries exactly the emitting run\'s tool list, not "everything"', res.ok === true && ev && JSON.stringify(ev.tools) === JSON.stringify(['emit_event']));
    }

    /* ===== E. batch: what is on disk is what is reported ===== */
    const ws3 = fs.realpathSync.native(mk('m314-ws3-')); fs.mkdirSync(path.join(ws3, 'notes'));
    const norm = ws3.replace(/\\/g, '/');
    const entries = { T1: 'notes/a.txt', T2: 'notes/b.txt', T3: 'notes/c.txt' };
    const book = { resolve: (_c, id) => entries[id] ? { ok: true, entry: { abs: norm + '/' + entries[id] } } : { ok: false, reason: 'no such target' }, book: () => ({ rejected: [], ids: new Map(), usable: () => false, ignored: [] }) };
    const three = { files: [{ target: 'T1', content: 'A' }, { target: 'T2', content: 'B' }, { target: 'T3', content: 'C' }] };
    const crash = (failAt, mode) => { let k = 0; return { start: async () => {}, write: async (spec) => { k++; const abs = path.join(ws3, spec.path);
      if (k === failAt) { if (mode === 'published') fs.writeFileSync(abs, spec.content); if (mode === 'different') fs.writeFileSync(abs, 'SOMETHING ELSE'); throw Object.assign(new Error('the broker process ended (exit 1)'), { code: 'BROKER_CRASHED', outcomeUnknown: true }); }
      fs.writeFileSync(abs, spec.content); return { ok: true, path: abs, sha256: sha(spec.content), bytes: Buffer.byteLength(spec.content) }; } }; };
    const run = async (broker) => { const tool = createFileWriteTools({ targetMode: 'ids', targets: book, workspace: norm, maxBytes: 4096, allowBatch: true, broker }).find((x) => x.name === 'write_workspace_files'); const ctx = { sessionId: 's', __approval: { by: 'user', bind: 'b'.repeat(64), binding: 'c'.repeat(64), ref: 'ref' } }; try { return { out: await tool.run(three, ctx), ctx }; } catch (e) { return { err: e, ctx }; } };
    const clean = () => ['a', 'b', 'c'].forEach((x) => { try { fs.unlinkSync(path.join(ws3, 'notes', x + '.txt')); } catch (_) { /* */ } });
    const f1 = await run(crash(1, 'published'));
    t.ok('batch recovery: the broker died AFTER publishing the first file: the file is reported as written (verified on disk), never as "nothing was written" or "not written"', f1.err && f1.err.code === 'PARTIAL' && /PARTIAL: 1 of 3/.test(f1.err.message) && /found complete after the failure/.test(f1.err.message) && !/nothing was written/.test(f1.err.message) && !/Not written[^:]*: T1/.test(f1.err.message) && f1.ctx.__detail.files[0].confirmedAfterFailure === true && f1.ctx.__detail.notWritten.join() === 'T2,T3');
    clean();
    const f2 = await run(crash(2, 'published'));
    t.ok('batch recovery: the broker died after publishing the SECOND file: both are reported as written, only the third as not written', f2.err && /PARTIAL: 2 of 3/.test(f2.err.message) && f2.ctx.__detail.files.length === 2 && f2.ctx.__detail.notWritten.join() === 'T3' && fs.existsSync(path.join(ws3, 'notes', 'b.txt')));
    clean();
    const f3 = await run(crash(1, 'absent'));
    t.ok('batch recovery: the broker died BEFORE publishing: "nothing was written" is said only after the disk was checked, and says so', f3.err && /nothing was written/.test(f3.err.message) && /absent/.test(f3.err.message) && f3.err.code === 'BROKER_CRASHED' && !fs.existsSync(path.join(ws3, 'notes', 'a.txt')));
    clean();
    const f4 = await run(crash(2, 'different'));
    t.ok('batch recovery: a different file where the broker was writing is reported as OUTCOME UNKNOWN, not as written and not as absent', f4.err && /OUTCOME UNKNOWN/.test(f4.err.message) && /check it yourself: T2/.test(f4.err.message) && f4.ctx.__detail.unknown.join() === 'T2' && /PARTIAL: 1 of 3/.test(f4.err.message));
    clean();
    const f5 = await run(crash(1, 'different'));
    t.ok('batch recovery: a different file at the very first target is UNCERTAIN, never "nothing was written"', f5.err && /UNCERTAIN/.test(f5.err.message) && !/nothing was written/.test(f5.err.message) && f5.err.code === 'PARTIAL');
    clean();

    /* ===== F. device-like and direction-changing names (review C F6) ===== */
    const fo = require('../agents/sovereignmind/broker/fileops');
    const sup = (n) => String.fromCharCode(n);
    const bad = ['con .txt', 'COM' + sup(0xb9) + '.txt', 'LPT' + sup(0xb2), 'CONOUT$', 'CONIN$.txt', 'a' + sup(0x202e) + 'b.txt', 'a' + sup(0x200b) + 'b.txt'];
    t.ok('names: device names with spaces, superscript digits, CONIN$/CONOUT$ and direction/zero-width controls are refused (all were created on the baseline)', bad.every((n) => fo.checkComponent(n) !== null));
    t.ok('names: ordinary names, names that merely start with a device name, and combining accents are still accepted', ['notes', 'a.txt', 'console.txt', 'com10.txt', 'e' + sup(0x301) + '.txt'].every((n) => fo.checkComponent(n) === null));
  } finally {
    for (const s of stops.reverse()) { try { await s(); } catch (_) { /* */ } }
    await fake.close(); cleanup.forEach(rm);
  }
};

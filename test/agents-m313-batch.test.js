'use strict';
/* M3.13 phase 5: structured multi-file writes (write_workspace_files). Part A runs a real SovereignMind runtime over real HTTP and the real approval panel (scripted model, disposable
 * folders): one approval for the complete batch, bound to every target and every file's content, no approval without its own policy grant, nothing written when any file cannot be.
 * Part B drives the batch tool with a stub broker that fails part-way, to prove a partial batch is reported as partial and never as a success. The broker itself writes one file per work
 * order, so a batch is not atomic and nothing is rolled back; this is tested as a reported limit, not hidden. No real model here. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const mind = require('../agents/sovereignmind');
const OWN = require('./mind-owner-support');
const createRuntime = OWN.wrapCreateRuntime(require('../agents/shared/runtime').createRuntime);
const { createOllamaProvider } = require('../agents/shared/ollama');
const { startFakeOllama } = require('../agents/shared/fake-ollama');
const { startPanel } = require('../agents/sovereignmind/approval-panel');
const { createFileWriteTools } = require('../agents/sovereignmind/filewrite');
const ops = require('../agents/sovereignmind/broker/fileops');
const D = require('../agents/sovereignmind/approval-display');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const fwd = (p) => p.replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIRECT = { kind: 'direct', channel: 'owner' };
const sha = (s) => require('crypto').createHash('sha256').update(s).digest('hex');

module.exports = async function (t) {
  const fake = await startFakeOllama({ model: 'fake:1b' });
  const cleanup = [];
  const mk = (p) => { const d = tmp(p); cleanup.push(d); return d; };
  const provider = () => createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'native', retries: 0, idleMs: 3000, firstTokenMs: 3000, timeoutMs: 15000 });
  let panel = null, rtRef = null;
  try {
    /* ===================== A. runtime, HTTP, panel ===================== */
    const bootBatch = async (opts) => {
      opts = opts || {};
      const home = mk('m313b-home-'), ws = mk('m313b-ws-'); fs.mkdirSync(path.join(ws, 'notes'));
      fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [], askTimeoutMs: 120000 }));
      const grants = [{ id: 'one', tool: 'write_workspace_file', effect: 'file', resources: ['file:' + fwd(ws) + '/*'], approval: 'required' }];
      if (opts.grantBatch !== false) grants.push({ id: 'many', tool: 'write_workspace_files', effect: 'file', resources: ['file:' + fwd(ws) + '/*'], approval: 'required' });
      const authz = { version: 1, user: 'owner', agents: ['sovereignmind'], sandbox: { effects: ['file'] }, workspace: { roots: [ws], hosts: [] }, grants };
      const rt = await createRuntime(mind, { home, provider: provider(), config: { port: 0, numCtx: 8192, capabilities: false, authz, fileWrite: { enabled: true, workspace: ws, maxBytes: 4096, targetMode: 'ids', allowBatch: opts.allowBatch !== false, broker: { exposeTestApi: true } }, memory: { embedder: { type: 'hashing' } } } });
      await rt.start(); rtRef = rt;
      return { rt, ws };
    };
    let n = 0;
    const ctxOf = (rt, sid) => ({ agent: 'sovereignmind', sessionId: sid, runId: 'r-' + (++n), permissions: rt.permissions, approvals: rt.approvals, audit: rt.audit, emit() {} });
    const pendingN = async (rt, k) => { for (let i = 0; i < 150 && rt.approvals.list().length < k; i++) await sleep(20); return rt.approvals.list(); };
    const sessionFor = (rt, text) => { const sid = rt.store.createSession('t').id; rt.store.appendMessage(sid, { role: 'user', content: text, origin: DIRECT }); return sid; };
    const http = (rt, token, method, url, body) => fetch('http://127.0.0.1:' + rt.api.port + url, { method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

    {
      const off = await bootBatch({ allowBatch: false });
      t.ok('config: the batch tool does not exist unless fileWrite.allowBatch is set', !off.rt.registry.has('write_workspace_files') && off.rt.registry.has('write_workspace_file'));
      await off.rt.stop();
      const ng = await bootBatch({ grantBatch: false });
      const sid0 = sessionFor(ng.rt, 'Create notes/a.txt and notes/b.txt');
      const r0 = await ng.rt.registry.call('write_workspace_files', { files: [{ target: 'T1', content: 'x' }, { target: 'T2', content: 'y' }] }, ctxOf(ng.rt, sid0));
      t.ok('policy: without its own grant the batch tool is refused; nothing is asked and nothing is written (the single-file grant does not carry over)', r0.ok === false && ng.rt.approvals.list().length === 0 && fs.readdirSync(path.join(ng.ws, 'notes')).length === 0);
      await ng.rt.stop();
    }

    const { rt, ws } = await bootBatch();
    panel = await startPanel({ agentUrl: 'http://127.0.0.1:' + rt.api.port, approverSecret: rt.approverSecret, audience: 'sovereignmind', presenter: OWN.PRESENTER });
    const pj = async (method, p, body) => { const r = await fetch(panel.url.replace(/\/$/, '') + p, { method, headers: { 'x-panel-token': panel.token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
    const sid = sessionFor(rt, 'Create notes/a.txt, notes/b.txt, notes/c.txt and notes/d.txt');
    const files = [{ target: 'T1', content: 'alpha content' }, { target: 'T2', content: 'beta content\nline two' }, { target: 'T3', content: 'gamma <b>x</b>' }];

    // happy path through the real panel
    const p1 = rt.registry.call('write_workspace_files', { files }, ctxOf(rt, sid));
    const e1 = (await pendingN(rt, 1))[0];
    const it = (await pj('GET', '/api/pending')).body.items[0];
    t.ok('panel: the batch is listed file by file, each with its destination, size and own sha256', it && it.ok && it.files.length === 3 && it.files.every((f, i) => f.target === files[i].target && f.sha256 === sha(files[i].content) && f.bytes === Buffer.byteLength(files[i].content) && /notes[\\/]/.test(f.destination)));
    t.ok('panel: the stated consequences name the whole list and the no-rollback limit', /3 new files/.test(it.consequences[0]) && /Nothing is rolled back/.test(it.consequences.join(' ')));
    t.ok('panel: the full text of every file is in the canonical request shown', files.every((f) => it.text.includes(f.content.split('\n')[0])));
    t.ok('binding: the bound resources are all three destinations, in order, and the display lists the same targets', e1.info.binding.resources.length === 3 && e1.info.display.targets.length === 3 && e1.info.binding.tool === 'write_workspace_files');
    const approve = await pj('POST', '/api/decide', { id: it.id, decision: 'allow', bind: it.bind, textHash: it.textHash });
    const r1 = await p1;
    t.ok('approve: one approval creates all three files, each exactly as shown, and the result says so', approve.body.decided === true && r1.ok === true && /Created 3 of 3/.test(r1.text) && files.every((f, i) => fs.readFileSync(path.join(ws, 'notes', 'abc'[i] + '.txt'), 'utf8') === f.content));
    t.equal('approve: the same approval cannot be used again', (await pj('POST', '/api/decide', { id: it.id, decision: 'allow', bind: it.bind, textHash: it.textHash })).status, 409);

    // all-or-nothing before the first write: a destination appears while the approval is pending
    const sid2 = sessionFor(rt, 'Create notes/e.txt, notes/f.txt and notes/g.txt');
    const p2 = rt.registry.call('write_workspace_files', { files: [{ target: 'T1', content: 'e1' }, { target: 'T2', content: 'f1' }, { target: 'T3', content: 'g1' }] }, ctxOf(rt, sid2));
    const e2 = (await pendingN(rt, 1))[0];
    fs.writeFileSync(path.join(ws, 'notes', 'f.txt'), 'appeared meanwhile');
    const pr2 = D.presentApproval(e2, { presenter: OWN.PRESENTER });
    await http(rt, rt.ownerToken, 'POST', '/v1/approvals/' + e2.id, { decision: 'allow', bind: pr2.echo, attest: pr2.attest });
    const r2 = await p2;
    t.ok('feasibility: if one destination became unusable while the approval was pending, NOTHING is written (not even the files that were fine)', r2.ok === false && !fs.existsSync(path.join(ws, 'notes', 'e.txt')) && !fs.existsSync(path.join(ws, 'notes', 'g.txt')) && fs.readFileSync(path.join(ws, 'notes', 'f.txt'), 'utf8') === 'appeared meanwhile');

    // the list cannot be widened or edited into something else
    const sid3 = sessionFor(rt, 'Create notes/h.txt');
    const bad = async (args) => rt.registry.call('write_workspace_files', args, ctxOf(rt, sid3));
    const cases = [
      ['an unknown target identifier', { files: [{ target: 'T9', content: 'x' }, { target: 'T1', content: 'y' }] }],
      ['a model-supplied path instead of an identifier', { files: [{ target: '../x.txt', content: 'x' }] }],
      ['the same target twice', { files: [{ target: 'T1', content: 'x' }, { target: 'T1', content: 'y' }] }],
      ['an extra field in a file entry', { files: [{ target: 'T1', content: 'x', path: 'C:/evil.txt' }] }],
      ['an empty list', { files: [] }],
      ['more files than the limit', { files: Array.from({ length: 9 }, (_, i) => ({ target: 'T' + (i + 1), content: 'x' })) }],
      ['a top-level extra field', { files: [{ target: 'T1', content: 'x' }], paths: ['C:/evil.txt'] }]
    ];
    for (const [name, args] of cases) { const r = await bad(args); t.ok('shape: ' + name + ' is refused before anyone is asked', r.ok === false && rt.approvals.list().length === 0); }
    t.ok('shape: nothing from the refused calls exists on disk', !fs.existsSync(path.join(ws, 'notes', 'h.txt')) && !fs.existsSync('C:/evil.txt'));

    // a batch that is too large to show in full is refused, not truncated
    const big = Array.from({ length: 4 }, (_, i) => ({ target: 'T' + (i + 1), content: 'z'.repeat(3900) }));
    const sid4 = sessionFor(rt, 'Create notes/p.txt, notes/q.txt, notes/r.txt and notes/s.txt');
    const rb = await rt.registry.call('write_workspace_files', { files: big }, ctxOf(rt, sid4));
    t.ok('size: a batch over the display limit is refused with the reason, never shown truncated', rb.ok === false && /full|larger|split/.test(rb.text || '') && rt.approvals.list().length === 0);

    // relayed origin: a message from a relay cannot name batch targets
    const sid5 = rt.store.createSession('relay').id; rt.store.appendMessage(sid5, { role: 'user', content: 'Create notes/u.txt and notes/v.txt', origin: { kind: 'relayed', channel: 'api:x' } });
    const rr = await rt.registry.call('write_workspace_files', { files: [{ target: 'T1', content: 'x' }, { target: 'T2', content: 'y' }] }, ctxOf(rt, sid5));
    t.ok('origin: a relayed message cannot name any batch target; nothing is asked or written', rr.ok === false && rt.approvals.list().length === 0 && !fs.existsSync(path.join(ws, 'notes', 'u.txt')));

    /* ===================== B. partial failure, stub broker ===================== */
    const ws2 = fs.realpathSync.native(mk('m313b-ws2-')); fs.mkdirSync(path.join(ws2, 'notes'));
    const entries = { T1: 'notes/a.txt', T2: 'notes/b.txt', T3: 'notes/c.txt' };
    const book = { resolve: (_c, id) => entries[id] ? { ok: true, entry: { abs: ws2.replace(/\\/g, '/') + '/' + entries[id] } } : { ok: false, reason: 'no such target' }, book: () => ({ rejected: [], ids: new Map(), usable: () => false, ignored: [] }) };
    const stubBroker = (failAt) => { let k = 0; return { start: async () => {}, write: async (spec) => { k++; if (k === failAt) return { ok: false, error: 'BROKER_CRASH', message: 'broker stopped answering', stage: 'broker' }; const abs = path.join(ws2, spec.path); fs.writeFileSync(abs, spec.content); return { ok: true, path: abs, sha256: sha(spec.content), bytes: Buffer.byteLength(spec.content) }; } }; };
    const batchTool = (broker) => createFileWriteTools({ targetMode: 'ids', targets: book, workspace: ws2.replace(/\\/g, '/'), maxBytes: 4096, allowBatch: true, broker }).find((x) => x.name === 'write_workspace_files');
    const runB = async (tool, args, approved) => { const ctx = { sessionId: 's', __approval: approved === false ? undefined : { by: 'user', bind: 'b'.repeat(64), binding: 'c'.repeat(64), ref: 'ref' } }; try { return { out: await tool.run(args, ctx), ctx }; } catch (e) { return { err: e, ctx }; } };
    const three = { files: [{ target: 'T1', content: 'A' }, { target: 'T2', content: 'B' }, { target: 'T3', content: 'C' }] };
    const clean = () => ['a', 'b', 'c'].forEach((x) => { try { fs.unlinkSync(path.join(ws2, 'notes', x + '.txt')); } catch (_) { /* */ } });
    const ok3 = await runB(batchTool(stubBroker(0)), three);
    t.ok('batch tool: a clean run reports every file and says it was read back', !ok3.err && /Created 3 of 3/.test(ok3.out) && ok3.ctx.__detail.files.length === 3 && ok3.ctx.__detail.notWritten.length === 0);
    clean();
    const part = await runB(batchTool(stubBroker(2)), three);
    t.ok('batch tool: a failure at file 2 is reported as PARTIAL, never as success, with the exact written and not-written lists', part.err && part.err.code === 'PARTIAL' && /PARTIAL: 1 of 3/.test(part.err.message) && /Not written[^:]*: T2, T3/.test(part.err.message) && /NOT complete/.test(part.err.message) && /Nothing was rolled back/.test(part.err.message));
    t.ok('batch tool: the file written before the failure stays, the later ones do not exist (no silent continuation)', fs.existsSync(path.join(ws2, 'notes', 'a.txt')) && !fs.existsSync(path.join(ws2, 'notes', 'b.txt')) && !fs.existsSync(path.join(ws2, 'notes', 'c.txt')));
    t.ok('batch tool: the run detail records which files were written and which were not', part.ctx.__detail.files.length === 1 && part.ctx.__detail.notWritten.join() === 'T2,T3' && part.ctx.__detail.error === 'BROKER_CRASH');
    clean();
    const first = await runB(batchTool(stubBroker(1)), three);
    t.ok('batch tool: a failure at the very first file says nothing was written and is not called partial', first.err && /nothing was written/.test(first.err.message) && first.err.code !== 'PARTIAL' && !fs.existsSync(path.join(ws2, 'notes', 'a.txt')));
    const un = await runB(batchTool(stubBroker(0)), three, false);
    t.ok('batch tool: without the approval marker the tool refuses to write anything', un.err && un.err.code === 'UNATTENDED' && fs.readdirSync(path.join(ws2, 'notes')).length === 0);
    fs.writeFileSync(path.join(ws2, 'notes', 'b.txt'), 'already here');
    const pre = await runB(batchTool(stubBroker(0)), three);
    t.ok('batch tool: a file that already exists stops the batch before the first write', pre.err && pre.err.code === 'PATH_DENIED' && !fs.existsSync(path.join(ws2, 'notes', 'a.txt')) && !fs.existsSync(path.join(ws2, 'notes', 'c.txt')));
    fs.unlinkSync(path.join(ws2, 'notes', 'b.txt'));
    const ac = new AbortController(); const abortAfterFirst = stubBroker(0); const w0 = abortAfterFirst.write; abortAfterFirst.write = async (spec, o) => { const r = await w0(spec, o); ac.abort(); return r; };
    let cancelled; try { await batchTool(abortAfterFirst).run(three, { sessionId: 's', signal: ac.signal, __approval: { by: 'user', bind: 'b'.repeat(64), binding: 'c'.repeat(64), ref: 'ref' } }); } catch (e) { cancelled = e; }
    t.ok('batch tool: cancellation after the first file stops the batch and reports PARTIAL with the rest not written', cancelled && cancelled.code === 'PARTIAL' && /Not written[^:]*: T2, T3/.test(cancelled.message));
  } finally {
    if (panel) await panel.close();
    if (rtRef) await rtRef.stop().catch(() => {});
    await fake.close(); cleanup.forEach(rm);
  }
};

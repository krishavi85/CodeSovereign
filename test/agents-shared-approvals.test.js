'use strict';
/* Shared approval queue v2 contract (agents/shared/approvals.js, route POST /v1/approvals/:id): compatibility review for BOTH agents.
 * The same checks run against a real SovereignClaw runtime and a real SovereignMind runtime (real HTTP, real registry ask path, real queue), plus the queue
 * on its own, the v1 behaviours that must not change, and the compatibility shim for an older shared runtime. No model is involved. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const claw = require('../agents/sovereignclaw');
const mind = require('../agents/sovereignmind');
const createRuntime = require('./mind-owner-support').wrapCreateRuntime(require('../agents/shared/runtime').createRuntime);
const { createOllamaProvider } = require('../agents/shared/ollama');
const { startFakeOllama } = require('../agents/shared/fake-ollama');
const { ApprovalQueue } = require('../agents/shared/approvals');
const { ensureNativeApprovalFields } = require('../agents/sovereignmind/approval-compat');
const { uid, now } = require('../agents/shared/util');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the shared queue exactly as it was before v2 (kept here as the v1 reference)
class QueueV1 {
  constructor(opts) { this.pending = new Map(); this.timeoutMs = (opts && opts.timeoutMs) || 120000; this.onChange = (opts && opts.onChange) || function () {}; }
  request(info) { const id = uid('apr'); return new Promise((resolve) => { const timer = setTimeout(() => this._settle(id, 'deny', 'timed out'), this.timeoutMs); this.pending.set(id, { id, createdAt: now(), info, resolve, timer }); this.onChange('requested', { id, info }); }); }
  _settle(id, decision, why) { const p = this.pending.get(id); if (!p) return false; clearTimeout(p.timer); this.pending.delete(id); p.resolve({ decision, reason: why || 'decided by the user' }); this.onChange('decided', { id, decision }); return true; }
  decide(id, decision) { return this._settle(id, decision === 'allow' ? 'allow' : 'deny'); }
  list() { return Array.from(this.pending.values()).map((p) => ({ id: p.id, createdAt: p.createdAt, info: p.info })); }
  denyAll(why) { for (const id of Array.from(this.pending.keys())) this._settle(id, 'deny', why || 'shutting down'); }
}

module.exports = async function (t) {
  const fake = await startFakeOllama({ model: 'fake:1b' });
  const cleanup = [];
  try {
    /* ---------- the queue on its own ---------- */
    {
      const q = new ApprovalQueue({ timeoutMs: 400 });
      const p = q.request({ tool: 'x', bind: 'h1' });
      const l = q.list();
      t.ok('queue v2: list() entries keep id, createdAt and info and add expiresAt (an ISO time after createdAt)', l.length === 1 && !!l[0].id && !!l[0].createdAt && !!l[0].info && Date.parse(l[0].expiresAt) > Date.parse(l[0].createdAt));
      const refused = q.decideDetailed(l[0].id, 'allow', 'other');
      t.ok('queue v2: an allow carrying a different operation hash is refused with a reason and the request stays pending', refused.decided === false && /hash does not match/.test(refused.reason) && q.list().length === 1);
      const ok = q.decide(l[0].id, 'allow', 'h1'); const r = await p;
      t.ok('queue v2: the answer carries decision, reason, the request id (approval reference), the operation hash and a timestamp', ok === true && r.decision === 'allow' && r.id === l[0].id && r.bind === 'h1' && /^\d{4}-/.test(r.decidedAt) && typeof r.reason === 'string');
      t.ok('queue v2: an approval works once (a second answer is false with a reason) and a deny needs no hash', q.decide(l[0].id, 'allow') === false && /already decided|no such/.test(q.decideDetailed(l[0].id, 'allow').reason));
      const p2 = q.request({ tool: 'y' }); const id2 = q.list()[0].id; const d2 = q.decide(id2, 'deny', 'anything');
      t.ok('queue v2: a request with no hash accepts any answer and returns bind undefined; a deny with a hash is accepted', d2 === true && (await p2).bind === undefined);
      const p3 = q.request({ tool: 'z' }); const r3 = await p3;
      t.ok('queue v2: a timeout answers deny with reason "timed out" and still carries the request id', r3.decision === 'deny' && r3.reason === 'timed out' && /^apr/.test(r3.id));
      const p4 = q.request({ tool: 'w', bind: 'h9' }); q.denyAll('shutting down'); const r4 = await p4;
      t.ok('queue v2: denyAll settles every pending request as deny with the given reason and ids', r4.decision === 'deny' && r4.reason === 'shutting down' && r4.id && q.list().length === 0);
    }
    {
      const q = new ApprovalQueue({ timeoutMs: 500 });
      const p = q.request({ tool: 'strict', bind: 'h7', requireBind: true }); const id = q.list()[0].id;
      const noHash = q.decideDetailed(id, 'allow'), wrong = q.decideDetailed(id, 'allow', 'h8'), denyOk = q.list().length === 1;
      const ok = q.decideDetailed(id, 'allow', 'h7'); const r = await p;
      const p2 = q.request({ tool: 'strict2', bind: 'h1', requireBind: true }); const d2 = q.decide(q.list()[0].id, 'deny'); await p2;
      t.ok('queue v2: a request created with requireBind accepts an allow only if the decider echoes the hash (none or another hash is refused and it stays pending); a deny never needs it', noHash.decided === false && /must echo/.test(noHash.reason) && wrong.decided === false && denyOk && ok.decided === true && r.decision === 'allow' && d2 === true);
    }
    /* ---------- v1 consumers ---------- */
    {
      const v1 = new QueueV1({ timeoutMs: 300 }), v2 = new ApprovalQueue({ timeoutMs: 300 });
      const seq = async (q) => { const out = []; const p = q.request({ tool: 'a' }); const id = q.list()[0].id; out.push(q.decide(id, 'allow')); out.push(q.decide(id, 'allow')); const r = await p; out.push(r.decision, r.reason); const p2 = q.request({ tool: 'b' }); out.push((await p2).reason); out.push(q.decide('apr-missing', 'allow')); return out; };
      t.ok('queue v2: the v1 behaviours are unchanged: the same call sequence gives the same decide() results, decisions and reasons as the v1 queue', JSON.stringify(await seq(v1)) === JSON.stringify(await seq(v2)));
      const r = await Promise.race([v2.request({ tool: 'c' }), sleep(1000).then(() => null)]);
      t.ok('queue v2: a consumer that reads only decision and reason (as the shared registry does) sees the same two fields it always did, plus extra fields it ignores', r && r.decision === 'deny' && r.reason === 'timed out' && Object.keys(r).filter((k) => ['decision', 'reason'].includes(k)).length === 2);
    }
    /* ---------- compatibility shim ---------- */
    {
      const old = new QueueV1({ timeoutMs: 400 }); const mode = ensureNativeApprovalFields(old);
      const info = { tool: 'x', bind: 'hh' }; const p = old.request(info); const id = old.list()[0].id; old.decide(id, 'allow'); const r = await p;
      const nat = new ApprovalQueue({ timeoutMs: 400 });
      t.ok('shim: an older queue is wrapped so its answers carry id and bind; the v2 queue is left alone (no wrapper)', mode === 'wrapped' && r.id === id && r.bind === 'hh' && ensureNativeApprovalFields(nat) === 'native' && !nat.__approvalCompat && ensureNativeApprovalFields(old) === 'wrapped');
    }
    /* ---------- both agents, real runtimes, real HTTP ---------- */
    for (const [label, spec] of [['sovereignclaw', claw], ['sovereignmind', mind]]) {
      const home = tmp('apr-' + label + '-'); cleanup.push(home);
      fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: { approval_probe: 'ask' }, readRoots: [], askTimeoutMs: 600 }));
      const provider = createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'native', retries: 0, idleMs: 3000, firstTokenMs: 3000, timeoutMs: 15000 });
      const extra = label === 'sovereignmind' ? { memory: { embedder: { type: 'hashing' } } } : {};
      const rt = await createRuntime(spec, { home, provider, config: Object.assign({ port: 0, numCtx: 8192, capabilities: false }, extra) });
      let ran = 0; rt.registry.define({ name: 'approval_probe', perm: 'own', description: 'test tool that needs approval', parameters: { type: 'object', properties: { n: { type: 'number' } } }, run() { ran++; return 'ran'; } });
      await rt.start();
      const url = 'http://127.0.0.1:' + rt.api.port, hdr = { authorization: 'Bearer ' + rt.ownerToken, 'content-type': 'application/json' }; // M3.14: approval routes need the owner credential
      const post = (id, body) => fetch(url + '/v1/approvals/' + id, { method: 'POST', headers: hdr, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
      const get = () => fetch(url + '/v1/approvals', { headers: hdr }).then((r) => r.json());
      const ctx = (sid) => ({ agent: label, sessionId: sid, runId: 'r-' + sid, permissions: rt.permissions, approvals: rt.approvals, audit: rt.audit, emit() {} });
      try {
        // the shared registry's own ask path (permission policy 'ask'), answered over HTTP
        const c1 = rt.registry.call('approval_probe', {}, ctx('s1')); await sleep(80);
        const pend = (await get()).pending;
        const a = await post(pend[0].id, { decision: 'allow' }); const res1 = await c1;
        t.ok(label + ': a tool the policy asks about waits for the HTTP answer, then runs; the listing shows the request with its expiry; the answer returns the id', pend.length === 1 && pend[0].info.tool === 'approval_probe' && !!pend[0].expiresAt && a.status === 200 && a.body.decided === true && a.body.id === pend[0].id && res1.ok === true && ran === 1);
        const c2 = rt.registry.call('approval_probe', {}, ctx('s2')); await sleep(80);
        const p2 = (await get()).pending[0]; const d = await post(p2.id, { decision: 'deny' }); const res2 = await c2;
        t.ok(label + ': a refusal over HTTP denies the call and the tool does not run', d.body.decided === true && res2.ok === false && res2.denied === true && ran === 1);
        const again = await post(p2.id, { decision: 'allow' });
        t.ok(label + ': a second answer to the same approval is refused with a reason (replay)', again.status === 200 && again.body.decided === false && /already decided|no such/.test(again.body.reason));
        const bad = await post('apr-whatever', { decision: 'maybe' });
        t.ok(label + ': an invalid decision is still a 400 error, exactly as before', bad.status === 400);
        // operation hash binding through the route
        const hp = rt.approvals.request({ tool: 'op', bind: 'hash-A' }); await sleep(30);
        const hid = (await get()).pending[0].id;
        const wrong = await post(hid, { decision: 'allow', bind: 'hash-B' }); const stillPending = (await get()).pending.length;
        const right = await post(hid, { decision: 'allow', bind: 'hash-A' }); const hr = await hp;
        t.ok(label + ': an allow with a different operation hash is refused and leaves the request pending; the right hash is accepted and the answer carries id and hash', wrong.body.decided === false && /hash does not match/.test(wrong.body.reason) && stillPending === 1 && right.body.decided === true && hr.decision === 'allow' && hr.bind === 'hash-A' && hr.id === hid);
        const nb = await post('x', { decision: 'allow', bind: 5 });
        t.ok(label + ': a non-string hash is a 400 error', nb.status === 400);
        // old-style answer (no bind) on a request that has a hash still works (v1 clients)
        const hp2 = rt.approvals.request({ tool: 'op2', bind: 'hash-C' }); await sleep(30);
        const legacy = await post((await get()).pending[0].id, { decision: 'allow' }); const lr = await hp2;
        t.ok(label + ': a v1 client that sends no hash can still answer (the server cannot require what old clients do not send)', legacy.body.decided === true && lr.decision === 'allow');
        // timeout and shutdown
        const t0 = Date.now(); const c3 = await rt.registry.call('approval_probe', {}, ctx('s3'));
        t.ok(label + ': an unanswered request expires (the policy\'s ask timeout) and the call is denied', c3.ok === false && c3.denied === true && Date.now() - t0 < 5000 && ran === 1);
        const hp3 = rt.approvals.request({ tool: 'shutdown' }); await sleep(30);
        await rt.stop(); const sr = await hp3;
        t.ok(label + ': stopping the agent settles pending requests as deny "shutting down" with their ids', sr.decision === 'deny' && sr.reason === 'shutting down' && /^apr/.test(sr.id));
      } finally { try { await rt.stop(); } catch (_) { /* */ } }
    }
    /* ---------- Mind with the native queue: no wrapper ---------- */
    {
      const home = tmp('apr-mind-fw-'), ws = tmp('apr-ws-'); cleanup.push(home, ws);
      fs.mkdirSync(path.join(ws, 'proj'));
      fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [], askTimeoutMs: 5000 }));
      const provider = createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'native', retries: 0, idleMs: 3000, firstTokenMs: 3000, timeoutMs: 15000 });
      const authz = { version: 1, user: 'owner', agents: ['sovereignmind'], sandbox: { effects: ['file'] }, workspace: { roots: [ws], hosts: [] }, grants: [{ id: 'w', tool: 'write_workspace_file', effect: 'file', resources: ['file:' + ws.replace(/\\/g, '/') + '/*'], approval: 'required' }] };
      const rt = await createRuntime(mind, { home, provider, config: { port: 0, numCtx: 8192, capabilities: false, authz, fileWrite: { enabled: true, developmentDirect: true, workspace: ws }, memory: { embedder: { type: 'hashing' } } } });
      await rt.start();
      try {
        rt.approvals.onChange = (k, d) => { if (k === 'requested') setImmediate(() => rt.approvals.decide(d.id, 'allow', d.info.bind)); };
        const r = await rt.registry.call('write_workspace_file', { path: 'proj/a.txt', content: 'native' }, { agent: 'sovereignmind', sessionId: 'sx', runId: 'rx', permissions: rt.permissions, approvals: rt.approvals, audit: rt.audit, emit() {} });
        const lt = fs.readFileSync(rt.extra.ledger.file, 'utf8');
        t.ok('sovereignmind: on the v2 queue the agent uses the native fields (no wrapper), an approval given with the operation hash the user was shown completes the write, and the receipt records the native approval reference', rt.extra.approvalFields === 'native' && !rt.approvals.__approvalCompat && r.ok === true && fs.readFileSync(path.join(ws, 'proj', 'a.txt'), 'utf8') === 'native' && /"approvalRef":"apr/.test(lt));
        rt.approvals.onChange = (k, d) => { if (k === 'requested') setImmediate(() => rt.approvals.decide(d.id, 'allow', 'not-the-hash')); };
        const ctl = new AbortController(); setTimeout(() => ctl.abort(), 1200);
        const r2 = await rt.registry.call('write_workspace_file', { path: 'proj/b.txt', content: 'x' }, { agent: 'sovereignmind', sessionId: 'sy', runId: 'ry', permissions: rt.permissions, approvals: rt.approvals, audit: rt.audit, emit() {}, signal: ctl.signal }).catch((e) => ({ ok: false, text: String(e.code || e.message) }));
        t.ok('sovereignmind: an approval answered with another operation hash is refused by the queue, so the request stays pending and nothing is written', !fs.existsSync(path.join(ws, 'proj', 'b.txt')) && r2.ok !== true);
      } finally { await rt.stop(); }
    }
  } finally {
    await (fake.close && fake.close());
    for (const d of cleanup) rm(d);
  }
};

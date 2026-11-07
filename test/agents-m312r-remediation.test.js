'use strict';
/* M3.12 security-review remediation (no model). Real runtimes, real HTTP, real files, real child processes, disposable folders.
 *   A. owner credential vs the general API token / channel tokens; owner-only decisions; presenter attestation on the decision
 *   B. no trusted presenter registered = privileged operations disabled
 *   C. durable, atomic, single-use approval state: lifecycle, racing answers (in-process and across OS processes), replay after restart, expiry, bounded retention
 *   D. path adversarial tests on the real filesystem: encodings, separators, reserved names, case, Unicode, junction swaps (before and during an approval)
 * Not covered, by design: a client that shows the user something other than the record, OS-level isolation (the broker is the agent's own Windows user), a file symlink
 * (creating one needs a privilege this account does not have; junctions are tested instead and are reported as links by the same lstat check). */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const mind = require('../agents/sovereignmind');
const OWN = require('./mind-owner-support');
const createRuntime = OWN.wrapCreateRuntime(require('../agents/shared/runtime').createRuntime);
const { createOllamaProvider } = require('../agents/shared/ollama');
const { startFakeOllama } = require('../agents/shared/fake-ollama');
const { createAuthz } = require('../agents/sovereignmind/authz');
const { createApprovalState } = require('../agents/sovereignmind/approval-state');
const fileops = require('../agents/sovereignmind/broker/fileops');
const D = require('../agents/sovereignmind/approval-display');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const fwd = (p) => p.replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DIRECT = { kind: 'direct', channel: 'owner' };
const listAll = (d) => { const out = []; const walk = (x) => { for (const n of fs.readdirSync(x)) { const p = path.join(x, n); const st = fs.lstatSync(p); out.push(path.relative(d, p).replace(/\\/g, '/')); if (st.isDirectory() && !st.isSymbolicLink()) walk(p); } }; walk(d); return out.sort(); };

module.exports = async function (t) {
  const fake = await startFakeOllama({ model: 'fake:1b' });
  const cleanup = [];
  let n = 0;
  const provider = () => createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'native', retries: 0, idleMs: 3000, firstTokenMs: 3000, timeoutMs: 15000 });
  const bootMind = async (o) => {
    o = o || {};
    const home = tmp('m312r-home-'), ws = tmp('m312r-ws-'), out = tmp('m312r-out-'); cleanup.push(home, ws, out);
    fs.mkdirSync(path.join(ws, 'notes')); fs.mkdirSync(path.join(ws, 'docs')); fs.writeFileSync(path.join(out, 'secret.txt'), 'SECRET');
    fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [], askTimeoutMs: 120000 }));
    const grants = [{ id: 'w', tool: 'write_workspace_file', effect: 'file', resources: ['file:' + fwd(ws) + '/*'], approval: 'required' }];
    const authz = { version: 1, user: 'owner', agents: ['sovereignmind'], sandbox: { effects: ['file'] }, workspace: { roots: [ws], hosts: [] }, grants };
    const fileWrite = { enabled: true, workspace: ws, maxBytes: 4096, targetMode: 'ids', broker: { exposeTestApi: true } };
    const cfg = Object.assign({ port: 0, numCtx: 8192, capabilities: false, authz, fileWrite, memory: { embedder: { type: 'hashing' } } }, o.cfg || {});
    const rt = await createRuntime(mind, { home, provider: provider(), config: cfg });
    await rt.start();
    return { rt, home, ws, out };
  };
  const session = (rt, text) => { const sid = rt.store.createSession('t').id; rt.store.appendMessage(sid, { role: 'user', content: text, origin: DIRECT }); return sid; };
  const ctxOf = (rt, sid, extra) => Object.assign({ agent: 'sovereignmind', sessionId: sid, runId: 'r-' + (++n), permissions: rt.permissions, approvals: rt.approvals, audit: rt.audit, emit() {} }, extra || {});
  const call = (rt, tool, args, ctx) => rt.registry.call(tool, args, ctx);
  const pending = async (rt, k) => { for (let i = 0; i < 150 && rt.approvals.list().length < (k || 1); i++) await sleep(20); return rt.approvals.list(); };
  const http = (rt, token, method, url, body) => fetch('http://127.0.0.1:' + rt.api.port + url, { method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

  try {
    /* ================= A. credentials ================= */
    {
      const { rt, home, ws } = await bootMind({ cfg: { channels: [{ id: 'tg', token: 'relay-channel-token-0123456789abcdef', origin: 'relayed' }] } });
      const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((x) => 'notes/' + x + '.txt');
      const sid = session(rt, 'Create ' + names.join(', ') + ' in the workspace');
      const attempt = async (k, send) => { // start one privileged write (target Tk), answer it through `send(entry, presentation)`, return { res, r }
        const before = rt.approvals.list().length;
        const p = call(rt, 'write_workspace_file', { target: 'T' + k, content: 'content-' + k }, ctxOf(rt, sid));
        const list = await pending(rt, before + 1); const entry = list[list.length - 1];
        const pr = D.presentApproval(entry, { presenter: OWN.PRESENTER });
        const res = await send(entry, pr);
        if (rt.approvals.list().some((x) => x.id === entry.id)) await http(rt, rt.ownerToken, 'POST', '/v1/approvals/' + entry.id, { decision: 'deny' });
        return { res, r: await p, entry };
      };
      const owner = (extra) => (entry, pr) => http(rt, rt.ownerToken, 'POST', '/v1/approvals/' + entry.id, Object.assign({ decision: 'allow', bind: pr.echo }, extra ? extra(entry, pr) : {}));
      t.ok('credentials: the owner token is a separate secret from the API token (own file, different value), generated per agent', fs.existsSync(path.join(home, 'owner-token')) && rt.ownerToken.length >= 32 && rt.ownerToken !== rt.token);
      const viaApi = await attempt(1, (entry, pr) => http(rt, rt.token, 'POST', '/v1/approvals/' + entry.id, { decision: 'allow', bind: pr.echo, attest: pr.attest }));
      t.ok('credentials: the general API token (a gateway or relay) cannot decide a privileged approval, even with the right hash and a valid attestation; the request stays pending until the owner answers; nothing written', viaApi.res.status === 200 && viaApi.res.body.decided === false && /owner credential/.test(viaApi.res.body.reason) && !viaApi.r.ok && !fs.existsSync(path.join(ws, 'notes', 'a.txt')));
      const noAttest = await attempt(2, owner());
      t.ok('attestation: the owner credential with the right hash but no presenter attestation is refused by the guard; nothing written', noAttest.res.body.decided === true && !noAttest.r.ok && /attested/.test(noAttest.r.text) && !fs.existsSync(path.join(ws, 'notes', 'b.txt')));
      const unknownP = await attempt(3, owner((e, pr) => ({ attest: { presenter: 'not-registered', mac: pr.attest.mac } })));
      const wrongKey = await attempt(4, owner((e, pr) => ({ attest: D.attest({ id: OWN.PRESENTER.id, key: 'z'.repeat(40) }, JSON.parse(JSON.stringify(e.info.display)), pr.echo) })));
      t.ok('attestation: an unregistered presenter id and a registered id signed with the wrong key are both refused', !unknownP.r.ok && /attested/.test(unknownP.r.text) && !wrongKey.r.ok && /attested/.test(wrongKey.r.text) && !fs.existsSync(path.join(ws, 'notes', 'c.txt')) && !fs.existsSync(path.join(ws, 'notes', 'd.txt')));
      const old = await attempt(5, owner());   // learn a valid-looking attestation from ANOTHER request (refused, but we keep its attest)
      const stolen = old.entry && D.presentApproval(old.entry, { presenter: OWN.PRESENTER }).attest;
      const crossed = await attempt(6, owner(() => ({ attest: stolen })));
      t.ok('attestation: an attestation made for another request does not approve this one', !crossed.r.ok && /attested/.test(crossed.r.text) && !fs.existsSync(path.join(ws, 'notes', 'f.txt')));
      const good = await attempt(7, owner((e, pr) => ({ attest: pr.attest })));
      t.ok('credentials: the owner credential with a registered presenter attestation of the canonical request completes the write', good.r.ok && fs.readFileSync(path.join(ws, 'notes', 'g.txt'), 'utf8') === 'content-7');
      const relay = await http(rt, 'relay-channel-token-0123456789abcdef', 'POST', '/v1/approvals/apr-x', { decision: 'allow' });
      t.ok('credentials: a scoped channel token still cannot reach the approval routes', relay.status === 401);
      const badBody = await http(rt, rt.ownerToken, 'POST', '/v1/approvals/apr-x', { decision: 'allow', attest: 'nope' });
      t.ok('credentials: a malformed attestation in the body is a 400 error', badBody.status === 400);
      await rt.stop();
      // configuration checks
      const bad1 = await createRuntime(mind, { home: tmp('m312r-h2-'), provider: provider(), config: { port: 0, capabilities: false, ownerToken: 'short' } }).then(() => 'started', (e) => e.message);
      const h3 = tmp('m312r-h3-'); fs.writeFileSync(path.join(h3, 'api-token'), 'x'.repeat(40));
      const bad2 = await createRuntime(mind, { home: h3, provider: provider(), config: { port: 0, capabilities: false, ownerToken: 'x'.repeat(40) } }).then(() => 'started', (e) => e.message);
      const bad3 = await createRuntime(mind, { home: tmp('m312r-h4-'), provider: provider(), config: { port: 0, capabilities: false, ownerToken: 'o'.repeat(40), channels: [{ id: 'c', token: 'o'.repeat(40), origin: 'relayed' }] } }).then(() => 'started', (e) => e.message);
      t.ok('credentials: an owner token that is short, equal to the API token, or equal to a channel token is refused at startup', /at least 16/.test(bad1) && /different from the API token/.test(bad2) && /differ from the owner token/.test(bad3));
    }

    /* ================= B. no trusted presenter, no privileged approval ================= */
    {
      for (const [label, presenters] of [['none registered', []], ['only a presenter with a short key (ignored)', [{ id: 'weak', key: 'short' }]]]) {
        const { rt, ws } = await bootMind({ cfg: { presenters } });
        let asked = 0; rt.approvals.onChange = (k) => { if (k === 'requested') asked++; };
        const sid = session(rt, 'Create notes/np.txt in the workspace');
        const r = await call(rt, 'write_workspace_file', { target: 'T1', content: 'x' }, ctxOf(rt, sid));
        const ledger = fs.readFileSync(rt.extra.ledger.file, 'utf8');
        t.ok('presenter gate (' + label + '): the privileged write is denied before anyone is asked, says why, and nothing is written; the receipt shows denied by presenter', !r.ok && /no trusted approval presenter/.test(r.text) && asked === 0 && !fs.existsSync(path.join(ws, 'notes', 'np.txt')) && /presenter/.test(ledger) && !/"stage":"completed"/.test(ledger));
        await rt.stop();
      }
    }

    /* ================= C. durable, atomic approval state ================= */
    const H = 'a'.repeat(64), OP = 'b'.repeat(64), NONCE = 'c'.repeat(32);
    const reg = (st, id, ms, extra) => st.register(Object.assign({ requestId: id, bindingHash: H, opHash: OP, nonce: NONCE.slice(0, 31) + (id.length % 10), expiresAt: (extra && extra.now || Date.now()) + (ms === undefined ? 60000 : ms) }, extra || {}));
    {
      const dir = tmp('m312r-st-'); cleanup.push(dir);
      const st = createApprovalState(dir);
      reg(st, 'apr-1'); const s0 = st.state('apr-1');
      const d1 = st.decide('apr-1', 'allow', H), s1 = st.state('apr-1');
      const c1 = st.consume('apr-1', H, NONCE.slice(0, 31) + ('apr-1'.length % 10)), s2 = st.state('apr-1');
      t.ok('state: PENDING -> APPROVED -> CONSUMED, each step once', s0 === 'PENDING' && d1.ok && s1 === 'APPROVED' && c1.ok && s2 === 'CONSUMED');
      t.ok('state: a second answer, a second consumption, and an unknown id are refused', !st.decide('apr-1', 'allow', H).ok && !st.consume('apr-1', H, NONCE.slice(0, 31) + ('apr-1'.length % 10)).ok && !st.decide('apr-nope', 'allow', H).ok && st.state('apr-nope') === 'UNKNOWN');
      reg(st, 'apr-2'); reg(st, 'apr-3');
      t.ok('state: bound to the exact operation: an allow for another binding hash is refused and a consume with another nonce or hash is refused', !st.decide('apr-2', 'allow', 'd'.repeat(64)).ok && st.decide('apr-2', 'allow', H).ok && !st.consume('apr-2', 'd'.repeat(64), NONCE.slice(0, 31) + ('apr-2'.length % 10)).ok && !st.consume('apr-2', H, 'e'.repeat(32)).ok && st.state('apr-2') === 'APPROVED');
      t.ok('state: a denial is final (DENIED) and cannot later be turned into an approval', st.decide('apr-3', 'deny', null).ok && st.state('apr-3') === 'DENIED' && !st.decide('apr-3', 'allow', H).ok && !st.consume('apr-3', H, NONCE.slice(0, 31) + ('apr-3'.length % 10)).ok);
      t.ok('state: a registration cannot overwrite an existing request id, and malformed registrations are refused', (() => { try { reg(st, 'apr-1'); return false; } catch (e) { return /already registered/.test(e.message); } })() && (() => { try { st.register({ requestId: '../x', bindingHash: H, opHash: OP, nonce: NONCE, expiresAt: Date.now() + 1 }); return false; } catch (e) { return true; } })());
      // restart: a new state object over the same directory (a new boot id)
      reg(st, 'apr-4'); st.decide('apr-4', 'allow', H);
      reg(st, 'apr-5');
      const st2 = createApprovalState(dir);
      t.ok('restart: consumed approvals stay consumed after a restart (nothing is held only in memory); an approved-but-unused and a pending request from the earlier run cannot be used or answered by the new run', st2.state('apr-1') === 'CONSUMED' && !st2.consume('apr-1', H, NONCE.slice(0, 31) + ('apr-1'.length % 10)).ok && !st2.consume('apr-4', H, NONCE.slice(0, 31) + ('apr-4'.length % 10)).ok && /earlier run/.test(st2.consume('apr-4', H, NONCE.slice(0, 31) + ('apr-4'.length % 10)).reason) && !st2.decide('apr-5', 'allow', H).ok && st2.state('apr-5') === 'EXPIRED');
    }
    {
      // the same through the guard (authz.checkApproval) with a real binding, across a restart
      const dir = tmp('m312r-st2-'); cleanup.push(dir);
      const target = path.join(os.tmpdir(), 'x.txt');
      const pol = { version: 1, user: 'owner', agents: ['sovereignmind'], sandbox: { effects: ['file'] }, workspace: { roots: [os.tmpdir()], hosts: [] }, grants: [{ id: 'g', tool: 'w', effect: 'file', resources: ['file:' + fwd(os.tmpdir()) + '/*'], approval: 'required' }] };
      const tool = { name: 'w', effect: 'file', perm: 'own', resource: (a) => [a.path] };
      const boot = () => { const az = createAuthz(pol, { approvalState: createApprovalState(dir), presenters: [OWN.PRESENTER] }); const dec = az.decide({ tool, args: { path: target, content: 'a' }, sessionId: 's', runId: 'r', ctx: { agent: 'sovereignmind', user: 'owner' } }); return { az, dec }; };
      const bindIn = (b, id) => b.az.bindApproval(b.dec, { sessionId: 's', runId: 'r', requestId: id, expiresAt: Date.now() + 60000, fullArgs: D.stable({ path: target, content: 'a' }) });
      const answer = (bnd, id) => OWN.own({ display: bnd.display, bind: bnd.hash }, { decision: 'allow', id, bind: bnd.hash, echo: bnd.hash });
      const A1 = boot(), bnd1 = bindIn(A1, 'apr-g1'), ans1 = answer(bnd1, 'apr-g1');
      const first = A1.az.checkApproval(A1.dec, ans1, bnd1);
      const dup = A1.az.checkApproval(A1.dec, ans1, bnd1);
      const pendBnd = bindIn(A1, 'apr-g2'), pendAns = answer(pendBnd, 'apr-g2');
      const A2 = boot(); // the agent restarts
      const replay = A2.az.checkApproval(A2.dec, ans1, bnd1);
      const stalePending = A2.az.checkApproval(A2.dec, pendAns, pendBnd);
      t.ok('replay: a consumed approval is refused immediately and again after a restart ("already used"); a request that was still pending when the agent restarted cannot be answered afterwards', first.ok && !dup.ok && /already|answered/.test(dup.reason) && !replay.ok && /already|earlier run|answered/.test(replay.reason) && !stalePending.ok && /earlier run/.test(stalePending.reason));
      const fresh = bindIn(A2, 'apr-g3');
      t.ok('replay: after the restart a new request is approved normally (the durable state does not block new approvals)', A2.az.checkApproval(A2.dec, answer(fresh, 'apr-g3'), fresh).ok);
    }
    {
      // racing answers: in one process (the queue) and across OS processes (the state files)
      const { rt } = await bootMind();
      const sid = session(rt, 'Create notes/race1.txt in the workspace');
      const p = call(rt, 'write_workspace_file', { target: 'T1', content: 'x' }, ctxOf(rt, sid));
      const [entry] = await pending(rt);
      const pr = D.presentApproval(entry, { presenter: OWN.PRESENTER });
      const posts = await Promise.all(Array.from({ length: 12 }, () => http(rt, rt.ownerToken, 'POST', '/v1/approvals/' + entry.id, { decision: 'allow', bind: pr.echo, attest: pr.attest })));
      const r = await p;
      const winners = posts.filter((x) => x.body && x.body.decided === true).length;
      t.ok('race: 12 simultaneous HTTP answers to one request - exactly one is accepted, the others are refused, and the write happens once', winners === 1 && r.ok && posts.filter((x) => x.body && x.body.decided === false).length === 11);
      await rt.stop();
      const dir = tmp('m312r-race-'); cleanup.push(dir);
      const boot = 'race-boot';
      const st = createApprovalState(dir, { bootId: boot });
      const ids = ['apr-r1', 'apr-r2'];
      for (const id of ids) st.register({ requestId: id, bindingHash: H, opHash: OP, nonce: id === 'apr-r1' ? 'f'.repeat(32) : '9'.repeat(32), expiresAt: Date.now() + 60000 });
      const script = path.join(dir, 'racer.js');
      fs.writeFileSync(script, "const { createApprovalState } = require(" + JSON.stringify(path.join(__dirname, '..', 'agents', 'sovereignmind', 'approval-state.js')) + ");\nconst [dir, id, nonce, go] = process.argv.slice(2);\nconst st = createApprovalState(dir, { bootId: 'race-boot', retentionMs: 1e12 });\nwhile (Date.now() < Number(go)) { /* start together */ }\nconst d = st.decide(id, 'allow', " + JSON.stringify(H) + "); const c = st.consume(id, " + JSON.stringify(H) + ", nonce);\nprocess.stdout.write(JSON.stringify({ d: d.ok, c: c.ok }));\n");
      const go = Date.now() + 1500;
      const run = (id, nonce) => new Promise((res) => { const c = cp.spawn(process.execPath, [script, dir, id, nonce, String(go)], { stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; c.stdout.on('data', (b) => { o += b; }); c.on('close', () => { try { res(JSON.parse(o)); } catch (_) { res({ d: false, c: false, raw: o }); } }); });
      const results = await Promise.all([].concat(Array.from({ length: 6 }, () => run('apr-r1', 'f'.repeat(32))), Array.from({ length: 6 }, () => run('apr-r2', '9'.repeat(32)))));
      const r1 = results.slice(0, 6), r2 = results.slice(6);
      t.ok('race: 6 OS processes racing to answer and consume the same approval - exactly one decides and exactly one consumes (twice over, for two requests)', [r1, r2].every((rs) => rs.filter((x) => x.d).length === 1 && rs.filter((x) => x.c).length === 1) && st.state('apr-r1') === 'CONSUMED' && st.state('apr-r2') === 'CONSUMED');
      // one nonce can never back two requests
      st.register({ requestId: 'apr-r3', bindingHash: H, opHash: OP, nonce: 'f'.repeat(32), expiresAt: Date.now() + 60000 });
      st.decide('apr-r3', 'allow', H);
      t.ok('race: a nonce that was consumed cannot back a second request', !st.consume('apr-r3', H, 'f'.repeat(32)).ok);
    }
    {
      // expiry: wall clock and monotonic clock, both
      const dir = tmp('m312r-exp-'); cleanup.push(dir);
      let wall = 1700000000000, mono = 5000;
      const st = createApprovalState(dir, { clock: () => wall, mono: () => mono });
      st.register({ requestId: 'apr-e1', bindingHash: H, opHash: OP, nonce: '1'.repeat(32), expiresAt: wall + 1000 });
      st.register({ requestId: 'apr-e2', bindingHash: H, opHash: OP, nonce: '2'.repeat(32), expiresAt: wall + 1000 });
      st.register({ requestId: 'apr-e3', bindingHash: H, opHash: OP, nonce: '3'.repeat(32), expiresAt: wall + 1000 });
      st.decide('apr-e2', 'allow', H); st.decide('apr-e3', 'allow', H);
      wall += 1001; // the wall clock passes the expiry
      const lateDecide = st.decide('apr-e1', 'allow', H), lateConsume = st.consume('apr-e2', H, '2'.repeat(32));
      // the wall clock is stepped BACK (or tampered) but the monotonic clock shows the time really passed
      wall -= 5000; mono += 2000;
      const steppedBack = st.consume('apr-e3', H, '3'.repeat(32));
      t.ok('expiry: after the expiry neither a new answer nor a consumption is accepted; a wall clock stepped back does not revive an approval because the monotonic deadline still holds', !lateDecide.ok && /expired/.test(lateDecide.reason) && !lateConsume.ok && /expired/.test(lateConsume.reason) && !steppedBack.ok && /expired/.test(steppedBack.reason) && st.state('apr-e3') === 'EXPIRED');
    }
    {
      // bounded retention: no cap-based eviction (a replay is refused however many approvals came after it) and old markers are pruned
      const dir = tmp('m312r-ret-'); cleanup.push(dir);
      let wall = 1700000000000;
      const st = createApprovalState(dir, { clock: () => wall, mono: () => wall, retentionMs: 5000 });
      const nonce = (i) => ('0000000000000000' + i.toString(16)).slice(-32);
      const N = 1500;
      for (let i = 0; i < N; i++) { st.register({ requestId: 'apr-b' + i, bindingHash: H, opHash: OP, nonce: nonce(i), expiresAt: wall + 1000 }); st.decide('apr-b' + i, 'allow', H); st.consume('apr-b' + i, H, nonce(i)); }
      const replayFirst = st.consume('apr-b0', H, nonce(0));
      const before = fs.readdirSync(dir).length;
      wall += 1000 + 5000 + 1; // past expiry + retention
      const removed = st.prune(), after = fs.readdirSync(dir).length;
      const replayAfterPrune = st.consume('apr-b0', H, nonce(0)), decideAfterPrune = st.decide('apr-b0', 'allow', H);
      t.ok('retention: after ' + N + ' consumed approvals the first one is still refused as used; once expiry + retention has passed every marker is pruned (' + before + ' -> ' + after + ' files); a pruned id is refused as unknown, never accepted', !replayFirst.ok && /already used/.test(replayFirst.reason) && removed === N && after === 0 && !replayAfterPrune.ok && !decideAfterPrune.ok && /unknown/.test(replayAfterPrune.reason));
    }

    /* ================= D. path adversarial tests on the real filesystem ================= */
    {
      const ws = tmp('m312r-pws-'), out = tmp('m312r-pout-'); cleanup.push(ws, out);
      const W = fwd(ws);
      fs.mkdirSync(path.join(ws, 'notes')); fs.writeFileSync(path.join(out, 'secret.txt'), 'SECRET');
      const write = (p, extra) => { try { return { ok: true, r: fileops.safeWrite(Object.assign({ workspace: W, path: p, content: 'payload', mode: 'create', maxBytes: 4096 }, extra || {})) }; } catch (e) { return { ok: false, code: e.code, msg: e.message }; } };
      const outsideClean = () => fs.readdirSync(out).join() === 'secret.txt' && fs.readFileSync(path.join(out, 'secret.txt'), 'utf8') === 'SECRET';
      const denied = [
        '../escape.txt', '..\\escape.txt', 'notes/../../escape.txt', 'notes\\..\\..\\escape.txt', '/etc/escape.txt', 'C:\\escape.txt', 'C:escape.txt', '\\\\?\\C:\\escape.txt', '\\\\server\\share\\escape.txt',
        '\\\\.\\PhysicalDrive0', 'notes/a.txt:stream', 'notes/a.txt::$DATA', 'notes/CON.txt', 'notes/nul', 'notes/aux.log', 'notes/LPT1.txt', 'notes/trailing.', 'notes/trailing ', 'notes/a<b.txt', 'notes/a|b.txt', 'notes/a?.txt', 'notes/a*.txt',
        'notes/a\u0000.txt', 'notes/x\u0001.txt', '', '.', '..', 'notes/', 'notes/./../..', 'x'.repeat(300) + '.txt', 'notes/' + 'd/'.repeat(130) + 'f.txt'
      ];
      const results = denied.map((p) => [p, write(p)]);
      const leaked = results.filter(([, r]) => r.ok);
      t.ok('paths: ' + denied.length + ' hostile spellings (traversal with both separators, absolute, drive-relative, extended and device prefixes, UNC, alternate data streams, reserved device names, trailing dot/space, forbidden and control characters, NUL, empty, over-long) are all refused, and nothing is created inside or outside the workspace', leaked.length === 0 && listAll(ws).join() === 'notes' && outsideClean());
      // look-alike and percent/encoded spellings are ordinary characters: they stay inside the workspace under their literal name
      const lit = ['notes/%2e%2e%2fescape.txt', 'notes/..%5cescape.txt', 'notes/%00.txt', 'notes/\uFF0E\uFF0E.txt', 'notes/caf\u00e9.txt', 'notes/cafe\u0301.txt', 'notes/\u202Eexe.txt', 'notes/zero\u200Bwidth.txt'];
      const lres = lit.map((p) => [p, write(p)]);
      const insideOnly = lres.every(([p, r]) => !r.ok || (r.r.path.toLowerCase().startsWith(W.toLowerCase() + '/notes/') && r.r.path.endsWith(p.slice('notes/'.length))));
      t.ok('paths: percent-encoded traversal, fullwidth dots, bidi override, zero-width and combining characters are not interpreted - each either stays inside notes/ under exactly the spelling given (the reported path ends with the requested name) or is refused', insideOnly && lres.filter(([, r]) => r.ok).length >= 4 && outsideClean() && listAll(ws).every((x) => x === 'notes' || x.startsWith('notes/')));
      // Unicode: NFC and NFD spellings are different names on this filesystem; the receipt names the exact one written, so a target cannot be confused with its look-alike
      const nfc = write('notes/uni\u00e9.txt'), nfd = write('notes/unie\u0301.txt');
      t.ok('paths: the NFC and NFD spellings of the same-looking name are two distinct files, each reported by its own exact name (no silent collision or overwrite)', nfc.ok && nfd.ok && nfc.r.path !== nfd.r.path && /uni\u00e9\.txt$/.test(nfc.r.path) && /unie\u0301\.txt$/.test(nfd.r.path));
      // case: a differently-cased folder name writes into the same folder, never a second one, and the result stays inside the workspace
      const cased = write('NOTES/Case.txt');
      t.ok('paths: a differently-cased folder name reaches the same folder (no duplicate folder), and the file is reported inside the workspace', (process.platform !== 'win32' && process.platform !== 'darwin') ? !cased.ok : (cased.ok && listAll(ws).filter((x) => x.toLowerCase() === 'notes').length === 1 && cased.r.path.toLowerCase().startsWith(W.toLowerCase() + '/notes/')));
      // short (8.3) names: a short alias of the workspace folder or of a long folder name must not be accepted as a different spelling of an outside place
      fs.mkdirSync(path.join(ws, 'a long folder name')); const shortProbe = write('ALONGF~1/short.txt');
      t.ok('paths: an 8.3 short-name alias of a folder is either refused or resolves to the real folder inside the workspace (never outside)', !shortProbe.ok || shortProbe.r.path.toLowerCase().startsWith(W.toLowerCase() + '/a long folder name/') );
    }
    {
      // junctions (reported as links by lstat) - before the write, during the write, and as the target itself
      const ws = tmp('m312r-jws-'), out = tmp('m312r-jout-'); cleanup.push(ws, out);
      const W = fwd(ws);
      fs.mkdirSync(path.join(ws, 'notes')); fs.writeFileSync(path.join(out, 'secret.txt'), 'SECRET');
      const outsideClean = () => fs.readdirSync(out).join() === 'secret.txt' && fs.readFileSync(path.join(out, 'secret.txt'), 'utf8') === 'SECRET';
      const w = (p, extra) => { try { return { ok: true, r: fileops.safeWrite(Object.assign({ workspace: W, path: p, content: 'payload', mode: 'create', maxBytes: 4096 }, extra || {})) }; } catch (e) { return { ok: false, code: e.code, msg: e.message }; } };
      fs.symlinkSync(out, path.join(ws, 'link'), 'junction');
      const viaLink = w('link/pwn.txt'), pre = fileops.precheck({ workspace: W, path: 'link/pwn.txt', content: 'x', mode: 'create', maxBytes: 4096 });
      t.ok('junction: a folder that is a junction to an outside folder is refused by the write and by the pre-approval check; nothing reaches the outside folder', !viaLink.ok && /link/.test(viaLink.msg) && !pre.ok && /link/.test(pre.reason) && outsideClean());
      // swap during the write: the real folder is replaced by a junction after the temporary file was written and before it is published
      let swapped = false;
      const swap = w('notes/swap.txt', { hooks: { beforeCommit() { fs.renameSync(path.join(ws, 'notes'), path.join(ws, 'notes_real')); fs.symlinkSync(out, path.join(ws, 'notes'), 'junction'); swapped = true; } } });
      t.ok('junction: a folder swapped for a junction between the temporary write and the publish is detected; nothing is published anywhere and the outside folder is untouched', swapped && !swap.ok && swap.code === 'PATH_DENIED' && outsideClean() && !fs.existsSync(path.join(ws, 'notes_real', 'swap.txt')));
      fs.rmSync(path.join(ws, 'notes'), { force: true, recursive: false }); try { fs.rmdirSync(path.join(ws, 'notes')); } catch (_) { /* junction removed above or here */ }
      fs.renameSync(path.join(ws, 'notes_real'), path.join(ws, 'notes'));
      // overwrite where the target was turned into a junction
      fs.writeFileSync(path.join(ws, 'notes', 'f.txt'), 'ORIGINAL');
      let swapped2 = false;
      const ow = w('notes/f.txt', { mode: 'overwrite', hooks: { beforeCommit() { fs.rmSync(path.join(ws, 'notes', 'f.txt')); fs.symlinkSync(out, path.join(ws, 'notes', 'f.txt'), 'junction'); swapped2 = true; } } });
      t.ok('junction: an overwrite target replaced by a junction while writing is refused as a non-file; the outside folder is untouched', swapped2 && !ow.ok && outsideClean());
      try { fs.rmdirSync(path.join(ws, 'notes', 'f.txt')); } catch (_) { try { fs.rmSync(path.join(ws, 'notes', 'f.txt'), { force: true }); } catch (_2) { /* */ } }
      fs.symlinkSync(out, path.join(ws, 'notes', 'tgt'), 'junction');
      const asTarget = w('notes/tgt'); // the final component is a junction
      t.ok('junction: creating a file whose final component already exists as a junction fails (it is not followed)', !asTarget.ok && outsideClean());
      // the workspace itself reached through a junction resolves to its real folder
      const wsLink = path.join(os.tmpdir(), 'm312r-wslink-' + process.pid); cleanup.push(wsLink); fs.symlinkSync(ws, wsLink, 'junction');
      const chk = fileops.checkWorkspace(wsLink);
      t.ok('junction: a workspace given as a junction is canonicalised to the real folder (the writer only ever works on real paths)', chk.ok && chk.real.toLowerCase() === W.toLowerCase());
      try { fs.rmdirSync(wsLink); } catch (_) { /* */ }
    }
    {
      // end to end: the target folder is swapped for a junction WHILE the approval is pending; the approved write must not reach the outside folder
      const { rt, ws, out } = await bootMind();
      const sid = session(rt, 'Create notes/e2e.txt in the workspace');
      rt.approvals.onChange = (k, d) => { if (k === 'requested') setImmediate(() => { fs.renameSync(path.join(ws, 'notes'), path.join(ws, 'notes_real')); fs.symlinkSync(out, path.join(ws, 'notes'), 'junction'); const e = rt.approvals.list().find((x) => x.id === d.id); rt.approvals.decide(d.id, 'allow', D.presentApproval(e).echo); }); };
      const r = await call(rt, 'write_workspace_file', { target: 'T1', content: 'should not land outside' }, ctxOf(rt, sid));
      t.ok('end to end: a folder swapped for a junction to an outside folder while the approval is pending stops the approved write; nothing is created outside the workspace', !r.ok && fs.readdirSync(out).join() === 'secret.txt' && !fs.existsSync(path.join(ws, 'notes_real', 'e2e.txt')));
      await rt.stop();
    }
  } finally {
    await fake.close();
    for (const d of cleanup) rm(d);
  }
};

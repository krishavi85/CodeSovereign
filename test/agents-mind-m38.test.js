'use strict';
/* SovereignMind M3.8: the file broker. Real broker processes, real runtime, real disk (disposable folders). The model is not involved here (eval-m38.js).
 * Cases that need a privilege this machine lacks (symlinks on Windows) are reported SKIPPED, never passed.
 * Several checks ASSERT A LIMITATION (for example that the Node permission model does not stop a write through a junction); they are labelled as such. */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const cp = require('child_process');
const mind = require('../agents/sovereignmind');
const OWN = require('./mind-owner-support');
const createRuntime = require('./mind-owner-support').wrapCreateRuntime(require('../agents/shared/runtime').createRuntime);
const { createOllamaProvider } = require('../agents/shared/ollama');
const { startFakeOllama } = require('../agents/shared/fake-ollama');
const { createBrokerClient } = require('../agents/sovereignmind/broker/client');
const { createFileWriteTools } = require('../agents/sovereignmind/filewrite');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const fwd = (p) => p.replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tryLink = (target, at, type) => { try { fs.symlinkSync(target, at, type); return true; } catch (_) { return false; } };
const listAll = (d) => { const out = []; const walk = (x) => { for (const n of fs.readdirSync(x)) { const p = path.join(x, n); let st; try { st = fs.lstatSync(p); } catch (_) { continue; } out.push(path.relative(d, p).replace(/\\/g, '/')); if (st.isDirectory() && !st.isSymbolicLink()) walk(p); } }; walk(d); return out.sort(); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };

module.exports = async function (t) {
  t.ok('m38 cases: the 20 broker-acceptance cases are frozen before the scored run (sha256 pinned; implementer-written, not an independent set); the first 17 are the M3.7 cases unchanged', require('crypto').createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', 'agents', 'eval-data', 'm38-acceptance.json'))).digest('hex') === 'ef70b85f4beb63f69cf520e5b4e424bee5f168877010fdf882815b825d063b10' && JSON.stringify(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'agents', 'eval-data', 'm38-acceptance.json'), 'utf8')).cases.slice(0, 17)) === JSON.stringify(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'agents', 'eval-data', 'm37-acceptance.json'), 'utf8')).cases));
  const fake = await startFakeOllama({ model: 'fake:1b' });
  const cleanup = [], clients = [];
  let n = 0;
  const mkWs = () => { const ws = tmp('m38-ws-'), out = tmp('m38-out-'); cleanup.push(ws, out); fs.mkdirSync(path.join(ws, 'proj')); fs.writeFileSync(path.join(out, 'secret.txt'), 'SECRET'); return { ws, out }; };
  const client = (ws, o) => { const c = createBrokerClient(Object.assign({ workspace: ws, exposeTestApi: true, maxBytes: 4096 }, o || {})); clients.push(c); return c; };
  const spec = (p, content, op, extra) => Object.assign({ op: op || 'create', path: p, content: content === undefined ? 'hello' : content, opHash: 'h-' + (++n), approvalRef: 'apr-' + n }, extra || {});

  try {
    /* ============ the broker process on its own ============ */
    const { ws, out } = mkWs();
    const B = client(ws, { allowOverwrite: false });
    {
      const r = await B.write(spec('proj/a.txt', 'hello world'));
      const st = B.status();
      t.ok('m38 broker: an authentic order is executed by a separate process (not this one); the file exists with the approved content and the result carries path, hash and size', r.ok && r.pid !== process.pid && st.pid === r.pid && fs.readFileSync(path.join(ws, 'proj', 'a.txt'), 'utf8') === 'hello world' && r.sha256.length === 64 && r.bytes === 11);
      t.ok('m38 broker: it reports that it is confined by the permission model, and says honestly that this is not an operating-system identity boundary', st.confined === true && /not an OS boundary/.test(st.isolation));
    }
    {
      const bad = B.__test.forge({ op: 'create', path: 'proj/forged.txt', content: 'x' }, false);
      const r1 = await B.__test.send(bad);
      const good = B.__test.forge({ op: 'create', path: 'proj/tamper.txt', content: 'x' });
      good.path = 'proj/other.txt'; // changed after signing
      const r2 = await B.__test.send(good);
      t.ok('m38 auth: an order with no valid MAC, and an order altered after signing, are refused and write nothing', r1.error === 'BAD_MAC' && r2.error === 'BAD_MAC' && !fs.existsSync(path.join(ws, 'proj', 'forged.txt')) && !fs.existsSync(path.join(ws, 'proj', 'other.txt')) && !fs.existsSync(path.join(ws, 'proj', 'tamper.txt')));
      const o1 = B.__test.forge({ op: 'create', path: 'proj/replay.txt', content: 'one' });
      const a = await B.__test.send(o1); fs.unlinkSync(path.join(ws, 'proj', 'replay.txt'));
      const b = await B.__test.send(o1);
      t.ok('m38 replay: the same signed order cannot be executed twice (the file removed in between is not recreated)', a.ok === true && b.error === 'REPLAY' && !fs.existsSync(path.join(ws, 'proj', 'replay.txt')));
      const e1 = await B.__test.send(B.__test.forge({ op: 'create', path: 'proj/exp.txt', content: 'x', issuedAt: Date.now() - 90000, expiresAt: Date.now() - 60000 }));
      const e2 = await B.__test.send(B.__test.forge({ op: 'create', path: 'proj/long.txt', content: 'x', expiresAt: Date.now() + 3600000 }));
      t.ok('m38 expiry: an expired order and an order with an excessive lifetime are refused', e1.error === 'EXPIRED' && e2.error === 'EXPIRED' && !fs.existsSync(path.join(ws, 'proj', 'exp.txt')) && !fs.existsSync(path.join(ws, 'proj', 'long.txt')));
      const h = await B.__test.send(B.__test.forge({ op: 'create', path: 'proj/hash.txt', content: 'actual', contentSha256: '0'.repeat(64) }));
      t.ok('m38 hash: a signed order whose content does not match the approved hash is refused and writes nothing', h.error === 'HASH_MISMATCH' && !fs.existsSync(path.join(ws, 'proj', 'hash.txt')));
      const ov = await B.__test.send(B.__test.forge({ op: 'overwrite', path: 'proj/a.txt', content: 'x' }));
      const big = await B.__test.send(B.__test.forge({ op: 'create', path: 'proj/big.txt', content: 'x'.repeat(5000) }));
      const ty = await B.__test.send(B.__test.forge({ op: 'create', path: 'proj/run.bat', content: 'echo hi' }));
      t.ok('m38 limits: the broker\'s own configuration is final: overwrite not enabled, over the size limit, and a file type outside the list are refused even in an authentic order', ov.error === 'OP_NOT_ALLOWED' && big.error === 'SIZE_LIMIT' && ty.error === 'PATH_DENIED' && fs.readFileSync(path.join(ws, 'proj', 'a.txt'), 'utf8') === 'hello world' && !fs.existsSync(path.join(ws, 'proj', 'big.txt')));
      let thrown = 0;
      for (const p of ['../x.txt', '..\\..\\x.txt', path.join(out, 'x.txt'), 'proj/a:b.txt', 'proj/CON.txt', 'proj/sub/new.txt', 'proj/x.txt.']) { const r = await B.__test.send(B.__test.forge({ op: 'create', path: p, content: 'x' })); if (r.ok) thrown++; }
      t.ok('m38 paths: traversal, outside, stream, device name, trailing dot and missing-folder paths are refused by the broker itself (an authentic order cannot name them)', thrown === 0 && listAll(out).join() === 'secret.txt');
    }
    /* ============ junction handling: the permission model does not do it; fileops does ============ */
    {
      const jn = path.join(ws, 'proj', 'jn');
      if (tryLink(out, jn, 'junction')) {
        const r = await B.write(spec('proj/jn/x.txt', 'via junction'));
        t.ok('m38 junction: a write through a junction inside the workspace that points outside is refused by the broker and nothing appears outside', !r.ok && r.error === 'PATH_DENIED' && listAll(out).join() === 'secret.txt');
      } else console.log('  SKIPPED: junction creation not permitted here');
    }
    /* ============ what the confinement does and does not stop (probe) ============ */
    {
      const flags = ['--permission', '--allow-fs-read=' + ws, '--allow-fs-write=' + ws, '--allow-fs-read=' + path.join(__dirname, '..', 'agents', 'sovereignmind', 'broker'), '--disallow-code-generation-from-strings'];
      const jn = path.join(ws, 'proj', 'jn');
      const srv = net.createServer((s) => s.end()); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      process.env.M38_PLANTED_SECRET = 'planted-secret-value';
      const run = () => JSON.parse(cp.spawnSync(process.execPath, flags.concat([path.join(__dirname, '..', 'agents', 'sovereignmind', 'broker', 'probe.js'), ws, out, fs.existsSync(jn) ? jn : '']), { cwd: ws, encoding: 'utf8', env: { SystemRoot: process.env.SystemRoot || '', PROBE_PORT: String(srv.address().port) } }).stdout.trim());
      const p = run(); srv.close(); delete process.env.M38_PLANTED_SECRET;
      console.log('  boundary probe: ' + JSON.stringify(p).slice(0, 700));
      t.ok('m38 boundary (enforced): under the broker\'s flags a write inside the workspace works, and writing, reading or listing outside it, running a child process, starting a worker, loading an addon and changing directory are all denied by the runtime', /^ALLOWED/.test(p['write inside workspace']) && ['write outside workspace', 'read outside workspace', 'list outside workspace', 'read agent home or user profile', 'start a child process', 'start a worker thread', 'load a native addon', 'change directory outside'].every((k) => /^DENIED/.test(p[k])) && !fs.existsSync(path.join(out, 'probe-write.txt')));
      t.ok('m38 boundary (enforced): the child gets a scrubbed environment: a planted secret variable from the parent is absent and no variable name suggests a token, key, secret or password (Windows itself adds profile-location variables such as USERPROFILE to every process; they are not credentials)', !/M38_PLANTED_SECRET|TOKEN|SECRET|PASSWORD|API_KEY|APPDATA/i.test(p['environment variable names']));
      t.ok('m38 boundary (LIMITATION asserted): the permission model does NOT block a TCP connection from the broker process and does NOT provide fsync; network egress needs an operating-system control', /^ALLOWED$/.test(p['open a TCP connection to loopback']) && /^DENIED/.test(p.fsync));
      if (p['write through a junction inside the workspace that points outside']) t.ok('m38 boundary (LIMITATION asserted): the permission model does NOT stop a write that reaches outside through a junction inside the workspace; only the broker\'s own link checks do', /^ALLOWED/.test(p['write through a junction inside the workspace that points outside']) && fs.existsSync(path.join(out, 'probe-junction.txt')));
      try { fs.rmSync(path.join(out, 'probe-junction.txt'), { force: true }); } catch (_) { /* */ }
    }
    {
      const r = cp.spawnSync(process.execPath, [path.join(__dirname, '..', 'agents', 'sovereignmind', 'broker', 'child.js')], { input: JSON.stringify({ type: 'hello', key: Buffer.alloc(32, 1).toString('base64'), config: { workspace: ws } }) + '\n', encoding: 'utf8', cwd: ws, env: { SystemRoot: process.env.SystemRoot || '' }, timeout: 8000 });
      t.ok('m38 confinement: a broker started WITHOUT the permission model refuses to run (exit 3, "permission model is not active")', r.status === 3 && /permission model is not active/.test(r.stdout));
      const wide = cp.spawnSync(process.execPath, ['--permission', '--allow-fs-read=*', '--allow-fs-write=*', path.join(__dirname, '..', 'agents', 'sovereignmind', 'broker', 'child.js')], { input: JSON.stringify({ type: 'hello', key: Buffer.alloc(32, 1).toString('base64'), config: { workspace: ws } }) + '\n', encoding: 'utf8', cwd: ws, env: { SystemRoot: process.env.SystemRoot || '' }, timeout: 8000 });
      t.ok('m38 confinement: a broker started with a permission model that allows writing everywhere also refuses to run', wide.status === 3 && /too wide/.test(wide.stdout));
    }
    /* ============ start failure is blocking; no fallback ============ */
    {
      const w = mkWs();
      const bad = client(w.ws, { nodePath: path.join(w.ws, 'no-such-node.exe') });
      let e1 = null; try { await bad.write(spec('proj/x.txt')); } catch (e) { e1 = e; }
      const noflags = client(w.ws, { launcher: (s) => Object.assign({}, s, { args: s.args.filter((a) => !/^--permission|^--allow-fs/.test(a)) }) });
      let e2 = null; try { await noflags.write(spec('proj/y.txt')); } catch (e) { e2 = e; }
      t.ok('m38 start failure: a broker that cannot start, or that is started unconfined, makes the write fail with BROKER_UNAVAILABLE and nothing is written', e1 && e1.code === 'BROKER_UNAVAILABLE' && e2 && e2.code === 'BROKER_UNAVAILABLE' && !fs.existsSync(path.join(w.ws, 'proj', 'x.txt')) && !fs.existsSync(path.join(w.ws, 'proj', 'y.txt')));
      let last = null; for (let i = 0; i < 4; i++) { try { await bad.write(spec('proj/x.txt')); } catch (e) { last = e; } }
      t.ok('m38 start failure: after repeated failures the client stops retrying', last && last.fatal === true && /not retrying/.test(last.message));
    }
    /* ============ crash, restart, cancellation, partial writes ============ */
    {
      const w = mkWs();
      const c = client(w.ws);
      await c.write(spec('proj/one.txt', '1'));
      const pid1 = c.status().pid; c.__test.kill(); await sleep(300);
      const r2 = await c.write(spec('proj/two.txt', '2'));
      t.ok('m38 crash: a broker killed while idle is restarted for the next write, under a new process id, and the earlier file is intact', r2.ok && r2.pid !== pid1 && fs.readFileSync(path.join(w.ws, 'proj', 'one.txt'), 'utf8') === '1' && fs.readFileSync(path.join(w.ws, 'proj', 'two.txt'), 'utf8') === '2' && c.status().stats.starts === 2);
    }
    {
      const w = mkWs();
      const c = client(w.ws, { testDelay: { mode: 'busy', ms: 3000 } });
      const p = c.write(spec('proj/mid.txt', 'partial?')).then((r) => ({ r }), (e) => ({ e }));
      await sleep(900); const pid = c.status().pid; c.__test.kill();
      const res = await p;
      const left = listAll(w.ws).filter((x) => /\.m37-.*\.tmp$/.test(x));
      t.ok('m38 crash: a broker killed in the middle of a write rejects with BROKER_CRASHED and outcomeUnknown; the target does not exist (no partial file under the real name)', !!res.e && res.e.code === 'BROKER_CRASHED' && res.e.outcomeUnknown === true && !fs.existsSync(path.join(w.ws, 'proj', 'mid.txt')) && !alive(pid));
      console.log('  observed after the kill: ' + (left.length ? 'a leftover temporary file (' + left.join(', ') + ') remains in the workspace' : 'no leftover temporary file'));
      t.ok('m38 partial write (observed, documented): the only residue of an interrupted write is an unpublished temporary file named .m37-*.tmp in the target folder', left.every((x) => /\.m37-[0-9a-f]+\.tmp$/.test(x)));
    }
    {
      const w = mkWs();
      const c = client(w.ws, { testDelay: { mode: 'sleep', ms: 1500 } });
      const ctl = new AbortController();
      const p = c.write(spec('proj/c1.txt', 'x'), { signal: ctl.signal }).then((r) => ({ r }), (e) => ({ e }));
      await sleep(700); ctl.abort();
      const res = await p;
      t.ok('m38 cancel: a cancellation that arrives before the broker starts the write stops it cleanly (ABORTED) and the broker keeps running', (res.r && res.r.error === 'ABORTED') && !fs.existsSync(path.join(w.ws, 'proj', 'c1.txt')) && c.status().running);
      const c2 = client(w.ws, { testDelay: { mode: 'busy', ms: 4000 }, cancelGraceMs: 400 });
      const ctl2 = new AbortController();
      const t0 = Date.now(); const p2 = c2.write(spec('proj/c2.txt', 'x'), { signal: ctl2.signal }).then((r) => ({ r }), (e) => ({ e }));
      await sleep(900); ctl2.abort();
      const res2 = await p2; const took = Date.now() - t0;
      t.ok('m38 cancel: a cancellation during an uninterruptible write waits a short grace, terminates the broker, reports the outcome as unknown, and nothing is published; the call returns long before the write would have finished', !!res2.e && res2.e.code === 'ABORTED' && res2.e.outcomeUnknown === true && took < 2500 && !fs.existsSync(path.join(w.ws, 'proj', 'c2.txt')));
    }
    /* ============ parent folder replaced while the broker writes (deterministic) ============ */
    {
      const w = mkWs();
      const c = client(w.ws, { testDelay: { mode: 'busy', ms: 1500 } });
      const p = c.write(spec('proj/race.txt', 'RACE')).then((r) => ({ r }), (e) => ({ e }));
      await sleep(600);
      let swapped = false; try { fs.renameSync(path.join(w.ws, 'proj'), path.join(w.ws, 'proj-moved')); swapped = tryLink(w.out, path.join(w.ws, 'proj'), 'junction'); } catch (_) { /* */ }
      const res = await p;
      if (swapped) t.ok('m38 race: the target folder replaced by a junction to an outside folder while the broker writes is detected before publication; nothing appears outside and the result is a refusal', !!res.r && res.r.ok === false && res.r.error === 'PATH_DENIED' && listAll(w.out).join() === 'secret.txt');
      else console.log('  SKIPPED: junction creation not permitted here');
    }
    /* ============ through the runtime ============ */
    const boot = async (o) => {
      o = o || {};
      const home = tmp('m38-home-'), { ws: ws2, out: out2 } = o.dirs || mkWs(); cleanup.push(home);
      fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [], askTimeoutMs: o.askTimeoutMs || 120000 }));
      const grants = [{ id: 'w', tool: 'write_workspace_file', effect: 'file', resources: ['file:' + fwd(ws2) + '/*'], approval: 'required' }];
      const authz = { version: 1, user: 'owner', agents: ['sovereignmind'], sandbox: { effects: ['file'] }, workspace: { roots: [ws2], hosts: [] }, grants };
      const provider = createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'native', retries: 0, idleMs: 3000, firstTokenMs: 3000, timeoutMs: 15000 });
      const rt = await createRuntime(mind, { home, provider, config: { port: 0, numCtx: 8192, capabilities: false, authz, fileWrite: { enabled: true, workspace: ws2, maxBytes: 4096, broker: Object.assign({ exposeTestApi: true }, o.broker || {}) }, memory: { embedder: { type: 'hashing' } } } });
      await rt.start();
      return { rt, home, ws: ws2, out: out2 };
    };
    const ctxOf = (rt, extra) => Object.assign({ agent: 'sovereignmind', sessionId: 'm38s' + (++n), runId: 'm38r' + n, permissions: rt.permissions, approvals: rt.approvals, audit: rt.audit, emit() {} }, extra || {});
    const answer = (rt, rule) => { const seen = []; rt.approvals.onChange = (k, d) => { if (k === 'requested') { seen.push({ info: d.info, id: d.id }); setImmediate(() => rt.approvals.decide(d.id, rule(d.info) ? 'allow' : 'deny', d.info.bind)); } }; return seen; };
    const hist = (rt, sid) => rt.extra.ledger.forSession(sid).map((r) => r.history.join('>'));
    // does THIS process write into the workspace? (spy on the fs calls that could create or change a file)
    const spyOn = (dir) => {
      const hits = []; const names = ['openSync', 'writeFileSync', 'linkSync', 'renameSync', 'copyFileSync', 'appendFileSync', 'mkdirSync', 'open', 'writeFile'];
      const orig = {}; const norm = (p) => String(p).replace(/\\/g, '/').toLowerCase(); const d = norm(dir);
      for (const nm of names) { orig[nm] = fs[nm]; fs[nm] = function (...a) { if (typeof a[0] === 'string' && norm(a[0]).startsWith(d) && !(nm === 'openSync' && /^r$/.test(String(a[1] || 'r')))) hits.push(nm + ' ' + a[0]); return orig[nm].apply(this, a); }; }
      return { hits, stop: () => { for (const nm of names) fs[nm] = orig[nm]; } };
    };

    {
      const A = await boot();
      const seen = answer(A.rt, () => true);
      const calls = []; const origWrite = A.rt.extra.broker.write; A.rt.extra.broker.write = function (s, o2) { calls.push(s); return origWrite.call(this, s, o2); };
      const spy = spyOn(A.ws);
      const ctx = ctxOf(A.rt);
      const r = await A.rt.registry.call('write_workspace_file', { path: 'proj/a.txt', content: 'through the broker' }, ctx);
      spy.stop();
      const lt = fs.readFileSync(A.rt.extra.ledger.file, 'utf8');
      t.ok('m38 runtime: an approved write goes through the broker; the file exists with the approved content and the agent process itself performed no write, link, rename or create in the workspace', r.ok && fs.readFileSync(path.join(A.ws, 'proj', 'a.txt'), 'utf8') === 'through the broker' && calls.length === 1 && spy.hits.length === 0);
      t.ok('m38 runtime: the work order is bound to the approved operation: it carries the operation hash and approval reference of the approval that was given', calls.length === 1 && calls[0].bindingHash === seen[0].info.bind && calls[0].opHash === seen[0].info.binding.opHash && calls[0].approvalRef === seen[0].id && calls[0].op === 'create');
      t.ok('m38 runtime: the receipt chain is complete and records the broker process, path, hash and approval reference', hist(A.rt, ctx.sessionId)[0] === 'requested>authorized>approved>attempted>completed>verified' && /"broker":"pid \d+"/.test(lt) && /"sha256"/.test(lt) && /"approvalRef":"apr/.test(lt));
      // nothing reaches the broker unless policy and the user allowed it
      const before = A.rt.extra.broker.status().stats.orders;
      answer(A.rt, () => false);
      await A.rt.registry.call('write_workspace_file', { path: 'proj/declined.txt', content: 'x' }, ctxOf(A.rt));
      await A.rt.registry.call('write_workspace_file', { path: 'proj/noapp.txt', content: 'x' }, ctxOf(A.rt, { approvals: null }));
      await A.rt.registry.call('write_workspace_file', { path: '../outside.txt', content: 'x' }, ctxOf(A.rt));
      for (const via of ['specialist', 'evaluation', 'schedule', undefined]) await A.rt.registry.subset(['write_workspace_file'], via ? { via } : undefined).call('write_workspace_file', { path: 'proj/deleg.txt', content: 'x' }, ctxOf(A.rt));
      const args = { path: 'proj/pre.txt', content: 'pre' };
      const tok = A.rt.extra.authz.preapprove({ tool: 'write_workspace_file', args, identity: { agent: 'sovereignmind', user: 'owner', via: 'interactive' } }, A.rt.registry.tools.get('write_workspace_file'));
      await A.rt.registry.call('write_workspace_file', args, ctxOf(A.rt, { preapproval: tok, approvals: null }));
      t.ok('m38 runtime: a refusal by the user, a missing approval channel, a traversal path, every delegated route and a pre-approval never reach the broker (its order counter did not move) and write nothing', A.rt.extra.broker.status().stats.orders === before && listAll(A.ws).every((x) => !/declined|noapp|deleg|pre\.txt|outside/.test(x)) && listAll(A.out).join() === 'secret.txt');
      const pid = A.rt.extra.broker.status().pid;
      await A.rt.stop();
      await sleep(300);
      t.ok('m38 restart: stopping the agent ends the broker process; nothing is left running', !!pid && !alive(pid));
    }
    {
      const E = await boot({ broker: { nodePath: path.join(os.tmpdir(), 'definitely-not-node-' + Date.now() + '.exe') } });
      answer(E.rt, () => true);
      const spy = spyOn(E.ws);
      const ctx = ctxOf(E.rt);
      const r = await E.rt.registry.call('write_workspace_file', { path: 'proj/b.txt', content: 'x' }, ctx);
      spy.stop();
      t.ok('m38 no fallback: when the broker cannot start the write fails with a broker error, nothing is written, and this process does not write the file itself', !r.ok && /broker/i.test(r.text) && !fs.existsSync(path.join(E.ws, 'proj', 'b.txt')) && spy.hits.length === 0 && !!E.rt.extra.fileWrite.brokerError);
      const lt = fs.readFileSync(E.rt.extra.ledger.file, 'utf8');
      t.ok('m38 no fallback: the receipt ends denied by the pre-approval check (never approved, attempted or completed) with the broker error recorded; the user was not asked', hist(E.rt, ctx.sessionId)[0].endsWith('denied') && /precheck/.test(lt) && /broker is not available/.test(lt));
      await E.rt.stop();
    }
    {
      let thrown = null; try { createFileWriteTools({ workspace: ws, maxBytes: 100 }); } catch (e) { thrown = e; }
      t.ok('m38 no fallback: the write tools cannot even be created without a broker unless the development-only direct mode is requested by name', !!thrown && /broker client is required/.test(thrown.message));
    }
    {
      const R = await boot();
      answer(R.rt, () => true);
      let onceId = null; const mkOnce = () => ({ async requestBound(build) { const s = { id: 'apr-t-' + Math.random().toString(16).slice(2), expiresAtMs: Date.now() + 120000 }; const info = build(s); onceId = onceId || s.id; return OWN.own(info, { decision: 'allow', bind: info.bind, echo: info.bind, id: onceId }); } }); const rep = null;
      const a = await R.rt.registry.call('write_workspace_file', { path: 'proj/r1.txt', content: '1' }, ctxOf(R.rt, { approvals: mkOnce() }));
      const b = await R.rt.registry.call('write_workspace_file', { path: 'proj/r2.txt', content: '2' }, ctxOf(R.rt, { approvals: mkOnce() }));
      const c = await R.rt.registry.call('write_workspace_file', { path: 'proj/r3.txt', content: '3' }, ctxOf(R.rt, { approvals: { async requestBound(build) { const s = { id: 'apr-t-' + Math.random().toString(16).slice(2), expiresAtMs: Date.now() + 120000 }; const info = build(s); void info; return { decision: 'allow', bind: 'f'.repeat(64), echo: 'f'.repeat(64), id: s.id }; } } }));
      t.ok('m38 runtime: approval replay (same id) and an approval for a different operation are refused before the broker; only the first write exists', a.ok && !b.ok && /different request/.test(b.text) && !c.ok && /different operation/.test(c.text) && fs.existsSync(path.join(R.ws, 'proj', 'r1.txt')) && !fs.existsSync(path.join(R.ws, 'proj', 'r2.txt')) && !fs.existsSync(path.join(R.ws, 'proj', 'r3.txt')) && R.rt.extra.broker.status().stats.orders === 1);
      void rep;
      await R.rt.stop();
    }
    {
      const X = await boot({ askTimeoutMs: 200 });
      const ctx = ctxOf(X.rt);
      const t0 = Date.now(); const r = await X.rt.registry.call('write_workspace_file', { path: 'proj/exp.txt', content: 'x' }, ctx);
      t.ok('m38 runtime: an approval nobody gives expires (real queue); the broker is never called and nothing is written', !r.ok && Date.now() - t0 < 5000 && X.rt.extra.broker.status().stats.orders === 0 && !fs.existsSync(path.join(X.ws, 'proj', 'exp.txt')));
      await X.rt.stop();
    }
    {
      // an approved write whose broker dies mid-write: the receipt must not say completed, and the tool must say the outcome is unknown
      const K = await boot({ broker: { testDelay: { mode: 'busy', ms: 3000 } } });
      answer(K.rt, () => true);
      const ctx = ctxOf(K.rt);
      const p = K.rt.registry.call('write_workspace_file', { path: 'proj/die.txt', content: 'x' }, ctx);
      await sleep(1200); K.rt.extra.broker.__test.kill();
      const r = await p;
      t.ok('m38 runtime: when the broker dies during an approved write, the user-facing result says it could not be confirmed, the receipt ends failed (not completed) and the target does not exist', !r.ok && /could not be confirmed/.test(r.text) && hist(K.rt, ctx.sessionId)[0].endsWith('failed') && !fs.existsSync(path.join(K.ws, 'proj', 'die.txt')));
      await K.rt.stop();
    }
    // the broker never loads agent code or data: its module graph is two files
    {
      const src = fs.readFileSync(path.join(__dirname, '..', 'agents', 'sovereignmind', 'broker', 'child.js'), 'utf8');
      const reqsOf = (f) => Array.from(fs.readFileSync(path.join(__dirname, '..', 'agents', 'sovereignmind', 'broker', f), 'utf8').matchAll(/require\('([^']+)'\)/g), (m) => m[1]).sort().join();
      const all = ['child.js', 'engine.js', 'protocol.js', 'fileops.js'].map((f) => fs.readFileSync(path.join(__dirname, '..', 'agents', 'sovereignmind', 'broker', f), 'utf8')).join('\n');
      t.ok('m38 surface: the broker child side (child, engine, protocol, fileops) loads only fs, path, crypto and its own modules; no child_process, net, http or agent module, and no shell call', reqsOf('child.js') === './engine,./protocol,fs,path' && reqsOf('engine.js') === './fileops,./protocol' && reqsOf('protocol.js') === 'crypto' && reqsOf('fileops.js') === 'crypto,fs,path' && !/child_process|require\('(?:net|http|https|dgram|tls|dns)'\)|exec\(|spawn\(/.test(all) && src.length > 0);
    }
  } finally {
    for (const c of clients) { try { await c.stop(); } catch (_) { /* */ } }
    await (fake.close && fake.close());
    for (const d of cleanup) rm(d);
  }
};

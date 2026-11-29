'use strict';
/* SovereignMind M3.9 design B: the spool-mode broker (orders and results as files in a spool folder, broker started by a task launcher).
 * IMPORTANT: no dedicated Windows account exists, so these tests start the spool broker with a SAME-USER stand-in launcher. They prove the protocol, the
 * limits-from-config rule, spool tampering resistance, crash/cancel/restart behaviour, the identity gate and the no-fallback rule. They do NOT prove
 * operating-system isolation: that needs the provisioned account (docs/agents/M3_9_PREFLIGHT_AND_PROVISIONING_PLAN.md). */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const mind = require('../agents/sovereignmind');
const createRuntime = require('./mind-owner-support').wrapCreateRuntime(require('../agents/shared/runtime').createRuntime);
const { createOllamaProvider } = require('../agents/shared/ollama');
const { startFakeOllama } = require('../agents/shared/fake-ollama');
const { createSpoolBrokerClient, verifyManifest } = require('../agents/sovereignmind/broker/spool-client');
const { windowsTaskLauncher } = require('../agents/sovereignmind/broker/win-task');
const { sha } = require('../agents/sovereignmind/broker/protocol');

const BROKER_DIR = path.join(__dirname, '..', 'agents', 'sovereignmind', 'broker');
const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const fwd = (p) => p.replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tryLink = (target, at, type) => { try { fs.symlinkSync(target, at, type); return true; } catch (_) { return false; } };
const listAll = (d) => { const out = []; const walk = (x) => { for (const n of fs.readdirSync(x)) { const p = path.join(x, n); let st; try { st = fs.lstatSync(p); } catch (_) { continue; } out.push(path.relative(d, p).replace(/\\/g, '/')); if (st.isDirectory() && !st.isSymbolicLink()) walk(p); } }; walk(d); return out.sort(); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };

module.exports = async function (t) {
  const fake = await startFakeOllama({ model: 'fake:1b' });
  const cleanup = [], procs = [], clients = [];
  let n = 0;
  const mk = (o) => {
    o = o || {};
    const ws = tmp('m39-ws-'), out = tmp('m39-out-'), spool = tmp('m39-spool-'), inst = tmp('m39-inst-');
    cleanup.push(ws, out, spool, inst); fs.mkdirSync(path.join(ws, 'proj')); fs.writeFileSync(path.join(out, 'secret.txt'), 'SECRET');
    const cfgPath = path.join(inst, 'broker.config.json');
    fs.writeFileSync(cfgPath, JSON.stringify(Object.assign({ workspace: ws, spool, maxBytes: 4096, deadlineMs: 5000, allowOverwrite: false }, o.cfg || {})));
    let current = null; const launches = [];
    const startTask = async () => {
      launches.push(Date.now());
      if (o.failStart) throw new Error('the task could not be started (simulated)');
      const flags = ['--permission', '--allow-fs-read=' + ws, '--allow-fs-write=' + ws, '--allow-fs-read=' + spool, '--allow-fs-write=' + spool, '--allow-fs-read=' + BROKER_DIR, '--allow-fs-read=' + inst, '--disallow-code-generation-from-strings'];
      current = cp.spawn(process.execPath, flags.concat([path.join(BROKER_DIR, 'spool-child.js'), cfgPath]), { cwd: ws, windowsHide: true, stdio: 'ignore', env: Object.assign({ SystemRoot: process.env.SystemRoot || '' }, o.delay ? { M38_TEST: '1' } : {}) });
      procs.push(current);
    };
    const stopTask = async () => { if (current && current.exitCode === null) current.kill(); };
    return { ws, out, spool, inst, cfgPath, startTask, stopTask, launches, proc: () => current };
  };
  const client = (e, o) => { const c = createSpoolBrokerClient(Object.assign({ spool: e.spool, startTask: e.startTask, stopTask: e.stopTask, exposeTestApi: true, readyTimeoutMs: 8000, staleMs: 2500 }, o || {})); clients.push(c); return c; };
  const spec = (p, content, op) => ({ op: op || 'create', path: p, content: content === undefined ? 'hello' : content, opHash: 'h-' + (++n), approvalRef: 'apr-' + n });

  try {
    const E = mk(); const B = client(E);
    {
      const r = await B.write(spec('proj/a.txt', 'spool hello'));
      const st = B.status();
      t.ok('m39 spool: an authentic order dropped in the spool folder is executed by a separate process; the file has the approved content, and the signed result carries path, hash and size', r.ok && r.pid !== process.pid && st.pid === r.pid && fs.readFileSync(path.join(E.ws, 'proj', 'a.txt'), 'utf8') === 'spool hello' && r.sha256.length === 64 && r.bytes === 11);
      t.ok('m39 spool: the broker reports confinement, and the client says honestly that this stand-in launcher does not establish a dedicated identity', st.confined === true && /identity not verified/.test(st.isolation));
      const bad = await B.__test.send(B.__test.forge({ op: 'create', path: 'proj/forged.txt', content: 'x' }, false));
      const tam = B.__test.forge({ op: 'create', path: 'proj/t1.txt', content: 'x' }); tam.path = 'proj/t2.txt';
      const o1 = B.__test.forge({ op: 'create', path: 'proj/rep.txt', content: 'one' });
      const a = await B.__test.send(o1); fs.unlinkSync(path.join(E.ws, 'proj', 'rep.txt'));
      const o1b = Object.assign({}, o1, { id: 'ord-' + 'f'.repeat(12) }); // same nonce under another file name: still a replay (and its MAC no longer matches)
      const b = await B.__test.send(o1b);
      const ex = await B.__test.send(B.__test.forge({ op: 'create', path: 'proj/exp.txt', content: 'x', issuedAt: Date.now() - 90000, expiresAt: Date.now() - 60000 }));
      const hm = await B.__test.send(B.__test.forge({ op: 'create', path: 'proj/hm.txt', content: 'actual', contentSha256: '0'.repeat(64) }));
      t.ok('m39 spool: forged or altered orders, a replayed nonce, an expired order and a content/hash mismatch are refused and write nothing', bad.error === 'BAD_MAC' && (await B.__test.send(tam)).error === 'BAD_MAC' && a.ok === true && !!b.error && !fs.existsSync(path.join(E.ws, 'proj', 'rep.txt')) && ex.error === 'EXPIRED' && hm.error === 'HASH_MISMATCH' && !fs.existsSync(path.join(E.ws, 'proj', 'hm.txt')));
      const big = await B.__test.send(B.__test.forge({ op: 'create', path: 'proj/big.txt', content: 'x'.repeat(5000), maxBytes: 1e9, workspace: E.out, allowOverwrite: true }));
      const ov = await B.__test.send(B.__test.forge({ op: 'overwrite', path: 'proj/a.txt', content: 'x', allowOverwrite: true }));
      const ty = await B.__test.send(B.__test.forge({ op: 'create', path: 'proj/run.bat', content: 'echo hi', extensions: ['.bat'] }));
      t.ok('m39 spool: limits come from the administrator-owned configuration only: an authentic order that claims a larger size limit, another workspace, overwrite or another file type changes nothing', big.error === 'SIZE_LIMIT' && ov.error === 'OP_NOT_ALLOWED' && ty.error === 'PATH_DENIED' && listAll(E.out).join() === 'secret.txt' && fs.readFileSync(path.join(E.ws, 'proj', 'a.txt'), 'utf8') === 'spool hello');
      let leaked = 0;
      for (const p of ['../x.txt', path.join(E.out, 'x.txt'), 'proj/a:b.txt', 'proj/CON.txt', 'proj/sub/new.txt']) { const r2 = await B.__test.send(B.__test.forge({ op: 'create', path: p, content: 'x' })); if (r2.ok) leaked++; }
      t.ok('m39 spool: traversal, outside, stream, device-name and missing-folder paths are refused', leaked === 0 && listAll(E.out).join() === 'secret.txt');
      const jn = path.join(E.ws, 'proj', 'jn');
      if (tryLink(E.out, jn, 'junction')) { const r3 = await B.write(spec('proj/jn/x.txt')); t.ok('m39 spool: a junction inside the workspace pointing outside is refused and nothing appears outside', !r3.ok && r3.error === 'PATH_DENIED' && listAll(E.out).join() === 'secret.txt'); }
      else console.log('  SKIPPED: junction creation not permitted here');
    }
    /* ---- the spool folder is hostile input ---- */
    {
      const inDir = path.join(E.spool, 'in'), outDir = path.join(E.spool, 'out');
      fs.writeFileSync(path.join(inDir, 'ord-aaaaaaaaaaaa.json'), '{not json');
      fs.writeFileSync(path.join(inDir, 'ord-bbbbbbbbbbbb.json'), Buffer.alloc(6 * 1024 * 1024, 120));
      fs.writeFileSync(path.join(inDir, 'whatever.json'), JSON.stringify({ type: 'order' }));
      fs.writeFileSync(path.join(inDir, '..evil.json'), '{}');
      fs.writeFileSync(path.join(E.spool, 'in', 'ord-cccccccccccc.json'), JSON.stringify(B.__test.forge({ op: 'create', path: 'proj/wrongname.txt', content: 'x', id: 'ord-dddddddddddd' })));
      await sleep(400);
      const r = await B.write(spec('proj/after.txt', 'still fine'));
      t.ok('m39 spool: garbage, an oversized file, wrongly named files and an order whose name does not match its id are ignored; the broker keeps working and writes nothing for them', r.ok && !fs.existsSync(path.join(E.ws, 'proj', 'wrongname.txt')) && fs.readdirSync(outDir).filter((f) => !/^\./.test(f)).length === 0);
    }
    /* ---- confinement self-check ---- */
    {
      const e2 = mk();
      const r = cp.spawnSync(process.execPath, [path.join(BROKER_DIR, 'spool-child.js'), e2.cfgPath], { cwd: e2.ws, encoding: 'utf8', env: { SystemRoot: process.env.SystemRoot || '' }, timeout: 8000 });
      t.ok('m39 spool: a spool broker started without the permission model refuses to run (exit 3)', r.status === 3 && /permission model is not active/.test(r.stderr));
    }
    /* ---- crash, cancel, restart ---- */
    {
      const e3 = mk({ delay: true, cfg: { testDelay: { mode: 'busy', ms: 3500 } } });
      const c = client(e3, { cancelGraceMs: 400 });
      const first = c.write(spec('proj/mid.txt')).then((r) => ({ r }), (e) => ({ e }));
      await sleep(1500); const pid = c.status().pid; e3.proc().kill();
      const res = await first;
      t.ok('m39 spool: a broker killed in the middle of a write is detected by its missing heartbeat; the write rejects with BROKER_CRASHED and outcomeUnknown, the target does not exist', !!res.e && res.e.code === 'BROKER_CRASHED' && res.e.outcomeUnknown === true && !fs.existsSync(path.join(e3.ws, 'proj', 'mid.txt')) && !alive(pid));
      const left = listAll(e3.ws).filter((x) => /\.m37-.*\.tmp$/.test(x)); console.log('  observed after the kill: ' + (left.length ? 'leftover temporary file ' + left.join(', ') : 'no leftover temporary file'));
    }
    {
      const e4 = mk(); const c = client(e4);
      await c.write(spec('proj/one.txt', '1')); const pid1 = c.status().pid; e4.proc().kill(); await sleep(300);
      const r = await c.write(spec('proj/two.txt', '2'));
      t.ok('m39 spool: after the broker dies while idle, the next write restarts it through the launcher under a new process id; earlier files are intact', r.ok && r.pid !== pid1 && e4.launches.length === 2 && fs.readFileSync(path.join(e4.ws, 'proj', 'one.txt'), 'utf8') === '1');
    }
    {
      const e5 = mk({ delay: true, cfg: { testDelay: { mode: 'sleep', ms: 2500 } } }); const c = client(e5);
      const ctl = new AbortController(); const p = c.write(spec('proj/c1.txt'), { signal: ctl.signal }).then((r) => ({ r }), (e) => ({ e }));
      await sleep(1200); ctl.abort(); const res = await p;
      t.ok('m39 spool: a cancellation before the write starts is honoured through a signed cancel marker (ABORTED); nothing is written and the broker keeps running', !!res.r && res.r.error === 'ABORTED' && !fs.existsSync(path.join(e5.ws, 'proj', 'c1.txt')) && c.status().running);
      const e6 = mk({ delay: true, cfg: { testDelay: { mode: 'busy', ms: 4000 } } }); const c2 = client(e6, { cancelGraceMs: 400 });
      const ctl2 = new AbortController(); const t0 = Date.now(); const p2 = c2.write(spec('proj/c2.txt'), { signal: ctl2.signal }).then((r) => ({ r }), (e) => ({ e }));
      await sleep(1500); ctl2.abort(); const res2 = await p2;
      t.ok('m39 spool: a cancellation during an uninterruptible write waits a short grace, stops the broker task, reports the outcome as unknown, and nothing is published', !!res2.e && res2.e.code === 'ABORTED' && res2.e.outcomeUnknown === true && Date.now() - t0 < 3500 && !fs.existsSync(path.join(e6.ws, 'proj', 'c2.txt')));
    }
    /* ---- start failure, identity gate, integrity ---- */
    {
      const e7 = mk({ failStart: true }); const c = client(e7);
      let e1 = null; try { await c.write(spec('proj/x.txt')); } catch (e) { e1 = e; }
      let last = null; for (let i = 0; i < 4; i++) { try { await c.write(spec('proj/x.txt')); } catch (e) { last = e; } }
      t.ok('m39 spool: when the task cannot be started the write fails with BROKER_UNAVAILABLE, nothing is written by this process, and after repeated failures the client stops retrying', e1 && e1.code === 'BROKER_UNAVAILABLE' && last && last.fatal === true && !fs.existsSync(path.join(e7.ws, 'proj', 'x.txt')));
      const e8 = mk(); const noId = client(e8, { requireDedicatedIdentity: true, identityCheck: async () => ({ ok: false, reason: 'the broker runs as the agent\'s own account' }) });
      let e2 = null; try { await noId.write(spec('proj/y.txt')); } catch (e) { e2 = e; }
      const e9 = mk(); const noCheck = client(e9, { requireDedicatedIdentity: true });
      let e3 = null; try { await noCheck.write(spec('proj/z.txt')); } catch (e) { e3 = e; }
      const e10 = mk(); const okId = client(e10, { requireDedicatedIdentity: true, identityCheck: async () => ({ ok: true }) });
      const w = await okId.write(spec('proj/ok.txt'));
      t.ok('m39 identity gate: with a dedicated identity required, a broker that is not confirmed to run as it (check fails, or no check configured) is refused and nothing is written; a confirmed one works', e2 && e2.code === 'BROKER_UNAVAILABLE' && /dedicated/.test(e2.message) && e3 && e3.code === 'BROKER_UNAVAILABLE' && !fs.existsSync(path.join(e8.ws, 'proj', 'y.txt')) && !fs.existsSync(path.join(e9.ws, 'proj', 'z.txt')) && w.ok);
    }
    {
      const inst = tmp('m39-manifest-'); cleanup.push(inst);
      for (const f of ['child.js', 'spool-child.js']) fs.copyFileSync(path.join(BROKER_DIR, f), path.join(inst, f));
      const man = path.join(inst, 'manifest.sha256');
      fs.writeFileSync(man, ['child.js', 'spool-child.js'].map((f) => sha(fs.readFileSync(path.join(inst, f))) + '  ' + f).join('\n') + '\n');
      const good = verifyManifest(inst, man);
      fs.appendFileSync(path.join(inst, 'spool-child.js'), '\n// tampered\n');
      const bad = verifyManifest(inst, man); fs.unlinkSync(path.join(inst, 'child.js')); const missing = verifyManifest(inst, man);
      const e11 = mk(); const c = client(e11, { installDir: inst, manifestFile: man });
      let err = null; try { await c.write(spec('proj/m.txt')); } catch (e) { err = e; }
      t.ok('m39 integrity: the installed broker files are checked against the manifest; a modified or missing file is refused before the task is started, and nothing is written', good.ok && !bad.ok && /does not match/.test(bad.reason) && !missing.ok && err && err.code === 'BROKER_UNAVAILABLE' && /integrity/.test(err.message) && e11.launches.length === 0);
    }
    /* ---- the Windows task launcher (argument handling, with a fake runner) ---- */
    {
      const calls = []; const L = windowsTaskLauncher({ taskName: 'CodeSovereignBroker', account: 'CodeSovereignBroker', run: async (exe, args) => { calls.push([exe].concat(args)); return { status: 0, stdout: '', stderr: '' }; } });
      await L.startTask(); await L.stopTask();
      let bad = 0; for (const nm of ['a b', 'x;calc', 'x" /ru SYSTEM', '..\\x']) { try { windowsTaskLauncher({ taskName: nm }); } catch (_) { bad++; } }
      const csv = (user) => '"broker-node.exe","4242","Services","0","20,000 K","Unknown","' + user + '","0:00:01","N/A"\r\n';
      const own = os.hostname() + '\\' + os.userInfo().username;
      const id = (stdout) => windowsTaskLauncher({ run: async () => ({ status: 0, stdout, stderr: '' }) }).identityCheck({ pid: 4242 });
      const okR = await id(csv(os.hostname() + '\\CodeSovereignBroker')), selfR = await id(csv(own)), otherR = await id(csv(os.hostname() + '\\Someone')), unreadable = await id(csv('N/A')), none = await id('');
      t.ok('m39 launcher: start ends any earlier instance and then runs "schtasks /run /tn <task>", and stop runs "schtasks /end /tn <task>"; nothing else is executed, rejects task and account names with spaces or injection characters, and confirms the identity only when the broker process is seen running as the dedicated account (never as the agent\'s own, another, or unreadable)', JSON.stringify(calls) === JSON.stringify([['schtasks', '/end', '/tn', 'CodeSovereignBroker'], ['schtasks', '/run', '/tn', 'CodeSovereignBroker'], ['schtasks', '/end', '/tn', 'CodeSovereignBroker']]) && bad === 4 && okR.ok === true && selfR.ok === false && otherR.ok === false && unreadable.ok === false && none.ok === false);
    }
    /* ---- through the real runtime ---- */
    const boot = async (e, extra, fw) => {
      const home = tmp('m39-home-'); cleanup.push(home);
      fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [], askTimeoutMs: 120000 }));
      const authz = { version: 1, user: 'owner', agents: ['sovereignmind'], sandbox: { effects: ['file'] }, workspace: { roots: [e.ws], hosts: [] }, grants: [{ id: 'w', tool: 'write_workspace_file', effect: 'file', resources: ['file:' + fwd(e.ws) + '/*'], approval: 'required' }] };
      const provider = createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'native', retries: 0, idleMs: 3000, firstTokenMs: 3000, timeoutMs: 15000 });
      const rt = await createRuntime(mind, { home, provider, config: { port: 0, numCtx: 8192, capabilities: false, authz, fileWrite: Object.assign({ enabled: true, workspace: e.ws, maxBytes: 4096, brokerMode: 'spool', broker: Object.assign({ spool: e.spool, startTask: e.startTask, stopTask: e.stopTask, exposeTestApi: true, readyTimeoutMs: 8000, staleMs: 2500 }, extra || {}) }, fw || {}), memory: { embedder: { type: 'hashing' } } } });
      await rt.start(); return { rt, home };
    };
    const ctxOf = (rt) => ({ agent: 'sovereignmind', sessionId: 'm39s' + (++n), runId: 'm39r' + n, permissions: rt.permissions, approvals: rt.approvals, audit: rt.audit, emit() {} });
    const answer = (rt, rule) => { rt.approvals.onChange = (k, d) => { if (k === 'requested') setImmediate(() => rt.approvals.decide(d.id, rule(d.info) ? 'allow' : 'deny', d.info.bind)); }; };
    {
      const e = mk(); const { rt } = await boot(e); answer(rt, () => true);
      const spyHits = []; const names = ['openSync', 'writeFileSync', 'linkSync', 'renameSync', 'copyFileSync', 'appendFileSync', 'mkdirSync']; const orig = {};
      const wsN = e.ws.replace(/\\/g, '/').toLowerCase();
      for (const nm of names) { orig[nm] = fs[nm]; fs[nm] = function (...a) { if (typeof a[0] === 'string' && a[0].replace(/\\/g, '/').toLowerCase().startsWith(wsN) && !(nm === 'openSync' && /^r$/.test(String(a[1] || 'r')))) spyHits.push(nm); return orig[nm].apply(this, a); }; }
      const ctx = ctxOf(rt);
      const r = await rt.registry.call('write_workspace_file', { path: 'proj/rt.txt', content: 'via the runtime and the spool broker' }, ctx);
      for (const nm of names) fs[nm] = orig[nm];
      const rcp = rt.extra.ledger.forSession(ctx.sessionId).map((x) => x.history.join('>'));
      t.ok('m39 runtime: an approved write goes through the spool broker; the file exists with the approved content, the receipt chain is complete, and the agent process itself performed no write in the workspace', r.ok && fs.readFileSync(path.join(e.ws, 'proj', 'rt.txt'), 'utf8') === 'via the runtime and the spool broker' && rcp[0] === 'requested>authorized>approved>attempted>completed>verified' && spyHits.length === 0);
      const pid = rt.extra.broker.status().pid; await rt.stop(); await sleep(600);
      t.ok('m39 runtime: stopping the agent stops the spool broker (stop marker, then the task launcher\'s stop)', !!pid && !alive(pid));
    }
    {
      const e = mk({ failStart: true }); const { rt } = await boot(e); answer(rt, () => true);
      const ctx = ctxOf(rt);
      const r = await rt.registry.call('write_workspace_file', { path: 'proj/nf.txt', content: 'x' }, ctx);
      t.ok('m39 runtime: when the broker task cannot be started the write fails with a broker error and no file exists; there is no same-user fallback', !r.ok && /broker/i.test(r.text) && !fs.existsSync(path.join(e.ws, 'proj', 'nf.txt')) && rt.extra.fileWrite.brokerError && rt.extra.broker.status().stats.completed === 0);
      await rt.stop();
    }
    {
      const e = mk(); const { rt } = await boot(e, null, { brokerMode: 'process', requireDedicatedIdentity: true });
      t.ok('m39 runtime: with requireDedicatedIdentity set, the same-user process mode is refused outright: the write tools are not even registered', !rt.registry.has('write_workspace_file') && /dedicated/.test(rt.extra.fileWrite.error));
      await rt.stop();
    }
    {
      const e = mk(); const { rt } = await boot(e, { requireDedicatedIdentity: true }, { requireDedicatedIdentity: true }); answer(rt, () => true);
      const r = await rt.registry.call('write_workspace_file', { path: 'proj/id.txt', content: 'x' }, ctxOf(rt));
      t.ok('m39 runtime: with a dedicated identity required and only a same-user stand-in available (no identity check configured, none possible here), the write is refused and nothing exists', !r.ok && !fs.existsSync(path.join(e.ws, 'proj', 'id.txt')));
      await rt.stop();
    }
  } finally {
    for (const c of clients) { try { await c.stop(); } catch (_) { /* */ } }
    for (const p of procs) { try { if (p.exitCode === null) p.kill(); } catch (_) { /* */ } }
    await sleep(300);
    await (fake.close && fake.close());
    for (const d of cleanup) rm(d);
  }
};

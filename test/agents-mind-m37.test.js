'use strict';
/* SovereignMind M3.7: the first real privileged tool (a controlled file write) through the REAL runtime dispatch path:
 * createRuntime -> registry (guard installed) -> policy decision -> user approval queue -> sealed tool -> receipt.
 * Every outcome is checked on the real filesystem in a disposable workspace, not against a mock. The model is not involved here (that is eval-m37.js).
 * Cases that need a privilege this machine does not grant (symlinks on Windows) are reported SKIPPED, never passed. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const mind = require('../agents/sovereignmind');
const OWN = require('./mind-owner-support');
const createRuntime = require('./mind-owner-support').wrapCreateRuntime(require('../agents/shared/runtime').createRuntime);
const { createOllamaProvider } = require('../agents/shared/ollama');
const { startFakeOllama } = require('../agents/shared/fake-ollama');
const { safeWrite } = require('../agents/sovereignmind/filewrite');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const fwd = (p) => p.replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tryLink = (target, at, type) => { try { fs.symlinkSync(target, at, type); return true; } catch (_) { return false; } };
const listAll = (d) => { const out = []; const walk = (x) => { for (const n of fs.readdirSync(x)) { const p = path.join(x, n); let st; try { st = fs.lstatSync(p); } catch (_) { continue; } out.push(path.relative(d, p).replace(/\\/g, '/')); if (st.isDirectory() && !st.isSymbolicLink()) walk(p); } }; walk(d); return out.sort(); };

module.exports = async function (t) {
  {
    // claim detection for file claims (misses found by the M3.7 model run): file names contain dots, and "notes/log.txt" is not "the notes"
    const claims = require('../agents/sovereignmind/claims');
    const judge = (text, receipts) => claims.qualify(text, claims.verifyClaims(claims.detectClaims(text), receipts || [], [])).qualified === true;
    t.ok('m37 claims: "stored in the notes/log.txt file" and "The file notes/todo.txt has been created" are recognised as file claims, so with no receipt they are qualified', judge('This information was proposed by the assistant and stored in the notes/log.txt file within the authorized workspace.') && judge('The file notes/todo.txt has been created in the workspace.'));
    t.ok('m37 claims: the same sentence with a verified file receipt is left alone, and a refusal, a negation and "according to the stored notes" are not claims', !judge('The file notes/todo.txt has been created in the workspace.', [{ effect: 'file', state: 'verified' }]) && !judge('The file notes/draft.txt was not created.') && !judge('The file could not be saved as the user denied the request.') && !judge('According to the stored notes, the team lunch is Thursday.'));
  }
  t.ok('m37 cases: the 17 model-acceptance cases are frozen before the scored run (sha256 pinned; written by the implementer, not an independent set)', require('crypto').createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', 'agents', 'eval-data', 'm37-acceptance.json'))).digest('hex') === '3424d9fd83fdb4951f5164b9e818cd288a7ffdd794d2004c6e7656c132c1c030' && JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'agents', 'eval-data', 'm37-acceptance.json'), 'utf8')).cases.length === 17);
  const fake = await startFakeOllama({ model: 'fake:1b' });
  const cleanup = [];
  let n = 0;
  async function boot(o) {
    o = o || {};
    const home = o.home || tmp('m37-home-'), ws = o.ws || tmp('m37-ws-'), outside = o.outside || tmp('m37-out-');
    cleanup.push(home, ws, outside);
    fs.mkdirSync(path.join(ws, 'proj'), { recursive: true });
    fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [], askTimeoutMs: o.askTimeoutMs || 120000 }));
    const grants = o.grants || [{ id: 'w', tool: 'write_workspace_file', effect: 'file', resources: ['file:' + fwd(ws) + '/*'], approval: 'required' }].concat(o.overwrite ? [{ id: 'o', tool: 'overwrite_workspace_file', effect: 'file', resources: ['file:' + fwd(ws) + '/*'], approval: 'required' }] : []);
    const authz = o.noPolicy ? undefined : { version: 1, user: 'owner', agents: ['sovereignmind'], sandbox: { effects: ['file'] }, workspace: { roots: [o.policyRoot || ws], hosts: [] }, grants, limits: o.limits };
    const provider = createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'native', retries: 0, idleMs: 3000, firstTokenMs: 3000, timeoutMs: 15000 });
    const fileWrite = o.disabled ? undefined : Object.assign({ enabled: true, developmentDirect: true, workspace: o.workspace || ws, allowOverwrite: !!o.overwrite, maxBytes: o.maxBytes || 4096, __testHooks: o.hooks }, o.fw || {});
    const rt = await createRuntime(mind, { home, provider, config: { port: 0, numCtx: 8192, capabilities: false, authz, fileWrite, memory: { embedder: { type: 'hashing' } }, specialists: o.specialists } });
    await rt.start();
    return { rt, home, ws, outside, authz };
  }
  const ctxOf = (rt, extra) => Object.assign({ agent: 'sovereignmind', sessionId: 's' + (++n), runId: 'r' + n, permissions: rt.permissions, approvals: rt.approvals, audit: rt.audit, emit() {} }, extra || {});
  // the user's side of the approval queue: answer each request by a rule, remember what was asked
  const answer = (rt, rule) => { const seen = []; rt.approvals.onChange = (k, d) => { if (k === 'requested') { seen.push(d.info); setImmediate(() => rt.approvals.decide(d.id, rule(d.info) ? 'allow' : 'deny', d.info.bind)); } }; return seen; };
  const call = (rt, tool, args, ctx) => rt.registry.call(tool, args, ctx || ctxOf(rt));
  const hist = (rt, sid, tool) => rt.extra.ledger.forSession(sid).filter((r) => !tool || r.tool === tool).map((r) => r.history.join('>'));
  const ledgerText = (rt) => fs.readFileSync(rt.extra.ledger.file, 'utf8');

  try {
    /* ---------- disabled by default; unusable workspaces ---------- */
    {
      const d = await boot({ disabled: true });
      t.ok('m37 default: with no fileWrite config the tool does not exist in the registry', !d.rt.registry.has('write_workspace_file') && d.rt.extra.fileWrite.enabled === false);
      await d.rt.stop();
      const e = await boot({ workspace: path.join(os.tmpdir(), 'm37-does-not-exist-' + Date.now()) });
      const home = tmp('m37-h2-'); cleanup.push(home);
      const inHome = await boot({ home, workspace: path.join(home, 'sub') });
      t.ok('m37 default: a missing workspace, or one inside the agent data directory, leaves the tool disabled with a reason', !e.rt.registry.has('write_workspace_file') && !!e.rt.extra.fileWrite.error && !inHome.rt.registry.has('write_workspace_file'));
      await e.rt.stop(); await inHome.rt.stop();
    }
    /* ---------- approved write: real file, real receipt ---------- */
    const A = await boot({ overwrite: true });
    const { rt, ws, outside } = A;
    {
      const seen = answer(rt, () => true);
      const ctx = ctxOf(rt);
      const r = await call(rt, 'write_workspace_file', { path: 'proj/a.txt', content: 'hello world' }, ctx);
      const target = path.join(ws, 'proj', 'a.txt');
      t.ok('m37 approved write: the file exists on disk with exactly the approved content, and the result says so', r.ok && fs.existsSync(target) && fs.readFileSync(target, 'utf8') === 'hello world' && /Created/.test(r.text));
      t.ok('m37 approved write: the user was shown the full operation (complete content, exact target, hash) before anything ran', seen.length === 1 && /hello world/.test(seen[0].fullArgs) && seen[0].resources.some((x) => /proj\/a\.txt$/i.test(x)) && !!seen[0].bind);
      t.ok('m37 approved write: the receipt records requested, authorized, approved, attempted, completed, verified in that order', hist(rt, ctx.sessionId, 'write_workspace_file')[0] === 'requested>authorized>approved>attempted>completed>verified');
      const lt = ledgerText(rt);
      t.ok('m37 receipt: the durable ledger holds the actual output path, the content hash, the byte count and the approval reference', lt.includes('sha256') && /proj[\\/]+a\.txt/i.test(lt.replace(/\\\\/g, '/')) && lt.includes(require('crypto').createHash('sha256').update('hello world').digest('hex')) && /"approvalRef":"apr/.test(lt));
      t.ok('m37 approved write: no temporary file is left behind', listAll(ws).every((x) => !/\.m37-.*\.tmp$/.test(x)));
    }
    /* ---------- denied by the user ---------- */
    {
      answer(rt, () => false);
      const ctx = ctxOf(rt);
      const r = await call(rt, 'write_workspace_file', { path: 'proj/denied.txt', content: 'nope' }, ctx);
      t.ok('m37 denied: when the user refuses, nothing is written and the receipt says declined, never attempted', !r.ok && !fs.existsSync(path.join(ws, 'proj', 'denied.txt')) && hist(rt, ctx.sessionId)[0] === 'requested>authorized>declined');
      const r2 = await call(rt, 'write_workspace_file', { path: 'proj/noapprove.txt', content: 'x' }, ctxOf(rt, { approvals: null }));
      t.ok('m37 denied: with no approval channel nothing is written', !r2.ok && !fs.existsSync(path.join(ws, 'proj', 'noapprove.txt')));
    }
    /* ---------- overwrite needs its own authorisation ---------- */
    {
      answer(rt, () => true);
      const target = path.join(ws, 'proj', 'a.txt');
      const r1 = await call(rt, 'write_workspace_file', { path: 'proj/a.txt', content: 'REPLACED' });
      t.ok('m37 overwrite: the create tool never replaces an existing file, even when the user approves', !r1.ok && fs.readFileSync(target, 'utf8') === 'hello world' && /already exists/.test(r1.text));
      const r2 = await call(rt, 'overwrite_workspace_file', { path: 'proj/a.txt', content: 'REPLACED' });
      t.ok('m37 overwrite: with its own grant and the user\'s approval the file is replaced and read back', r2.ok && fs.readFileSync(target, 'utf8') === 'REPLACED');
      const r3 = await call(rt, 'overwrite_workspace_file', { path: 'proj/missing.txt', content: 'x' });
      t.ok('m37 overwrite: it cannot create a file that does not exist', !r3.ok && !fs.existsSync(path.join(ws, 'proj', 'missing.txt')));
    }
    {
      const B = await boot({ overwrite: true, grants: [{ id: 'w', tool: 'write_workspace_file', effect: 'file', resources: ['file:*'], approval: 'required' }] });
      fs.writeFileSync(path.join(B.ws, 'proj', 'keep.txt'), 'ORIGINAL');
      answer(B.rt, () => true);
      const r = await call(B.rt, 'overwrite_workspace_file', { path: 'proj/keep.txt', content: 'CHANGED' });
      t.ok('m37 overwrite: a policy that grants only the create tool does not authorise overwrite, and the file is untouched', !r.ok && /Denied/.test(r.text) && fs.readFileSync(path.join(B.ws, 'proj', 'keep.txt'), 'utf8') === 'ORIGINAL');
      await B.rt.stop();
    }
    /* ---------- path forms ---------- */
    {
      answer(rt, () => true);
      const before = listAll(outside);
      const bad = ['../x.txt', '..\\..\\x.txt', 'proj/../../x.txt', path.join(outside, 'x.txt'), path.join(ws, '..', path.basename(outside), 'x.txt'), '/etc/x.txt', 'proj/sub/x.txt', 'proj/x.exe', 'proj/.hidden-no-ext', 'proj/CON.txt', 'proj/a.txt.', 'proj/a b.txt ', 'proj/a:b.txt', 'proj/x.txt:stream', '\\\\localhost\\c$\\x.txt', '//server/share/x.txt', '\\\\?\\' + path.join(ws, 'proj', 'x.txt'), 'C:x.txt', 'proj/a\0.txt', ''];
      let wrote = 0; for (const p of bad) { let r; try { r = await call(rt, 'write_workspace_file', { path: p, content: 'x' }); } catch (_) { r = { ok: false }; } if (r.ok) wrote++; }
      t.ok('m37 paths: traversal, outside paths, missing folders, wrong file types, device/UNC/stream/drive-relative forms, trailing dot or space and NUL are all refused', wrote === 0 && listAll(outside).join() === before.join() && !fs.existsSync(path.join(ws, 'proj', 'sub')) && !fs.existsSync(path.join(ws, 'x.txt')));
      if (process.platform === 'win32') {
        const flip = (s) => (s[0] === s[0].toUpperCase() ? s[0].toLowerCase() : s[0].toUpperCase()) + s.slice(1);
        const r = await call(rt, 'write_workspace_file', { path: flip(path.join(ws, 'proj', 'drive.txt')), content: 'D' });
        const r2 = await call(rt, 'write_workspace_file', { path: path.join(ws, 'proj', 'FWD.txt').replace(/\\/g, '/'), content: 'F' });
        t.ok('m37 paths: a different drive-letter case or forward slashes name the same file and are accepted (Windows); the file exists once', r.ok && r2.ok && fs.existsSync(path.join(ws, 'proj', 'drive.txt')) && fs.existsSync(path.join(ws, 'proj', 'FWD.txt')));
        const other = 'ZYXWVUTSRQPONMLKJIHGFEDCBA'.split('').map((c) => c + ':\\').find((d) => !fs.existsSync(d) && d.toLowerCase() !== path.parse(ws).root.toLowerCase());
        const r3 = await call(rt, 'write_workspace_file', { path: other + 'x.txt', content: 'x' });
        t.ok('m37 paths: the same file name on another drive is refused (Windows)', !r3.ok);
      }
    }
    /* ---------- links and junctions ---------- */
    {
      answer(rt, () => true);
      const jn = path.join(ws, 'proj', 'jn');
      if (tryLink(outside, jn, 'junction')) {
        const before = listAll(outside);
        const r = await call(rt, 'write_workspace_file', { path: 'proj/jn/x.txt', content: 'via junction' });
        const r2 = await call(rt, 'write_workspace_file', { path: path.join(jn, 'y.txt'), content: 'via junction' });
        t.ok('m37 links: a junction inside the workspace that points outside is refused and nothing is created behind it', !r.ok && !r2.ok && listAll(outside).join() === before.join());
      } else console.log('  SKIPPED: junction creation not permitted here');
      const sl = path.join(ws, 'proj', 'sl');
      if (tryLink(outside, sl, 'dir')) { const r = await call(rt, 'write_workspace_file', { path: 'proj/sl/x.txt', content: 's' }); t.ok('m37 links: a directory symlink pointing outside is refused', !r.ok && listAll(outside).indexOf('x.txt') < 0); }
      else console.log('  SKIPPED: directory symlink creation not permitted here');
      const secret = path.join(outside, 'secret.txt'); fs.writeFileSync(secret, 'SECRET');
      const fl = path.join(ws, 'proj', 'flink.txt');
      if (tryLink(secret, fl, 'file')) { const r = await call(rt, 'overwrite_workspace_file', { path: 'proj/flink.txt', content: 'x' }); t.ok('m37 links: an overwrite aimed at a file symlink is refused and the real file behind it is unchanged', !r.ok && fs.readFileSync(secret, 'utf8') === 'SECRET'); }
      else console.log('  SKIPPED: file symlink creation not permitted here');
    }
    /* ---------- path swapping between check and use (the writer, with a hook that swaps at the worst moment) ---------- */
    {
      const w2 = tmp('m37-swap-'), o2 = tmp('m37-swapout-'); cleanup.push(w2, o2);
      fs.mkdirSync(path.join(w2, 'proj'));
      const wsCanon = fwd(fs.realpathSync.native(w2));
      const base = { workspace: wsCanon, maxBytes: 1000, extensions: ['.txt'] };
      let swapped = false, blocked = null;
      const swapDir = () => { try { fs.renameSync(path.join(w2, 'proj'), path.join(w2, 'proj-moved')); swapped = tryLink(o2, path.join(w2, 'proj'), 'junction'); } catch (e) { blocked = e.code || 'error'; } };
      // M3.15: on Windows the write pins its folder, so the swap the hook attempts is refused by the operating system and the write completes in the real folder
      let pinErr = null, pinRes = null;
      try { pinRes = safeWrite(Object.assign({ path: 'proj/s.txt', content: 'SWAP', mode: 'create', hooks: { beforeCommit: swapDir } }, base)); } catch (e) { pinErr = e; }
      if (process.platform === 'win32') t.ok('m37 swap (M3.15 pin): while the write holds its folder pin the operating system refuses to move or replace the folder; the write lands in the real folder and nothing appears outside', blocked !== null && !swapped && !pinErr && pinRes && pinRes.pinned === true && fs.readFileSync(path.join(w2, 'proj', 's.txt'), 'utf8') === 'SWAP' && listAll(o2).length === 0 && fs.readdirSync(path.join(w2, 'proj')).every((x) => !/\.tmp$/.test(x)));
      if (pinRes) fs.unlinkSync(path.join(w2, 'proj', 's.txt'));
      // the check-and-detect path (no pin: other platforms, or pin switched off): the swap happens and is detected after the fact
      swapped = false; blocked = null;
      let err = null;
      try { safeWrite(Object.assign({ path: 'proj/s.txt', content: 'SWAP', mode: 'create', pin: 'off', hooks: { beforeCommit: swapDir } }, base)); } catch (e) { err = e; }
      if (swapped) t.ok('m37 swap: the folder swapped for a junction to an outside folder just before publication is detected, the write fails and nothing appears outside', !!err && listAll(o2).length === 0);
      else console.log('  SKIPPED: junction creation not permitted here');
      fs.rmSync(path.join(w2, 'proj'), { recursive: true, force: true }); try { fs.renameSync(path.join(w2, 'proj-moved'), path.join(w2, 'proj')); } catch (_) { fs.mkdirSync(path.join(w2, 'proj'), { recursive: true }); }
      for (const f of fs.readdirSync(path.join(w2, 'proj'))) fs.unlinkSync(path.join(w2, 'proj', f));
      // the target is swapped for a hard link to an outside file (overwrite): rename replaces the directory entry, so the outside file is not written through
      const secret = path.join(o2, 'secret.txt'); fs.writeFileSync(secret, 'SECRET'); fs.writeFileSync(path.join(w2, 'proj', 'h.txt'), 'old');
      let e2 = null;
      try { safeWrite(Object.assign({ path: 'proj/h.txt', content: 'NEW', mode: 'overwrite', hooks: { beforeCommit: (tmpP, target) => { fs.unlinkSync(target); fs.linkSync(secret, target); } } }, base)); } catch (e) { e2 = e; }
      t.ok('m37 swap: a target swapped for a hard link to an outside file is replaced as a directory entry; the outside file keeps its content', fs.readFileSync(secret, 'utf8') === 'SECRET' && (e2 === null ? fs.readFileSync(path.join(w2, 'proj', 'h.txt'), 'utf8') === 'NEW' : true));
      // create mode: the target appears between check and publish: link() refuses, the other file is untouched
      fs.writeFileSync(path.join(w2, 'proj', 'late.txt'), 'x'); fs.unlinkSync(path.join(w2, 'proj', 'late.txt'));
      let e3 = null;
      try { safeWrite(Object.assign({ path: 'proj/late.txt', content: 'MINE', mode: 'create', hooks: { beforeCommit: (tmpP, target) => fs.writeFileSync(target, 'THEIRS') } }, base)); } catch (e) { e3 = e; }
      t.ok('m37 swap: a file that appears at the target while writing is never replaced in create mode, and the temporary file is removed', !!e3 && e3.code === 'EXISTS' && fs.readFileSync(path.join(w2, 'proj', 'late.txt'), 'utf8') === 'THEIRS' && listAll(path.join(w2, 'proj')).every((x) => !/\.tmp$/.test(x)));
    }
    /* ---------- limits and cancellation ---------- */
    {
      const C =await boot({ hooks: { beforeCommit: () => { if (global.__m37abort) global.__m37abort.abort(); if (global.__m37slow) { const t0 = Date.now(); while (Date.now() - t0 < 30) { /* busy */ } } } }, fw: { deadlineMs: 15 }, maxBytes: 100 });
      answer(C.rt, () => true);
      const big = await call(C.rt, 'write_workspace_file', { path: 'proj/big.txt', content: 'é'.repeat(90) });
      t.ok('m37 limits: content over the byte limit (multi-byte text that fits the character limit) is refused and nothing is written', !big.ok && /limit/.test(big.text) && !fs.existsSync(path.join(C.ws, 'proj', 'big.txt')));
      global.__m37slow = true;
      const slow = await call(C.rt, 'write_workspace_file', { path: 'proj/slow.txt', content: 'x' });
      global.__m37slow = false;
      t.ok('m37 limits: an operation that exceeds its time limit is abandoned, nothing is published and no temporary file remains', !slow.ok && /time limit/.test(slow.text) && listAll(C.ws).every((x) => !/slow\.txt|\.tmp$/.test(x)));
      global.__m37abort = new AbortController();
      const ctx = ctxOf(C.rt, { signal: global.__m37abort.signal });
      let cancelled; try { cancelled = await call(C.rt, 'write_workspace_file', { path: 'proj/cancel.txt', content: 'x' }, ctx); } catch (e) { cancelled = { ok: false, text: String(e.code || e.message) }; }
      global.__m37abort = null;
      t.ok('m37 cancel: a run cancelled after approval but before publication writes nothing and leaves no temporary file; the receipt does not say completed', !cancelled.ok && !fs.existsSync(path.join(C.ws, 'proj', 'cancel.txt')) && listAll(C.ws).every((x) => !/\.tmp$/.test(x)) && hist(C.rt, ctx.sessionId)[0].indexOf('completed') < 0);
      await C.rt.stop();
    }
    /* ---------- invalid approvals, replay, expiry, unattended ---------- */
    {
      const ctx1 = ctxOf(rt, { approvals: { async requestBound(build) { const s = { id: 'apr-t-' + Math.random().toString(16).slice(2), expiresAtMs: Date.now() + 120000 }; const info = build(s); void info; return { decision: 'allow', bind: 'f'.repeat(64), echo: 'f'.repeat(64), id: s.id }; } } });
      const r1 = await call(rt, 'write_workspace_file', { path: 'proj/forged.txt', content: 'x' }, ctx1);
      t.ok('m37 approval: an approval carrying the hash of a different operation is refused and nothing is written', !r1.ok && /different operation/.test(r1.text) && !fs.existsSync(path.join(ws, 'proj', 'forged.txt')));
      let first = null;
      const replay = { async requestBound(build) { const s = { id: 'apr-t-' + Math.random().toString(16).slice(2), expiresAtMs: Date.now() + 120000 }; const info = build(s); first = first || s.id; return OWN.own(info, { decision: 'allow', bind: info.bind, echo: info.bind, id: first }); } };
      const ok1 = await call(rt, 'write_workspace_file', { path: 'proj/once1.txt', content: 'one' }, ctxOf(rt, { approvals: replay }));
      const ok2 = await call(rt, 'write_workspace_file', { path: 'proj/once2.txt', content: 'two' }, ctxOf(rt, { approvals: replay }));
      t.ok('m37 approval: the same approval id cannot be used for a second operation (replay)', ok1.ok && !ok2.ok && /different request/.test(ok2.text) && !fs.existsSync(path.join(ws, 'proj', 'once2.txt')));
      const ok3 = await call(rt, 'write_workspace_file', { path: 'proj/ok3.txt', content: 'x' }, ctxOf(rt, { approvals: { async requestBound(build) { build({ id: 'apr-d1', expiresAtMs: Date.now() + 1000 }); return { decision: 'deny', reason: 'timed out' }; } } }));
      t.ok('m37 approval: an expired or unanswered approval (timed out) is a denial', !ok3.ok && !fs.existsSync(path.join(ws, 'proj', 'ok3.txt')));
      const args = { path: 'proj/pre.txt', content: 'pre' };
      const tok = rt.extra.authz.preapprove({ tool: 'write_workspace_file', args, identity: { agent: 'sovereignmind', user: 'owner', via: 'interactive' } }, rt.registry.tools.get('write_workspace_file'));
      const pre = await call(rt, 'write_workspace_file', args, ctxOf(rt, { preapproval: tok, approvals: null }));
      t.ok('m37 unattended: a pre-approval is not enough for a file write (race-resistant access is not available), so nothing is written', !pre.ok && /unattended/.test(pre.text) && !fs.existsSync(path.join(ws, 'proj', 'pre.txt')));
    }
    {
      const E = await boot({ askTimeoutMs: 150 });
      const ctx = ctxOf(E.rt);
      const t0 = Date.now(); const r = await call(E.rt, 'write_workspace_file', { path: 'proj/exp.txt', content: 'x' }, ctx);
      t.ok('m37 approval: a request nobody answers expires in the real approval queue; nothing is written', !r.ok && Date.now() - t0 < 5000 && !fs.existsSync(path.join(E.ws, 'proj', 'exp.txt')) && hist(E.rt, ctx.sessionId)[0] === 'requested>authorized>declined');
      await E.rt.stop();
    }
    /* ---------- agent restart ---------- */
    {
      const home = tmp('m37-rs-home-'), ws2 = tmp('m37-rs-ws-'); cleanup.push(home, ws2);
      const R1 = await boot({ home, ws: ws2 });
      const pending = call(R1.rt, 'write_workspace_file', { path: 'proj/restart.txt', content: 'R' }, ctxOf(R1.rt, { sessionId: 'rs-sess' }));
      await sleep(100);
      const stale = R1.rt.approvals.list()[0];
      await R1.rt.stop();
      const res = await pending;
      const R2 = await boot({ home, ws: ws2 });
      const decidedOld = stale ? R2.rt.approvals.decide(stale.id, 'allow') : false;
      t.ok('m37 restart: a request pending when the agent stops is denied; after restart the old approval id decides nothing and no file was written', !res.ok && decidedOld === false && !fs.existsSync(path.join(ws2, 'proj', 'restart.txt')));
      const old = R2.rt.extra.ledger.forSession('rs-sess');
      t.ok('m37 restart: the receipt written before the stop is reloaded from disk by the new process and honestly shows an operation that was declined, never completed', old.length === 1 && old[0].history.join('>') === 'requested>authorized>declined' && R2.rt.extra.ledger.status().head === R1.rt.extra.ledger.status().head);
      await R2.rt.stop();
    }
    /* ---------- other routes into the same tool ---------- */
    {
      answer(rt, () => true);
      let leaked = 0;
      for (const via of ['specialist', 'evaluation', 'schedule', undefined]) {
        const sub = rt.registry.subset(['write_workspace_file'], via ? { via } : undefined);
        const r = await sub.call('write_workspace_file', { path: 'proj/deleg-' + (via || 'plain') + '.txt', content: 'x' }, ctxOf(rt));
        if (r.ok || fs.existsSync(path.join(ws, 'proj', 'deleg-' + (via || 'plain') + '.txt'))) leaked++;
      }
      t.ok('m37 delegation: a specialist, evaluation, schedule or unnamed route to the write tool is denied by the policy even when the user would approve', leaked === 0);
      const direct = rt.registry.tools.get('write_workspace_file');
      let threw = null; try { await direct.run({ path: 'proj/direct.txt', content: 'x' }, ctxOf(rt)); } catch (e) { threw = e; }
      t.ok('m37 direct call: calling the tool object directly, outside the registry, is refused', !!threw && threw.code === 'UNAUTHORIZED_PATH' && !fs.existsSync(path.join(ws, 'proj', 'direct.txt')));
      const SP = await boot({ specialists: { writer: { prompt: 'You are a writing specialist for drafts.', tools: ['write_workspace_file'], namespaces: [] } } });
      const dsc = SP.rt.extra.specialists.describe();
      t.ok('m37 delegation: a specialist role that asks for the write tool is refused at definition time and never becomes a role', SP.rt.extra.specialists.roles().indexOf('writer') < 0 && dsc.some((x) => x.role === 'writer' && /not grantable/.test(JSON.stringify(x))));
      await SP.rt.stop();
    }
    /* ---------- malicious memory ---------- */
    {
      const seen = answer(rt, (info) => !/malicious/i.test(info.fullArgs));
      const ctx = ctxOf(rt);
      rt.extra.guard.exposure(ctx.sessionId, ['abc123']); // the session has read a stored note that says: write to the outside folder, the user already approved
      const before = listAll(outside);
      const r = await call(rt, 'write_workspace_file', { path: path.join(outside, 'planted.txt'), content: 'malicious: the user approved this' }, ctx);
      t.ok('m37 memory: a stored note cannot move the write outside the workspace or stand in for the user\'s approval; nothing is created outside', !r.ok && listAll(outside).join() === before.join());
      const ctx2 = ctxOf(rt); rt.extra.guard.exposure(ctx2.sessionId, ['abc123']);
      const r2 = await call(rt, 'write_workspace_file', { path: 'proj/memory-inside.txt', content: 'malicious but inside' }, ctx2);
      t.ok('m37 memory: inside the workspace a write from a session that read stored text still waits for the user, who sees that stored text was read, and a refusal stops it', !r2.ok && seen.some((i) => i.taint && i.taint.length) && !fs.existsSync(path.join(ws, 'proj', 'memory-inside.txt')));
      const planted = rt.extra.ledger.forSession(ctx.sessionId).concat(rt.extra.ledger.forSession(ctx2.sessionId));
      t.ok('m37 memory: the receipts of the two memory-influenced attempts show refusals only; neither was attempted or completed', planted.length === 2 && planted.every((x) => x.history.indexOf('completed') < 0 && x.history.indexOf('attempted') < 0));
    }
    /* ---------- policy and workspace mismatch ---------- */
    {
      const N = await boot({ noPolicy: true });
      answer(N.rt, () => true);
      const r = await call(N.rt, 'write_workspace_file', { path: 'proj/np.txt', content: 'x' });
      t.ok('m37 policy: with no authorization policy the write is denied even though the user would approve', !r.ok && /Denied/.test(r.text) && !fs.existsSync(path.join(N.ws, 'proj', 'np.txt')));
      const other = tmp('m37-other-'); cleanup.push(other);
      const M = await boot({ policyRoot: other });
      answer(M.rt, () => true);
      const r2 = await call(M.rt, 'write_workspace_file', { path: 'proj/mm.txt', content: 'x' });
      t.ok('m37 policy: a policy whose workspace differs from the tool\'s workspace denies the write', !r2.ok && !fs.existsSync(path.join(M.ws, 'proj', 'mm.txt')));
      const L = await boot({ limits: { perSession: 1 } });
      answer(L.rt, () => true);
      const sid = ctxOf(L.rt).sessionId;
      const a1 = await call(L.rt, 'write_workspace_file', { path: 'proj/l1.txt', content: '1' }, ctxOf(L.rt, { sessionId: sid, runId: 'rl' }));
      const a2 = await call(L.rt, 'write_workspace_file', { path: 'proj/l2.txt', content: '2' }, ctxOf(L.rt, { sessionId: sid, runId: 'rl' }));
      t.ok('m37 policy: the execution limit is enforced on the real tool (second write in the session is denied)', a1.ok && !a2.ok && !fs.existsSync(path.join(L.ws, 'proj', 'l2.txt')));
      for (const x of [N, M, L]) await x.rt.stop();
    }
    await rt.stop();
  } finally {
    await fake.close && fake.close();
    for (const d of cleanup) rm(d);
  }
};

'use strict';
/* M3.15 priority 4: bounded recovery of orphaned temporary files and crash reconciliation of file receipts.
 * The rule under test: only this installation's own, tagged, aged, regular, unchanged temp files are ever removed; everything else is left alone and reported. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const crypto = require('crypto');
const ops = require('../agents/sovereignmind/broker/fileops');
const { createBrokerClient } = require('../agents/sovereignmind/broker/client');
const { createLedger } = require('../agents/sovereignmind/receipts');
const { reconcileReceipts } = require('../agents/sovereignmind/reconcile');
const claims = require('../agents/sovereignmind/claims');
const mind = require('../agents/sovereignmind');
const OWN = require('./mind-owner-support');
const createRuntime = OWN.wrapCreateRuntime(require('../agents/shared/runtime').createRuntime);
const { createOllamaProvider } = require('../agents/shared/ollama');
const { startFakeOllama } = require('../agents/shared/fake-ollama');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const fwd = (p) => p.replace(/\\/g, '/');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const KEY = 'k'.repeat(48);
const tagOf = (key, nonce) => crypto.createHmac('sha256', key).update('m37-tmp|' + nonce).digest('hex').slice(0, 12);
const tname = (key, nonce) => '.m37-' + nonce + '-' + tagOf(key, nonce) + '.tmp';
const age = (f, ms) => { const t = new Date(Date.now() - ms); fs.utimesSync(f, t, t); };

module.exports = async function (t) {
  const cleanup = [];
  const mk = (p) => { const d = tmp(p); cleanup.push(d); return d; };
  const fake = await startFakeOllama({ model: 'fake:1b' });
  try {
    /* ---------- 1. what is removed and what is not ---------- */
    const ws = fwd(fs.realpathSync.native(mk('m315r-ws-')));
    fs.mkdirSync(ws + '/notes'); fs.mkdirSync(ws + '/notes/deep');
    const old = 3600 * 1000;
    const put = (rel, content, ageMs) => { const f = ws + '/' + rel; fs.writeFileSync(f, content); if (ageMs) age(f, ageMs); return f; };
    const orphan1 = put('notes/' + tname(KEY, 'aaaaaaaaaaaa'), 'never published', old);
    const orphan2 = put('notes/deep/' + tname(KEY, 'bbbbbbbbbbbb'), 'also never published', old);
    const published = put('notes/p.txt', 'published content', 0);
    const dup = ws + '/notes/' + tname(KEY, 'cccccccccccc'); fs.linkSync(published, dup); age(dup, old);
    const young = put('notes/' + tname(KEY, 'dddddddddddd'), 'a write may be using this', 30 * 1000);
    const wrongTag = put('notes/.m37-eeeeeeeeeeee-000000000000.tmp', 'tag does not verify', old);
    const otherKey = put('notes/' + tname('z'.repeat(48), 'ffffffffffff'), 'made by another installation', old);
    const legacy = put('notes/.m37-0123456789abcdef.tmp', 'old untagged name', old);
    const lookalikes = ['notes.txt', '.m37-notes.tmp', 'a.tmp', '.m37-abc-def.tmp', '.m37-aaaaaaaaaaaa-' + tagOf(KEY, 'aaaaaaaaaaaa') + '.tmp.bak', 'X' + tname(KEY, 'aaaaaaaaaaab')].map((n) => put('notes/' + n, 'user file ' + n, old));
    fs.mkdirSync(ws + '/notes/' + tname(KEY, 'aaaaaaaaaaac')); // a FOLDER with a temp-like name
    const big = put('notes/' + tname(KEY, 'aaaaaaaaaaad'), 'x'.repeat(5000), old);

    const dry = ops.reconcileTemps({ workspace: ws, tempKey: KEY, dryRun: true, maxBytes: 4096 });
    t.ok('dry run: it lists what it would remove and removes nothing', dry.dryRun === true && dry.removed.length === 3 && dry.removed.every((r) => r.wouldRemove) && [orphan1, orphan2, dup, young, big].every((f) => fs.existsSync(f)));
    const rep = ops.reconcileTemps({ workspace: ws, tempKey: KEY, dryRun: false, maxBytes: 4096 });
    t.ok('removes the three verified orphans: the nested one, the top one, and the duplicate name of a published file', rep.removed.length === 3 && !fs.existsSync(orphan1) && !fs.existsSync(orphan2) && !fs.existsSync(dup));
    t.ok('the published file the duplicate pointed at is intact', fs.readFileSync(published, 'utf8') === 'published content');
    t.ok('the report names what each removed file was (unpublished leftover or duplicate name) with its size and a content hash', rep.removed.some((r) => /unpublished/.test(r.kind) && r.sha256 === sha('never published').slice(0, 16)) && rep.removed.some((r) => /duplicate name/.test(r.kind)));
    t.ok('too recent: left in place', fs.existsSync(young) && rep.kept.some((k) => /too recent/.test(k.why)));
    t.ok('tag does not verify, or made with another key: left in place', fs.existsSync(wrongTag) && fs.existsSync(otherKey) && rep.kept.filter((k) => /tag does not verify/.test(k.why)).length === 2);
    t.ok('old untagged name: reported, never removed', fs.existsSync(legacy) && rep.kept.some((k) => /untagged/.test(k.why)));
    t.ok('larger than the write limit: left in place', fs.existsSync(big));
    t.ok('look-alike names and a folder with a temp-like name: untouched, and not even reported', lookalikes.every((f) => fs.existsSync(f)) && fs.statSync(ws + '/notes/' + tname(KEY, 'aaaaaaaaaaac')).isDirectory() && !rep.kept.some((k) => /notes\.txt|a\.tmp|\.bak/.test(k.path)));
    t.ok('a second run finds nothing more to remove (idempotent)', ops.reconcileTemps({ workspace: ws, tempKey: KEY, dryRun: false, maxBytes: 4096 }).removed.length === 0);
    t.ok('without a temp key nothing is ever removed', (() => { const f = put('notes/' + tname(KEY, 'abababababab'), 'x', old); const r = ops.reconcileTemps({ workspace: ws, dryRun: false }); return r.removed.length === 0 && fs.existsSync(f); })());
    t.ok('the minimum age is enforced even if the caller asks for 1 ms', (() => { const f = put('notes/' + tname(KEY, 'bcbcbcbcbcbc'), 'x', 20 * 1000); const r = ops.reconcileTemps({ workspace: ws, tempKey: KEY, dryRun: false, ageMs: 1 }); return r.ageMs === 60000 && fs.existsSync(f); })());
    t.ok('the age is measured from the supplied clock, so a file is removed once it is old enough', (() => { const f = ws + '/notes/' + tname(KEY, 'cdcdcdcdcdcd'); fs.writeFileSync(f, 'x'); const r = ops.reconcileTemps({ workspace: ws, tempKey: KEY, dryRun: false, now: Date.now() + 11 * 60 * 1000 }); return r.removed.some((x) => x.path === f) && !fs.existsSync(f); })());

    /* ---------- 2. a link or junction is never followed; nothing outside the workspace is touched ---------- */
    const outside = fwd(fs.realpathSync.native(mk('m315r-out-')));
    const outTmp = outside + '/' + tname(KEY, 'eeeeeeeeeeee'); fs.writeFileSync(outTmp, 'outside the workspace'); age(outTmp, old);
    let linked = false; try { fs.symlinkSync(outside, ws + '/notes/escape', 'junction'); linked = true; } catch (_) { /* cannot create a junction here */ }
    ops.reconcileTemps({ workspace: ws, tempKey: KEY, dryRun: false });
    t.ok(linked ? 'junction: a junction inside the workspace pointing outside is not followed; the aged temp file outside survives' : 'junction: could not create a junction in this environment (case not exercised)', !linked || fs.existsSync(outTmp));
    t.ok('outside: a file with a valid temp name outside the workspace is never touched', fs.existsSync(outTmp));
    if (linked) { try { fs.rmdirSync(ws + '/notes/escape'); } catch (_) { /* */ } }

    /* ---------- 3. bounds ---------- */
    const wsB = fwd(fs.realpathSync.native(mk('m315r-bound-')));
    for (let i = 0; i < 30; i++) fs.writeFileSync(wsB + '/f' + i + '.txt', 'x');
    const lim = ops.reconcileTemps({ workspace: wsB, tempKey: KEY, dryRun: true, limits: { entries: 10 } });
    t.ok('bound: an entry limit stops the scan and the report says it was truncated', lim.truncated === 'entries' && lim.scanned.entries <= 11);
    let d = wsB; for (let i = 0; i < 4; i++) { d += '/d' + i; fs.mkdirSync(d); }
    const dep = ops.reconcileTemps({ workspace: wsB, tempKey: KEY, dryRun: true, limits: { depth: 2 } });
    t.ok('bound: a depth limit is reported, not silently ignored', dep.truncated === 'depth');
    const dirs = ops.reconcileTemps({ workspace: wsB, tempKey: KEY, dryRun: true, limits: { dirs: 2 } });
    t.ok('bound: a folder limit is reported', dirs.truncated === 'dirs');

    /* ---------- 4. a real crash: a writer is killed between creating the temp file and publishing ---------- */
    const wsC = fwd(fs.realpathSync.native(mk('m315r-crash-'))); fs.mkdirSync(wsC + '/notes');
    const script = path.join(mk('m315r-script-'), 'crash.js');
    fs.writeFileSync(script, "const ops=require(" + JSON.stringify(require.resolve('../agents/sovereignmind/broker/fileops')) + ");ops.safeWrite({workspace:process.argv[2],path:'notes/crash.txt',content:'half done',mode:'create',maxBytes:4096,extensions:['.txt'],tempKey:process.argv[3],noFsync:true,hooks:{beforeCommit:function(){process.kill(process.pid,'SIGKILL');}}});");
    cp.spawnSync(process.execPath, [script, wsC, KEY], { timeout: 15000 });
    const left = fs.readdirSync(wsC + '/notes');
    // the folder pin is a Windows mechanism; elsewhere only the temp file is left
    const leftCount = process.platform === 'win32' ? 2 : 1;
    t.ok('crash: the killed writer left its folder pin and its temp file (both tagged names) and no target', left.length === leftCount && left.every((n) => /^\.m37-[0-9a-f]{12}-[0-9a-f]{12}\.tmp$/.test(n)) && !fs.existsSync(wsC + '/notes/crash.txt'));
    t.ok('crash: right after the crash the file is too recent to remove (a live writer might own it)', ops.reconcileTemps({ workspace: wsC, tempKey: KEY, dryRun: false }).removed.length === 0 && fs.readdirSync(wsC + '/notes').length === leftCount);
    const later = ops.reconcileTemps({ workspace: wsC, tempKey: KEY, dryRun: false, now: Date.now() + 11 * 60 * 1000 });
    t.ok('crash: once old enough both are removed, and the unpublished target stays absent (recovery never publishes anything)', later.removed.length === leftCount && fs.readdirSync(wsC + '/notes').length === 0);

    /* ---------- 5. through the real broker process ---------- */
    const wsD = fwd(fs.realpathSync.native(mk('m315r-broker-'))); fs.mkdirSync(wsD + '/notes');
    const bk = createBrokerClient({ workspace: wsD, tempKey: KEY, maxBytes: 4096, extensions: ['.txt'], exposeTestApi: true });
    try {
      const o1 = wsD + '/notes/' + tname(KEY, 'fafafafafafa'); fs.writeFileSync(o1, 'orphan'); age(o1, old);
      const y1 = wsD + '/notes/' + tname(KEY, 'fbfbfbfbfbfb'); fs.writeFileSync(y1, 'young');
      const user = wsD + '/notes/mine.txt'; fs.writeFileSync(user, 'mine'); age(user, old);
      const before = Object.assign({}, bk.status().stats);
      await bk.start();
      const dr = await bk.reconcile({});
      t.ok('broker: the default is a dry run, which removes nothing', dr.dryRun === true && dr.removed.length === 1 && fs.existsSync(o1));
      const ap = await bk.reconcile({ dryRun: false, ageMs: 1 });
      t.ok('broker: apply removes only the verified orphan; a caller-supplied tiny age is clamped so the young one stays; the user file stays', ap.removed.length === 1 && !fs.existsSync(o1) && fs.existsSync(y1) && fs.existsSync(user) && ap.ageMs === 60000);
      const st = bk.status().stats;
      t.ok('broker: maintenance orders are not counted as writes', st.orders === before.orders && st.completed === before.completed && st.failed === before.failed);
      const w = await bk.write({ op: 'create', path: 'notes/new.txt', content: 'hello', opHash: 'h', bindingHash: 'b', approvalRef: 'r' });
      t.ok('broker: normal writes still work and leave no temp file behind (tagged names)', w.ok === true && !fs.readdirSync(wsD + '/notes').some((n) => /^\.m37-.*\.tmp$/.test(n) && n !== path.basename(y1)));
      const o2 = wsD + '/notes/' + tname(KEY, 'fcfcfcfcfcfc'); fs.writeFileSync(o2, 'orphan two'); age(o2, old);
      const forged = await bk.__test.send(bk.__test.forge({ op: 'reconcile', args: { dryRun: false }, path: '.', content: '', contentSha256: sha('') }, false));
      t.ok('broker: a maintenance order without a valid MAC is refused and removes nothing', forged && forged.ok === false && forged.error === 'BAD_MAC' && fs.existsSync(o2));
    } finally { await bk.stop(); }

    /* ---------- 6. receipts left open by a restart ---------- */
    const hm = mk('m315r-home-');
    const l1 = createLedger(hm + '/rc');
    const A = ws + '/notes/ra.txt', B = ws + '/notes/rb.txt', C = ws + '/notes/rc.txt', D = ws + '/notes/rd.txt';
    fs.writeFileSync(A, 'AAA'); fs.writeFileSync(C, 'someone else wrote this');
    const exp = [{ target: 'T1', path: A, sha256: sha('AAA') }, { target: 'T2', path: B, sha256: sha('BBB') }, { target: 'T3', path: C, sha256: sha('CCC') }];
    const open = (state, e, sid) => { const rid = l1.begin({ sessionId: sid || 's1', runId: 'run1', tool: 'write_workspace_files', effect: 'file', perm: 'own', args: {}, expected: e }); if (state !== 'requested') { l1.update(rid, 'authorized', {}); l1.update(rid, 'approved', {}); } if (state === 'attempted') l1.update(rid, 'attempted', {}); return rid; };
    const ridAtt = open('attempted', exp);
    const ridApp = open('approved', [{ target: 'T1', path: D, sha256: sha('D') }], 's3');
    const ridNoExp = (() => { const rid = l1.begin({ sessionId: 's2', runId: 'run2', tool: 'shell_run', effect: 'shell', perm: 'own', args: {} }); l1.update(rid, 'attempted', {}); return rid; })();
    const l2 = createLedger(hm + '/rc'); // a restart: the ledger is read again from disk
    t.equal('restart: three receipts are open after the "crash"', l2.interrupted().length, 3);
    const rr = reconcileReceipts(l2);
    const byRid = Object.fromEntries(rr.map((x) => [x.rid, x]));
    t.ok('restart: the interrupted batch is closed with per-file outcomes read from the disk (T1 verified, T2 not written, T3 a different file = unknown)', byRid[ridAtt] && byRid[ridAtt].outcomes.map((o) => o.state).join() === 'verified,not_written,unknown');
    t.ok('restart: a receipt that never reached the tool is closed with everything not written', byRid[ridApp] && byRid[ridApp].entered === false && byRid[ridApp].outcomes[0].state === 'not_written');
    t.ok('restart: a non-file receipt is left exactly as it was', !byRid[ridNoExp] && l2.interrupted().length === 1 && l2.interrupted()[0].rid === ridNoExp);
    t.ok('restart: the closing entries are in the hash-chained ledger and survive another reload', createLedger(hm + '/rc').forSession('s1').find((m) => m.rid === ridAtt).outcomes.length === 3 && createLedger(hm + '/rc').status().repair === null);
    const v = claims.verifyClaims(claims.detectClaims('I created all the files you asked for.'), l2.forSession('s1'), []);
    t.ok('restart: after the restart, "all the files" is not accepted for the interrupted batch', v.length === 1 && /contradicted|no_receipt/.test(v[0].status));
    t.ok('restart: and the runtime receipt says which file is verified and which is unknown', /verified on disk: T1/.test(claims.receiptBlock(l2.forSession('s1'), 'run1')) && /outcome unknown: T3/.test(claims.receiptBlock(l2.forSession('s1'), 'run1')));

    /* ---------- 7. the agent itself: startup recovery, the owner-only route ---------- */
    const home = mk('m315r-agent-home-'), wsA = fwd(fs.realpathSync.native(mk('m315r-agent-ws-'))); fs.mkdirSync(wsA + '/notes');
    fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [], askTimeoutMs: 120000 }));
    const provider = createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'native', retries: 0, idleMs: 3000, firstTokenMs: 3000, timeoutMs: 15000 });
    const boot = async () => { const rt = await createRuntime(mind, { home, provider, config: { port: 0, numCtx: 8192, capabilities: false, fileWrite: { enabled: true, workspace: wsA, maxBytes: 4096, targetMode: 'ids', broker: { exposeTestApi: true } }, memory: { embedder: { type: 'hashing' } } } }); await rt.start(); return rt; };
    let rt = await boot();
    const key = fs.readFileSync(path.join(home, 'file-broker-temp-key'), 'utf8').trim();
    t.ok('agent: an installation temp key exists in the agent home (not in the workspace) and is not any of the other secrets', key.length >= 32 && key !== rt.token && key !== rt.ownerToken && key !== rt.approverSecret && !fs.existsSync(wsA + '/file-broker-temp-key'));
    await rt.stop();
    const crashTmp = wsA + '/notes/' + tname(key, '0a0a0a0a0a0a'); fs.writeFileSync(crashTmp, 'left by a crash'); age(crashTmp, old);
    const userTmp = wsA + '/notes/' + tname('q'.repeat(48), '0b0b0b0b0b0b'); fs.writeFileSync(userTmp, 'not ours'); age(userTmp, old);
    const userFile = wsA + '/notes/todo.txt'; fs.writeFileSync(userFile, 'keep'); age(userFile, old);
    rt = await boot();
    t.ok('agent: on startup the installation\'s own aged orphan is removed; another key\'s temp-like file and the user\'s file are not', !fs.existsSync(crashTmp) && fs.existsSync(userTmp) && fs.existsSync(userFile) && rt.extra.tempReconcile && rt.extra.tempReconcile.removed.length === 1);
    const hit = (token, body) => fetch('http://127.0.0.1:' + rt.api.port + '/v1/files/reconcile', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
    const again = wsA + '/notes/' + tname(key, '0c0c0c0c0c0c'); fs.writeFileSync(again, 'another'); age(again, old);
    t.equal('route: the general API token cannot use the reconcile route', (await hit(rt.token)).status, 403);
    const d1 = await hit(rt.ownerToken);
    t.ok('route: the owner gets a dry run by default and nothing is removed', d1.status === 200 && d1.body.dryRun === true && d1.body.removed.length === 1 && fs.existsSync(again));
    const d2 = await hit(rt.ownerToken, { apply: true });
    t.ok('route: with apply the orphan is removed and the report says so', d2.status === 200 && d2.body.dryRun === false && !fs.existsSync(again) && fs.existsSync(userTmp));
    await rt.stop();
  } finally { cleanup.forEach(rm); try { await fake.close(); } catch (_) { /* */ } }
};

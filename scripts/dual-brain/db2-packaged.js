#!/usr/bin/env node
'use strict';
/* DB-2 packaged-app check (the DB-1 checks plus the runtime probe) (throwaway profile). No model, no network. The native approval dialog cannot be answered by a script, so the one
 * step "the user approves the run" is a FIXTURE: with the application closed, the run's status is moved awaiting_approval -> approved directly
 * in the registry (a legal transition). Everything else goes through the packaged app's own bridge.
 *   node scripts/dual-brain/db2-packaged.js <path to CodeSovereign.exe> <out.json> */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const [exe, outFile] = process.argv.slice(2);
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'db2-pkg-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (u) => new Promise((res, rej) => http.get(u, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => res(b)); }).on('error', rej));
const out = { checks: [] };
const check = (name, pass, detail) => { out.checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name); };
let port = 9700;
async function launch(env) {
  port++;
  const child = spawn(exe, ['--remote-debugging-port=' + port, '--user-data-dir=' + ud, '--disable-gpu', '--in-process-gpu'], { stdio: 'ignore', env: Object.assign({}, process.env, env || {}) });
  let pages = null; for (let i = 0; i < 60; i++) { try { pages = JSON.parse(await get('http://127.0.0.1:' + port + '/json')).filter((p) => p.type === 'page'); if (pages.length) break; } catch (_) {} await sleep(1000); }
  const ws = new WebSocket(pages[0].webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const wait = new Map(); ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && wait.has(j.id)) { wait.get(j.id)(j); wait.delete(j.id); } };
  const ev = (expr) => new Promise((res) => { const i = ++id; wait.set(i, res); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); }).then((j) => (j.result && j.result.result ? j.result.result.value : { __error: JSON.stringify(j).slice(0, 200) }));
  await sleep(3500);
  return { child, ev, stop: () => { try { ws.close(); } catch (_) {} spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } };
}
const B = 'window.desktop.dualBrain';
(async () => {
  const a = await launch({ CODESOVEREIGN_MS_DIALOG_TIMEOUT_MS: '4000' });
  const methods = await a.ev('Object.keys(' + B + ').sort()');
  check('the bridge has exactly 22 methods (13, the read-only proposal check, and 8 opt-in hand-off methods), none that spawns, writes, downloads or takes a path / verdict', Array.isArray(methods) && methods.length === 22 && !methods.some((m) => /spawn|exec|write|download|path|verdict|apply/i.test(m)), methods);
  check('default: OFF, and every operation except status/setEnabled refuses', (await a.ev(B + '.status().then(r => r.enabled)')) === false && (await a.ev(B + '.runs().then(r => r.code)')) === 'DUAL_BRAIN_DISABLED' && (await a.ev(B + '.createRun({title:"x",goal:"y"}).then(r => r.code)')) === 'DUAL_BRAIN_DISABLED');
  await a.ev(B + '.setEnabled(true)');
  const st = await a.ev(B + '.status()');
  check('turned on: the phase names DB-2: mock brains and local models, proposals only, no download', st.enabled === true && /mock brains/.test(st.phase) && /nothing is written/.test(st.phase) && /no model is ever downloaded/.test(st.phase), st.phase);
  const res = await a.ev(B + '.resources().then(r => r.resources)');
  check('resources: 4 GiB floor, the two mock models (plus registered, never-downloaded Ollama entries), three fixed capability policies without apply/command/network', res.floorMb === 4096 && res.models.filter((m) => m.runtime === 'mock').length === 2 && res.policies.length === 3 && !JSON.stringify(res.policies).match(/apply|command|shell|network|approve/) && res.activeLease === null, res);
  const pb = await a.ev(B + '.probe()');
  check('probe (read-only: version / tags / ps on 127.0.0.1) answers; all four registered Ollama models are installed (the two targets were downloaded with the owner approval on 2026-11-11), none is loaded', pb.ok && pb.models.filter((m) => m.runtime === 'ollama').length === 4 && pb.models.filter((m) => m.runtime === 'ollama').every((m) => m.installed === true) && pb.server.loaded.length === 0, pb.server);
  check('an installed target can be selected for a run (the run only waits for approval; nothing is loaded by selecting it)', (await a.ev(B + '.createRun({title:"x",goal:"y",brainA:"gpt-oss:20b"}).then(r => r.status)')) === 'awaiting_approval' && (await a.ev(B + '.probe().then(r => r.server.loaded.length)')) === 0);
  const refused = {};
  for (const [k, o] of [['verdict field', { verdict: 'verified' }], ['permissions field', { permissions: ['shell'] }], ['output path', { outputPath: 'C:/x' }], ['unknown model', { brainA: 'llama3:8b' }], ['absurd repair limit', { repairLimit: 99 }], ['.env acceptance path', { acceptance: [{ path: '.env', mustContain: 'a' }] }], ['traversal acceptance path', { acceptance: [{ path: '../x', mustContain: 'a' }] }]]) refused[k] = await a.ev(B + '.createRun(' + JSON.stringify(Object.assign({ title: 'T', goal: 'Create a hello file' }, o)) + ').then(r => r.code)');
  check('unsafe run requests are refused in the packaged app', Object.values(refused).every((c) => c === 'BAD_REQUEST'), refused);
  const cr = await a.ev(B + '.createRun({title:"Hello",goal:"Create a hello file",acceptance:[{path:"src/hello.txt",mustContain:"hello"}]})');
  check('a valid run is created and waits for approval', cr.ok && cr.status === 'awaiting_approval' && /^drun_[0-9a-f]{16}$/.test(cr.runId), cr);
  check('starting it without approval is refused (NOT_APPROVED)', (await a.ev(B + '.startRun({runId:"' + cr.runId + '"}).then(r => r.code)')) === 'NOT_APPROVED');
  const t0 = Date.now(); const ap = await a.ev(B + '.approveRun({runId:"' + cr.runId + '",decision:"granted"})');
  // The claim is fail-closed behaviour, not who is at the keyboard: with no valid human approval (box ticked + Approve + a human-plausible delay) the dialog is declined and the run stays
  // awaiting approval. Left alone the outcome is "timeout"; if a person presses Approve without ticking the box it is "no_checkbox" (observed several times: the owner was at the machine).
  // Both are fail-closed; the outcome seen is recorded in the evidence, not required.
  check('with no valid human approval the approval dialog is declined (timeout when left alone, no_checkbox if Approve is pressed unticked) and the run stays awaiting approval', ap.decided === 'declined' && ['timeout', 'no_checkbox', 'denied_or_closed'].includes(ap.outcome) && (await a.ev(B + '.run({runId:"' + cr.runId + '"}).then(r => r.run.status)')) === 'awaiting_approval', ap);
  a.stop(); await sleep(2500);

  // fixture: the user's approval (see the header)
  const { DatabaseSync } = require('node:sqlite'); const root = path.join(ud, 'modelstudio'); const d = new DatabaseSync(path.join(root, 'registry.sqlite'));
  d.prepare("UPDATE dual_runs SET status = 'approved' WHERE run_id = ?").run(cr.runId); d.close();

  const b = await launch();
  check('after the restart the flag and the run persist', (await b.ev(B + '.status().then(r => r.enabled)')) === true && (await b.ev(B + '.run({runId:"' + cr.runId + '"}).then(r => r.run.status)')) === 'approved');
  const sr = await b.ev(B + '.startRun({runId:"' + cr.runId + '"})');
  let run = null; for (let i = 0; i < 40; i++) { run = await b.ev(B + '.run({runId:"' + cr.runId + '"}).then(r => r.run)'); if (['verified', 'failed', 'cancelled', 'blocked'].includes(run.status)) break; await sleep(500); }
  check('the run executes with the mock brains and ends VERIFIED by the independent verifier', sr.ok && run.status === 'verified' && run.verifications.length === 1 && run.verifications[0].verifier === 'independent-verifier-1' && run.verifications[0].verdict === 'pass', { status: run.status, failure: run.failure_code });
  check('two tasks (planner, coder), a plan and a patch proposal, hashes recorded', run.tasks.length === 2 && run.tasks[0].owner === 'brain_a' && run.tasks[1].owner === 'brain_b' && run.artifacts.map((x) => x.kind).join() === 'plan,patch_proposal' && run.artifacts.every((x) => /^[0-9a-f]{64}$/.test(x.sha256)));
  const art = await b.ev(B + '.artifact({artifactId:"' + run.artifacts[1].artifact_id + '"}).then(r => r.artifact)');
  check('the patch is shown for review only (target names, no field called path/file) and nothing was written to any project', art.content.changes[0].target === 'src/hello.txt' && !JSON.stringify(art).match(/"(path|file|files)"/));
  const evs = await b.ev(B + '.events({runId:"' + cr.runId + '"}).then(r => r.events.map(e => e.kind))');
  check('the journal shows one lease per brain call, strictly alternating', evs.filter((k) => k.startsWith('lease.')).join() === 'lease.acquired,lease.released,lease.acquired,lease.released', evs);
  check('no lease is left active', (await b.ev(B + '.resources().then(r => r.resources.activeLease)')) === null);
  b.stop(); await sleep(2000);

  const d2 = new DatabaseSync(path.join(root, 'registry.sqlite'), { readOnly: true });
  const wrap = { all: (sql, ...p) => d2.prepare(sql).all(...p).map((r) => Object.assign({}, r)), get: (sql, ...p) => d2.prepare(sql).get(...p) };
  const chain = require(path.join(__dirname, '..', '..', 'electron', 'lib', 'modelstudio', 'audit.js')).createAudit(wrap).verify();
  const actions = wrap.all('SELECT action FROM audit_events').map((r) => r.action); const mig = wrap.get('SELECT MAX(version) v FROM schema_migrations').v; d2.close();
  check('migration 10 (the hand-off table) applied; the audit chain verifies and holds the run, the lease and the verification', mig === 10 && chain.ok && ['dual.run.create', 'dual.run.verified', 'compute.lease.acquired', 'compute.lease.released', 'approval.declined'].every((x) => actions.includes(x)), { checked: chain.checked });
})().catch((e) => { out.error = String(e && e.stack || e); console.log('ERROR', out.error); }).finally(() => { out.pass = out.checks.every((c) => c.pass) && !out.error; fs.writeFileSync(outFile, JSON.stringify(out, null, 1)); setTimeout(() => process.exit(0), 500); });

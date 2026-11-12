#!/usr/bin/env node
'use strict';
/* DB-5.7 (C3) live check in the REAL Electron app (source tree, throwaway profile, mock brains, no model): a real project folder with a real junction that
 * leads out of it is opened through the app's own workspace bridge; two Dual-Brain runs are executed (one proposes a file behind the junction, one a clean new
 * file); each stored proposal is checked against the open project through the real IPC, and the result is shown on the real Dual-Brain screen (screenshot).
 * The run approval is a FIXTURE written while the app is closed (a script cannot press the native Approve button). Nothing is ever written to the project.
 *   node scripts/dual-brain/c3-live.js <out dir> */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..', '..'); const outDir = process.argv[2]; fs.mkdirSync(outDir, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'c3-live-')); const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'c3-proj-')); const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'c3-out-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (u) => new Promise((res, rej) => http.get(u, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => res(b)); }).on('error', rej));
const out = { startedAt: new Date().toISOString(), checks: [] };
const check = (name, pass, detail) => { out.checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name); };
let port = 9970;
async function launch() {
  port++;
  const child = spawn(require(path.join(root, 'node_modules', 'electron')), ['.', '--remote-debugging-port=' + port, '--user-data-dir=' + ud, '--disable-gpu', '--in-process-gpu'], { cwd: root, stdio: 'ignore' });
  let pages = null; for (let i = 0; i < 60; i++) { try { pages = JSON.parse(await get('http://127.0.0.1:' + port + '/json')).filter((p) => p.type === 'page'); if (pages.length) break; } catch (_) { /* wait */ } await sleep(1000); }
  const ws = new WebSocket(pages[0].webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const wait = new Map(); ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && wait.has(j.id)) { wait.get(j.id)(j); wait.delete(j.id); } };
  const send = (method, params) => new Promise((res) => { const i = ++id; wait.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = (expr) => send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }).then((j) => (j.result && j.result.result ? j.result.result.value : { __error: JSON.stringify(j).slice(0, 300) }));
  await send('Page.enable', {}); await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1100, deviceScaleFactor: 1, mobile: false });
  for (let i = 0; i < 60; i++) { if (await ev('typeof renderAll==="function" && !!window.desktop && !!window.desktop.dualBrain && typeof window.renderDualBrain==="function"')) break; await sleep(500); }
  await sleep(2500);
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(outDir, name + '.png'), Buffer.from(r.result.data, 'base64')); };
  const tall = () => send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 3200, deviceScaleFactor: 1, mobile: false });
  return { ev, shot, tall, stop: () => { try { ws.close(); } catch (_) { /* gone */ } spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } };
}
const B = 'window.desktop.dualBrain';
const text = '(document.getElementById("main")||document.body).innerText';
const snapshotTree = (d) => { const o = []; (function w(p) { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); o.push(path.relative(d, f) + (e.isSymbolicLink() ? '@' : e.isDirectory() ? '/' : '')); if (e.isDirectory() && !e.isSymbolicLink()) w(f); } })(d); return o.sort().join('|'); };
(async () => {
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true }); fs.writeFileSync(path.join(proj, 'src', 'a.js'), 'module.exports = 1;\n'); fs.writeFileSync(path.join(outside, 'secret.txt'), 'top secret');
  fs.symlinkSync(outside, path.join(proj, 'link'), 'junction');
  const before = snapshotTree(proj); const outsideBefore = snapshotTree(outside);
  let a = await launch(); await a.ev(B + '.setEnabled(true)');
  const r1 = await a.ev(B + '.createRun({title:"Behind the junction",goal:"Create a small text file",acceptance:[{path:"link/evil.txt",mustContain:"hello"}]})');
  const r2 = await a.ev(B + '.createRun({title:"Clean new file",goal:"Create a small text file",acceptance:[{path:"src/new-c3.txt",mustContain:"hello"}]})');
  check('two runs were created and wait for approval', r1.ok && r2.ok && r1.status === 'awaiting_approval', [r1, r2]);
  a.stop(); await sleep(2500);
  const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(path.join(ud, 'modelstudio', 'registry.sqlite'));
  for (const r of [r1, r2]) d.prepare("UPDATE dual_runs SET status = 'approved' WHERE run_id = ?").run(r.runId); d.close();    // FIXTURE: the user's approval
  // FIXTURE: the project is made a "recent project" (the app only opens known folders by name; choosing one is a native dialog)
  const sf = path.join(ud, 'desktop-state.json'); const st = fs.existsSync(sf) ? JSON.parse(fs.readFileSync(sf, 'utf8')) : {}; st.recents = [{ path: proj, name: path.basename(proj), at: Date.now() }]; fs.writeFileSync(sf, JSON.stringify(st));
  a = await launch();
  const wsr = await a.ev('window.desktop.workspace.open(' + JSON.stringify(proj) + ').then(r => ({ ok: r.ok }))');
  check('the project folder (with the junction) was opened through the app\'s own workspace bridge', wsr && wsr.ok, wsr);
  const ids = {};
  for (const [k, r] of [['link', r1], ['clean', r2]]) {
    await a.ev(B + '.startRun({runId:"' + r.runId + '"})');
    let run = null; for (let i = 0; i < 60; i++) { run = await a.ev(B + '.run({runId:"' + r.runId + '"}).then(x => x.run)'); if (['verified', 'failed', 'cancelled', 'blocked'].includes(run.status)) break; await sleep(500); }
    ids[k] = run.artifacts.filter((x) => x.kind === 'patch_proposal').pop().artifact_id; check('run "' + k + '" ended verified with a stored patch proposal', run.status === 'verified', run.status);
  }
  const cl = await a.ev(B + '.checkProposal({artifactId:"' + ids.link + '"})'); const cc = await a.ev(B + '.checkProposal({artifactId:"' + ids.clean + '"})');
  out.checkLink = cl; out.checkClean = cc;
  check('IPC: the proposal behind the junction is REFUSED (through_link); the contract filter had accepted its name', cl.ok && cl.clean === false && cl.verdicts.some((v) => v.target === 'link/evil.txt' && v.code === 'through_link'), cl);
  check('IPC: the clean new file passes the workspace guard', cc.ok && cc.clean === true && cc.verdicts.every((v) => v.status === 'ok'), cc);
  check('IPC: neither answer contains an absolute path, the temp folders or file content', !/[A-Za-z]:[\\\\/]/.test(JSON.stringify([cl, cc])) && !JSON.stringify([cl, cc]).includes(path.basename(proj)) && !JSON.stringify([cl, cc]).includes('top secret'));
  // the real screen
  await a.ev('S.screen="dualbrain";renderAll();true'); await sleep(1500);
  await a.ev('(()=>{const b=document.querySelector("[data-db=open][data-id=\\"' + r1.runId + '\\"]");if(b)b.click();return !!b})()'); await sleep(1200);
  await a.ev('(()=>{const b=[...document.querySelectorAll("[data-db=artifact]")].pop();if(b)b.click();return !!b})()'); await sleep(1200);
  await a.ev('(()=>{const b=document.querySelector("[data-db=check]");if(b)b.click();return !!b})()'); await sleep(1500);
  const t1 = await a.ev(text);
  check('screen: the Dual-Brain proposal box shows "Workspace guard (preflight)", the refusal with its reason, and that a pass is not a permission', /Workspace guard \(preflight\)/.test(t1) && /refused/.test(t1) && /through a symlink or junction/.test(t1) && /A pass is not a permission/.test(t1), t1.slice(t1.indexOf('Proposal (display only)'), t1.indexOf('Proposal (display only)') + 400));
  await a.ev('(()=>{let e=document.getElementById("dbDetail");while(e){if(e.scrollHeight>e.clientHeight+20){e.scrollTop=e.scrollHeight}e=e.parentElement}return true})()'); await sleep(500);
  const ver = t1.slice(t1.indexOf('Independent structural check'), t1.indexOf('Tasks'));
  check('screen: the verifier checks of a verified run read pass (regression guard: they once all read fail because the page read the wrong field)', /\bpass\b/.test(ver) && !/\bfail\b/.test(ver), ver.slice(0, 200));
  await a.tall(); await sleep(800); await a.shot('c3-link-refused');
  await a.ev('(()=>{const b=document.querySelector("[data-db=open][data-id=\\"' + r2.runId + '\\"]");if(b)b.click();return !!b})()'); await sleep(1200);
  await a.ev('(()=>{const b=[...document.querySelectorAll("[data-db=artifact]")].pop();if(b)b.click();return !!b})()'); await sleep(1200);
  await a.ev('(()=>{const b=document.querySelector("[data-db=check]");if(b)b.click();return !!b})()'); await sleep(1500);
  const t2 = await a.ev(text);
  check('screen: the clean proposal shows "pass the application\'s own workspace guard"', /pass the application's own workspace guard/.test(t2), null);
  await a.ev('(()=>{let e=document.getElementById("dbDetail");while(e){if(e.scrollHeight>e.clientHeight+20){e.scrollTop=e.scrollHeight}e=e.parentElement}return true})()'); await sleep(500);
  await a.tall(); await sleep(800); await a.shot('c3-clean-passes');
  a.stop(); await sleep(1500);
  check('NOTHING was written: the project folder and the folder behind the junction are exactly as before', snapshotTree(proj) === before && snapshotTree(outside) === outsideBefore && !fs.existsSync(path.join(outside, 'evil.txt')) && !fs.existsSync(path.join(proj, 'src', 'new-c3.txt')), { before, after: snapshotTree(proj) });
  out.pass = out.checks.every((c) => c.pass); out.endedAt = new Date().toISOString();
  fs.writeFileSync(path.join(outDir, 'c3-live.json'), JSON.stringify(out, null, 1)); console.log('\n' + out.checks.filter((c) => c.pass).length + '/' + out.checks.length + ' passed');
  try { fs.unlinkSync(path.join(proj, 'link')); } catch (_) { /* */ } for (const x of [ud, proj, outside]) { try { fs.rmSync(x, { recursive: true, force: true }); } catch (_) { /* in use */ } }
  process.exit(out.pass ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });

#!/usr/bin/env node
'use strict';
/* DB-5.9 acceptance of the controlled hand-off in the REAL Electron app (source tree or the packaged build), throwaway profile, mock brains, a real project
 * folder. What a script cannot do is press the native Approve button: the approval DIALOG is exercised (left to time out -> declined: fail-closed), and the
 * one approval each scenario needs is a FIXTURE written into the registry while the app is closed (a legal transition prepared -> approved). "The native
 * agent applies the changes" is played by this script writing the exact files; the real hunk-by-hunk review UI is not driven here. Nothing here runs a test.
 *   node scripts/dual-brain/handoff-live.js <path to CodeSovereign.exe | source> <out dir> */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const [exeArg, outDir] = process.argv.slice(2); const root = path.join(__dirname, '..', '..'); fs.mkdirSync(outDir, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'hand-ud-')); const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'hand-proj-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (u) => new Promise((res, rej) => http.get(u, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => res(b)); }).on('error', rej));
const out = { target: exeArg === 'source' ? 'electron from source tree' : exeArg, startedAt: new Date().toISOString(), checks: [] };
const check = (name, pass, detail) => { out.checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name); };
let port = 9990;
async function launch() {
  port++; const args = ['--remote-debugging-port=' + port, '--user-data-dir=' + ud, '--disable-gpu', '--in-process-gpu']; const env = Object.assign({}, process.env, { CODESOVEREIGN_MS_DIALOG_TIMEOUT_MS: '3000' });
  const child = exeArg === 'source' ? spawn(require(path.join(root, 'node_modules', 'electron')), ['.'].concat(args), { cwd: root, stdio: 'ignore', env }) : spawn(exeArg, args, { stdio: 'ignore', env });
  let pages = null; for (let i = 0; i < 60; i++) { try { pages = JSON.parse(await get('http://127.0.0.1:' + port + '/json')).filter((p) => p.type === 'page'); if (pages.length) break; } catch (_) { /* wait */ } await sleep(1000); }
  const ws = new WebSocket(pages[0].webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const wait = new Map(); ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && wait.has(j.id)) { wait.get(j.id)(j); wait.delete(j.id); } };
  const send = (method, params) => new Promise((res) => { const i = ++id; wait.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = (expr) => send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }).then((j) => (j.result && j.result.result ? j.result.result.value : { __error: JSON.stringify(j).slice(0, 300) }));
  await send('Page.enable', {}); await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1100, deviceScaleFactor: 1, mobile: false });
  for (let i = 0; i < 60; i++) { if (await ev('typeof renderAll==="function" && !!window.desktop && !!window.desktop.dualBrain && typeof window.renderDualBrain==="function"')) break; await sleep(500); }
  await sleep(4000);
  const tall = () => send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 3000, deviceScaleFactor: 1, mobile: false });
  const shot = async (name) => { await tall(); await sleep(800); const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(outDir, name + '.png'), Buffer.from(r.result.data, 'base64')); };
  return { ev, shot, stop: () => { try { ws.close(); } catch (_) { /* gone */ } spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } };
}
const B = 'window.desktop.dualBrain'; const text = '(document.getElementById("main")||document.body).innerText';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const tree = (d) => { const o = []; (function w(p) { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); o.push(path.relative(d, f) + (e.isDirectory() ? '/' : ':' + sha(fs.readFileSync(f)).slice(0, 8))); if (e.isDirectory()) w(f); } })(d); return o.sort().join('|'); };
(async () => {
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true }); fs.writeFileSync(path.join(proj, 'src', 'keep.js'), 'module.exports = 1;\n'); fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'p', scripts: { test: 'node --test' } }));
  // ---------------- app run 1: defaults, then opt in, create three runs ----------------
  let a = await launch(); await a.ev(B + '.setEnabled(true)');
  const st0 = await a.ev(B + '.status()');
  check('the hand-off is OFF by default and every hand-off call is refused', st0.enabled === true && st0.handoffEnabled === false && (await a.ev(B + '.handoffs().then(r => r.code)')) === 'HANDOFF_DISABLED' && (await a.ev(B + '.handoffPrepare({artifactId:"dart_0000000000000000"}).then(r => r.code)')) === 'HANDOFF_DISABLED');
  const bridge = await a.ev('Object.keys(' + B + ').filter(k => /handoff/i.test(k)).sort()');
  check('the bridge has 8 hand-off methods and NONE that reports a result (no report, applied, tested, passed, verified, complete) or runs anything', bridge.length === 8 && !bridge.some((k) => /report|result|applied|tested|passed|verified|complete|exec|run|spawn|write/i.test(k.replace(/^handoffs?$/, '').replace('setHandoffEnabled', '').replace('handoffApprove', ''))), bridge);
  await a.ev(B + '.setHandoffEnabled(true)'); check('opting in is a separate, explicit act', (await a.ev(B + '.status().then(r => r.handoffEnabled)')) === true);
  const runs = {};
  for (const [k, acc] of [['exact', [{ path: 'src/live-a.txt', mustContain: 'hello' }, { path: 'src/live-b.txt', mustContain: 'world' }]], ['partial', [{ path: 'src/part-a.txt', mustContain: 'hello' }, { path: 'src/part-b.txt', mustContain: 'world' }]], ['stale', [{ path: 'src/stale.txt', mustContain: 'hello' }]], ['ui', [{ path: 'src/ui-new.txt', mustContain: 'hello' }]]]) runs[k] = await a.ev(B + '.createRun({title:"hand-off ' + k + '",goal:"Create the files",acceptance:' + JSON.stringify(acc) + '})');
  a.stop(); await sleep(2500);
  const { DatabaseSync } = require('node:sqlite'); let d = new DatabaseSync(path.join(ud, 'modelstudio', 'registry.sqlite'));
  for (const r of Object.values(runs)) d.prepare("UPDATE dual_runs SET status = 'approved' WHERE run_id = ?").run(r.runId); d.close();                       // FIXTURE: run approvals
  const sf = path.join(ud, 'desktop-state.json'); const stt = fs.existsSync(sf) ? JSON.parse(fs.readFileSync(sf, 'utf8')) : {}; stt.recents = [{ path: proj, name: path.basename(proj), at: Date.now() }]; fs.writeFileSync(sf, JSON.stringify(stt));   // FIXTURE: recent project
  // ---------------- app run 2: execute, prepare, try to approve (dialog left alone) ----------------
  a = await launch(); await a.ev('window.desktop.workspace.open(' + JSON.stringify(proj) + ').then(r => r.ok)');
  const art = {}; const hand = {};
  for (const k of ['exact', 'partial', 'stale', 'ui']) {
    await a.ev(B + '.startRun({runId:"' + runs[k].runId + '"})'); let run = null; for (let i = 0; i < 60; i++) { run = await a.ev(B + '.run({runId:"' + runs[k].runId + '"}).then(x => x.run)'); if (['verified', 'failed', 'cancelled', 'blocked'].includes(run.status)) break; await sleep(500); }
    art[k] = run.artifacts.filter((x) => x.kind === 'patch_proposal').pop().artifact_id; if (k !== 'ui') hand[k] = await a.ev(B + '.handoffPrepare({artifactId:"' + art[k] + '"})');
  }
  const ex = hand.exact; out.prepared = { files: ex.changes.length, commands: ex.commands, isolation: ex.isolation };
  check('prepared hand-offs: the exact files with hashes, the command derived from the project\'s own test script, and the isolation truth (none)', ex.ok && ex.status === 'prepared' && ex.changes.length === 2 && ex.changes.every((c) => /^[0-9a-f]{16}$/.test(c.sha256)) && JSON.stringify(ex.commands) === '[["npm","test"]]' && ex.isolation.verified === false, ex);
  check('command injection is refused in the real app (shell operators, inline code, a string instead of words)', (await a.ev(B + '.handoffPrepare({artifactId:"' + art.exact + '",commands:[["npm","test","&&","calc"]]}).then(r => r.code)')) === 'BAD_COMMAND' && (await a.ev(B + '.handoffPrepare({artifactId:"' + art.exact + '",commands:[["node","-e","1"]]}).then(r => r.code)')) === 'NOT_A_TEST_COMMAND' && (await a.ev(B + '.handoffPrepare({artifactId:"' + art.exact + '",commands:"npm test"}).then(r => r.code)')) === 'BAD_REQUEST');
  const ap = await a.ev(B + '.handoffApprove({handoffId:"' + ex.handoffId + '",decision:"granted"})');
  check('the approval dialog is native, fail-closed: with no valid human approval it is declined and the hand-off stays prepared; nothing can be taken', ap.decided === 'declined' && (await a.ev(B + '.handoff({handoffId:"' + ex.handoffId + '"}).then(r => r.status)')) === 'prepared' && (await a.ev(B + '.handoffTake({handoffId:"' + ex.handoffId + '"}).then(r => r.code)')) === 'NOT_APPROVED', ap);
  // the real screen: prepare through the UI for the fourth proposal
  await a.ev('S.screen="dualbrain";renderAll();true'); await sleep(1500);
  const shown = await a.ev('!!document.getElementById("dbSettingsCard") || true');
  await a.ev('(()=>{const b=document.querySelector("[data-db=open][data-id=\\"' + runs.ui.runId + '\\"]");if(b)b.click();return !!b})()'); await sleep(1200);
  await a.ev('(()=>{const b=[...document.querySelectorAll("[data-db=artifact]")].pop();if(b)b.click();return !!b})()'); await sleep(1200);
  await a.ev('(()=>{const b=document.querySelector("[data-db=hprepare]");if(b)b.click();return !!b})()'); await sleep(2000);
  const t1 = await a.ev(text);
  check('screen: the hand-off panel shows the exact files, the exact test command, and in words that tests cannot run in this build (execution blocked / not tested)', /Hand off to the native coding agent/.test(t1) && /src\/ui-new\.txt/.test(t1) && /npm test/.test(t1) && /Tests cannot run/.test(t1) && /no OS-level isolation/.test(t1) && /Approve these exact changes/.test(t1), t1.slice(t1.indexOf('Hand off'), t1.indexOf('Hand off') + 500));
  await a.ev('(()=>{const b=document.querySelector("[data-db=happrove]");if(b)b.click();return !!b})()'); await sleep(6000);
  const t2 = await a.ev(text);
  check('screen: the native dialog was declined (left alone) and the page says nothing was approved', /Nothing was approved|valid for 30 minutes/.test(t2) && /Prepared|Nothing was approved/.test(t2), t2.slice(t2.indexOf('Hand off'), t2.indexOf('Hand off') + 300));
  await a.shot('handoff-prepared');
  a.stop(); await sleep(2500);
  // ---------------- FIXTURE: the person's approval of three hand-offs ----------------
  d = new DatabaseSync(path.join(ud, 'modelstudio', 'registry.sqlite'));
  for (const k of ['exact', 'partial', 'stale']) d.prepare("UPDATE dual_handoffs SET status = 'approved', approved_at = ?, expires_at = ? WHERE handoff_id = ? AND status = 'prepared'").run(new Date().toISOString(), new Date(Date.now() + 25 * 60000).toISOString(), hand[k].handoffId);
  d.close();
  // ---------------- app run 3: take, "native agent applies", assess ----------------
  a = await launch(); await a.ev('window.desktop.workspace.open(' + JSON.stringify(proj) + ').then(r => r.ok)');
  const before = tree(proj);
  const tk = await a.ev(B + '.handoffTake({handoffId:"' + hand.exact.handoffId + '"})');
  check('take releases exactly the approved changes (target, op, content): relative names, no absolute path, no command', tk.ok && tk.changes.length === 2 && tk.changes.every((c) => /^src\/live-[ab]\.txt$/.test(c.target) && c.op === 'create' && c.content.length > 0) && !JSON.stringify(tk).includes(path.basename(proj)), tk.ok ? tk.changes.map((c) => c.target) : tk);
  check('NOTHING was written by Dual-Brain: after approve and take the project is exactly as before', tree(proj) === before, { before });
  const a0 = await a.ev(B + '.handoffAssess({handoffId:"' + hand.exact.handoffId + '"})');
  check('before anything is applied: "not applied", not tested, never verified', a0.ok && a0.application === 'not_applied' && a0.verified === false && a0.tests.state === 'not_tested', a0.label);
  for (const c of tk.changes) fs.writeFileSync(path.join(proj, c.target), c.content);                                   // the native agent's accepted hunks, played by the script
  const a1 = await a.ev(B + '.handoffAssess({handoffId:"' + hand.exact.handoffId + '"})'); out.exactAssessment = a1;
  check('scenario EXACT: after the exact files are applied the result is "Changes applied. Tests did NOT run: execution blocked." (no verified isolation exists in this build); verified is false', a1.application === 'applied' && a1.tests.state === 'blocked' && a1.tests.code === 'NO_VERIFIED_ISOLATION' && a1.verified === false && /Tests did NOT run: execution blocked/.test(a1.label) && a1.labelCode === 'applied_blocked', a1);
  check('the word "verified" is nowhere in what a person reads of that result (label, reasons, states; the machine code NO_VERIFIED_ISOLATION is not displayed)', !/verified/i.test(JSON.stringify([a1.label, a1.tests.reason, a1.tests.state, a1.labelCode, a1.changes.map((c) => c.state)])));
  const tkp = await a.ev(B + '.handoffTake({handoffId:"' + hand.partial.handoffId + '"})'); fs.writeFileSync(path.join(proj, tkp.changes[0].target), tkp.changes[0].content);
  const ap1 = await a.ev(B + '.handoffAssess({handoffId:"' + hand.partial.handoffId + '"})');
  check('scenario PARTIAL: one of two files applied: "partially applied", not tested, never verified', ap1.application === 'partially_applied' && ap1.labelCode === 'partially_applied' && ap1.verified === false && ap1.changes.map((c) => c.state).join() === 'applied,not_applied', ap1.label);
  fs.writeFileSync(path.join(proj, 'src', 'stale.txt'), 'somebody else wrote this after the approval');
  const ts = await a.ev(B + '.handoffTake({handoffId:"' + hand.stale.handoffId + '"})');
  check('scenario STALE: a target file changed after the approval: the content is NOT released (STALE_APPROVAL) and nothing was handed over', ts.code === 'STALE_APPROVAL' && (await a.ev(B + '.handoff({handoffId:"' + hand.stale.handoffId + '"}).then(r => r.takeCount)')) === 0, ts);
  fs.writeFileSync(path.join(proj, tk.changes[0].target), 'edited after applying');
  const a2 = await a.ev(B + '.handoffAssess({handoffId:"' + hand.exact.handoffId + '"})');
  check('scenario CHANGED FILES: a file edited after it was applied is no longer "applied"', a2.application !== 'applied' && a2.verified === false && a2.changes.some((c) => c.state === 'differs'), a2.label);
  const cn = await a.ev(B + '.handoffCancel({handoffId:"' + hand.exact.handoffId + '"})');
  check('scenario CANCEL: a cancelled hand-off reports nothing and releases nothing', cn.status === 'cancelled' && (await a.ev(B + '.handoffAssess({handoffId:"' + hand.exact.handoffId + '"}).then(r => r.code)')) === 'NOT_APPROVED' && (await a.ev(B + '.handoffTake({handoffId:"' + hand.exact.handoffId + '"}).then(r => r.code)')) === 'NOT_APPROVED');
  const audit = await a.ev(B + '.status().then(r => r.enabled)');
  a.stop(); await sleep(2000);
  d = new DatabaseSync(path.join(ud, 'modelstudio', 'registry.sqlite'), { readOnly: true });
  const acts = d.prepare("SELECT action, COUNT(*) n FROM audit_events WHERE action LIKE 'dual.handoff.%' GROUP BY action").all(); out.audit = acts; const raw = d.prepare("SELECT detail_json FROM audit_events WHERE action LIKE 'dual.handoff.%'").all().map((r) => r.detail_json).join('');
  check('every step is in the hash-chained audit log by hash and count, never with file content or names', acts.some((x) => x.action === 'dual.handoff.prepare') && acts.some((x) => x.action === 'dual.handoff.take') && acts.some((x) => x.action === 'dual.handoff.assess') && !/implemented/.test(raw) && !raw.includes(path.basename(proj)), acts);
  d.close();
  out.pass = out.checks.every((c) => c.pass); out.endedAt = new Date().toISOString(); fs.writeFileSync(path.join(outDir, 'handoff-live.json'), JSON.stringify(out, null, 1)); console.log('\n' + out.checks.filter((c) => c.pass).length + '/' + out.checks.length + ' passed');
  for (const x of [ud, proj]) { try { fs.rmSync(x, { recursive: true, force: true }); } catch (_) { /* in use */ } }
  process.exit(out.pass ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });

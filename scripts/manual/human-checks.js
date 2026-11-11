#!/usr/bin/env node
'use strict';
/* Two checks that need a HUMAN at the screen. The script launches the packaged app (throwaway profile) and triggers the real native dialogs through the
 * app's own bridge; the person answers them. Nothing is clicked by the script. Afterwards it reads the evidence the app recorded.
 *   node scripts/manual/human-checks.js <CodeSovereign.exe> <out.json>
 * Check 1: a Dual-Brain run approval (native dialog: tick the checkbox, wait for Approve to enable, press Approve).
 * Check 2: Model Studio dataset import "pick a folder" (native folder picker: choose any folder that holds a few text/code files, or Cancel). */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const [exe, outFile] = process.argv.slice(2);
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'human-chk-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (u) => new Promise((res, rej) => http.get(u, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => res(b)); }).on('error', rej));
const out = { startedAt: new Date().toISOString(), checks: [] };
const note = (m) => console.log(m);
async function launch() {
  const port = 9800;
  const child = spawn(exe, ['--remote-debugging-port=' + port, '--user-data-dir=' + ud], { stdio: 'ignore' });
  let pages = null; for (let i = 0; i < 60; i++) { try { pages = JSON.parse(await get('http://127.0.0.1:' + port + '/json')).filter((p) => p.type === 'page'); if (pages.length) break; } catch (_) {} await sleep(1000); }
  const ws = new WebSocket(pages[0].webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const wait = new Map(); ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && wait.has(j.id)) { wait.get(j.id)(j); wait.delete(j.id); } };
  const ev = (expr) => new Promise((res) => { const i = ++id; wait.set(i, res); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); }).then((j) => (j.result && j.result.result ? j.result.result.value : { __error: JSON.stringify(j).slice(0, 200) }));
  await sleep(3500);
  return { ev, stop: () => { try { ws.close(); } catch (_) {} spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } };
}
(async () => {
  const a = await launch();
  await a.ev('window.desktop.modelStudio.setEnabled(true)'); await a.ev('window.desktop.dualBrain.setEnabled(true)');
  // ---- check 1: the run approval ----
  const cr = await a.ev('window.desktop.dualBrain.createRun({title:"Human approval check",goal:"Create a hello file",acceptance:[{path:"src/hello.txt",mustContain:"hello"}]})');
  note('\n>>> CHECK 1: a native dialog "Approve ..." is about to appear. Tick the checkbox, wait a moment, press Approve. (Or press Cancel/close to test the refusal.) You have 2 minutes.');
  const t0 = Date.now();
  const ap = await a.ev('window.desktop.dualBrain.approveRun({runId:"' + cr.runId + '",decision:"granted"})');
  out.checks.push({ name: 'run approval dialog', result: ap, waitedMs: Date.now() - t0 });
  note('    result: ' + JSON.stringify(ap));
  if (ap.decided === 'granted') {
    await a.ev('window.desktop.dualBrain.startRun({runId:"' + cr.runId + '"})');
    let run = null; for (let i = 0; i < 40; i++) { run = await a.ev('window.desktop.dualBrain.run({runId:"' + cr.runId + '"}).then(r => r.run)'); if (['verified', 'failed', 'cancelled', 'blocked'].includes(run.status)) break; await sleep(500); }
    out.checks.push({ name: 'run executed after the human approval', status: run.status, verifier: run.verifications[0] && run.verifications[0].verifier });
    note('    the approved run then ended: ' + run.status);
  }
  // ---- check 2: the native folder picker ----
  note('\n>>> CHECK 2: the native FOLDER PICKER is about to appear. Choose a folder with a few text or code files (or Cancel).');
  const t1 = Date.now();
  const pk = await a.ev('window.desktop.modelStudio.datasetPickSource()');
  out.checks.push({ name: 'native folder picker', result: pk, waitedMs: Date.now() - t1 });
  note('    result (what the page receives): ' + JSON.stringify(pk));
  const srcs = await a.ev('window.desktop.modelStudio.datasetSources()');
  out.pageSawSources = srcs;
  out.pageSawAPath = /[A-Za-z]:\\|\/Users\/|\/home\//.test(JSON.stringify([pk, srcs]).replace(/\\\\/g, '\\'));
  a.stop(); await sleep(2000);
  // ---- evidence recorded by the app ----
  const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(path.join(ud, 'modelstudio', 'registry.sqlite'), { readOnly: true });
  out.approvalDecisions = d.prepare('SELECT decision, source, outcome, elapsed_ms, response, checkbox, scopes FROM approval_decisions ORDER BY decision_id').all().map((r) => Object.assign({}, r));
  out.audit = d.prepare("SELECT action FROM audit_events WHERE action LIKE 'approval.%' OR action LIKE 'dual.run.%' OR action LIKE 'dataset.source.%' ORDER BY rowid").all().map((r) => r.action);
  d.close();
  note('\nEvidence recorded by the app: ' + JSON.stringify(out.approvalDecisions));
  note('The page received a filesystem path anywhere: ' + out.pageSawAPath);
})().catch((e) => { out.error = String(e && e.stack || e); console.log('ERROR', out.error); }).finally(() => { fs.writeFileSync(outFile, JSON.stringify(out, null, 1)); setTimeout(() => process.exit(0), 500); });

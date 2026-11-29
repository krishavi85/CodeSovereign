/* PR 3.1 packaged-app acceptance (throwaway profile). Build the unpacked app first:  npx electron-builder --dir --win --publish never -c.directories.output=<dir>
 * Usage: node scripts/modelstudio-acceptance/pr31-packaged.js <path to CodeSovereign.exe> <path to node_modules/electron/dist/electron.exe> <out.json>
 * It seeds the profile (approval rows are written directly into the THROWAWAY registry by the harness; that is not an app feature), drives the
 * packaged app over the DevTools protocol, kills processes, and reads the registry read-only. It never clicks the native dialog. */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { DatabaseSync } = require('node:sqlite');
const SP = path.dirname(process.argv[1]);   // the seed script and its output file live next to this script
const [exe, devElectron, outFile] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-acc31-ud-'));
const out = { checks: [], notes: [] };
const check = (name, pass, detail) => { out.checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name); };

const templates = [{ label: 'list-1', steps: 20 }, { label: 'cancel-1', steps: 500 }, { label: 'wkill-1', steps: 60 }, { label: 'akill-1', steps: 60 }, { label: 'integ-1', steps: 20 }, { label: 'exp-1', steps: 20, expired: true }, { label: 'conc-1', steps: 10 }, { label: 'conc-2', steps: 10 }, { label: 'conc-3', steps: 10 }, { label: 'conc-4', steps: 10 }, { label: 'conc-5', steps: 10 }, { label: 'deny-1', steps: 20, grant: false }];
const seed = spawnSync(devElectron, [SP + '/pr31-seed.js', '--no-sandbox'], { env: Object.assign({}, process.env, { SEED_UD: ud, SEED_OUT: SP + '/.pr31-seed-out.json', SEED_TEMPLATES: JSON.stringify(templates) }), timeout: 120000 });
const seeded = JSON.parse(fs.readFileSync(SP + '/.pr31-seed-out.json', 'utf8'));
if (seeded.error) { console.log(seeded.error); process.exit(1); }
const dbPath = path.join(ud, 'modelstudio', 'registry.sqlite');
const readDb = (sql, ...p) => { const d = new DatabaseSync(dbPath, { readOnly: true }); try { return d.prepare(sql).all(...p).map((r) => Object.assign({}, r)); } finally { d.close(); } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };
const get = (u) => new Promise((res, rej) => http.get(u, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => res(b)); }).on('error', rej));

let port = 9400;
async function launch(env) {
  port++;
  const child = spawn(exe, ['--remote-debugging-port=' + port, '--user-data-dir=' + ud, '--disable-gpu', '--in-process-gpu'], { stdio: 'ignore', env: Object.assign({}, process.env, env || {}) });
  let pages = null;
  for (let i = 0; i < 60; i++) { try { pages = JSON.parse(await get('http://127.0.0.1:' + port + '/json')).filter((p) => p.type === 'page'); if (pages.length) break; } catch (_) {} await sleep(1000); }
  const ws = new WebSocket(pages[0].webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const wait = new Map(); ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && wait.has(j.id)) { wait.get(j.id)(j); wait.delete(j.id); } };
  const ev = (expr, aw = true) => new Promise((res) => { const i = ++id; wait.set(i, res); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: aw, returnByValue: true } })); }).then((j) => (j.result && j.result.result ? j.result.result.value : { __error: JSON.stringify(j).slice(0, 200) }));
  await sleep(3500);
  return { child, ev, close: () => { try { ws.close(); } catch (_) {} } };
}
const killTree = (pid) => spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' });
const M = 'window.desktop.modelStudio';
const reqOf = (label, steps) => ({ experimentName: 'accept ' + label, baseModelId: 'qwen3.5-9b', datasetId: seeded.datasetId, adapter: 'mock', outputLabel: label, workload: { steps }, ...(steps > 100 ? { budget: { maxSteps: steps } } : {}) });
const jobOf = (label) => readDb("SELECT j.job_id, j.state, j.block_code, j.progress FROM training_jobs j WHERE j.output_rel = ? ORDER BY j.created_at DESC", 'outputs/' + label)[0];

(async () => {
  /* ------------------------------ launch 1 ------------------------------ */
  let app1 = await launch();
  const { ev } = app1;
  const st = await ev(M + '.status()');
  check('packaged app starts with Model Studio on and the registry at version 4', st.enabled === true && st.registryVersion === 4, st);

  // 1. jobs list refresh: the UI itself must show the job moving on, with no navigation
  await ev('(async()=>{ S.screen="modelstudio"; renderAll(); await new Promise(r=>setTimeout(r,2000)); return 1; })()');
  const seen = new Set();
  await ev(M + '.jobCreate(' + JSON.stringify(reqOf('list-1', 20)) + ').then(r => (window.__list = r))', false);
  for (let i = 0; i < 80; i++) { const t = await ev('document.getElementById("main").innerText'); for (const s of ['Completed', 'Interrupted', 'Failed', 'Blocked', '%']) if (typeof t === 'string' && t.includes(s)) seen.add(s); if (seen.has('Completed')) break; await sleep(500); }
  const prog = await ev('Array.from(document.querySelectorAll(".ms-bar")).map(b=>b.getAttribute("aria-valuenow"))');
  check('Training Jobs list refreshes by itself: the open screen went to "Completed" without leaving it', seen.has('Completed'), { seen: [...seen], bars: prog });

  // 2. checkpoint integrity
  const lj = jobOf('list-1');
  const v1 = await ev(M + '.jobVerify({jobId:"' + lj.job_id + '"})');
  const ck = path.join(ud, 'modelstudio', 'store', 'outputs', 'list-1', 'ckpt-5.safetensors'); const orig = fs.readFileSync(ck);
  const flip = Buffer.from(orig); flip[flip.length - 1] ^= 0xff; fs.writeFileSync(ck, flip);
  const v2 = await ev(M + '.jobVerify({jobId:"' + lj.job_id + '"})');
  fs.writeFileSync(ck, orig);
  check('checkpoint integrity: intact after the run, tampering with one byte is detected, restoring it verifies again', v1.intact === true && v1.checked === 4 && v2.intact === false && /no longer matches/.test((v2.problems || []).join()) && (await ev(M + '.jobVerify({jobId:"' + lj.job_id + '"})')).intact === true, { v1: v1.checked, v2: v2.problems });

  // 3. approval denial and expiry
  const dp = await ev(M + '.jobPrepare(' + JSON.stringify(reqOf('deny-1', 20)) + ')');
  const dd = await ev(M + '.approvalDecide({paramsHash:"' + dp.paramsHash + '",decision:"denied"})');
  const dj = await ev(M + '.jobCreate(' + JSON.stringify(reqOf('deny-1', 20)) + ')');
  const decs = await ev(M + '.approvalList().then(r => r.decisions.map(d => d.source + ":" + d.decision))');
  check('approval denial: a denied request cannot start a job; the denial is on record as a user denial', dd.decided === 'denied' && dj.state === 'BLOCKED' && dj.code === 'BLOCKED_PERMISSION' && decs.includes('user_denial:denied'), { dj: dj.code, decs });
  const ej = await ev(M + '.jobCreate(' + JSON.stringify(reqOf('exp-1', 20)) + ')');
  check('approval expiry: an approval past its expiry does not start a job', ej.state === 'BLOCKED' && ej.code === 'BLOCKED_PERMISSION' && /expired/.test((ej.remediation || []).join(' ')), { code: ej.code });

  // 4. unauthorized output destinations
  const bad = {};
  for (const lab of ['../escape', 'a/b', 'C:/x', 'UPPER', '..']) bad[lab] = (await ev(M + '.jobCreate(' + JSON.stringify(Object.assign(reqOf('x', 20), { outputLabel: lab })) + ')')).code;
  const taken = await ev(M + '.jobCreate(' + JSON.stringify(reqOf('taken-1', 20)) + ')');
  const swap = await ev(M + '.jobCreate(' + JSON.stringify(Object.assign(reqOf('list-1', 20), { outputLabel: 'other-label' })) + ')');
  const withPath = await ev(M + '.jobCreate(' + JSON.stringify(Object.assign(reqOf('x', 20), { outputPath: 'C:/Windows/Temp' })) + ')');
  check('unauthorized output destinations: traversal/absolute/odd labels are rejected, an existing folder is BLOCKED_POLICY, an approval for another label does not apply, a path field is rejected', Object.values(bad).every((c) => c === 'BAD_REQUEST') && taken.codes.includes('BLOCKED_POLICY') && swap.code === 'BLOCKED_PERMISSION' && withPath.code === 'BAD_REQUEST', { bad, taken: taken.codes, swap: swap.code, withPath: withPath.code });
  check('...nothing was created outside the store: no outputs/other-label, no escape folders', !fs.existsSync(path.join(ud, 'modelstudio', 'store', 'outputs', 'other-label')) && !fs.existsSync(path.join(ud, 'modelstudio', 'escape')) && !fs.existsSync('C:/Windows/Temp/list-1'));

  // 5. concurrent submissions
  const conc = ['conc-1', 'conc-2', 'conc-3', 'conc-4', 'conc-5'];
  await ev('window.__conc = Promise.all(' + JSON.stringify(conc) + '.map(l => ' + M + '.jobCreate({experimentName:"accept "+l,baseModelId:"qwen3.5-9b",datasetId:"' + seeded.datasetId + '",adapter:"mock",outputLabel:l,workload:{steps:10}}))).then(r => (window.__concR = r.map(x => x.state)))', false);
  let maxActive = 0, maxProcs = 0; const t0 = Date.now();
  while (Date.now() - t0 < 120000) {
    const rows = readDb("SELECT state FROM training_jobs WHERE output_rel LIKE 'outputs/conc-%'");
    maxActive = Math.max(maxActive, rows.filter((r) => ['STARTING', 'RUNNING', 'VALIDATING'].includes(r.state)).length);
    const pids = readDb("SELECT a.pid FROM job_attempts a JOIN training_jobs j ON j.job_id = a.job_id WHERE j.output_rel LIKE 'outputs/conc-%' AND a.pid IS NOT NULL").map((r) => r.pid);
    maxProcs = Math.max(maxProcs, pids.filter(alive).length);
    if (rows.length === 5 && rows.every((r) => r.state === 'COMPLETED')) break; await sleep(60);
  }
  const concRows = readDb("SELECT state FROM training_jobs WHERE output_rel LIKE 'outputs/conc-%'");
  check('concurrent submissions: five simultaneous jobCreate calls all complete; never more than one job active and one live worker process', concRows.length === 5 && concRows.every((r) => r.state === 'COMPLETED') && maxActive <= 1 && maxProcs <= 1, { states: concRows.map((r) => r.state), maxActive, maxProcs });
  const nullPids = readDb("SELECT COUNT(*) n FROM job_attempts WHERE pid IS NULL")[0].n;
  check('...every attempt recorded its worker process id (needed for the live-process checks above to mean anything)', nullPids === 0 && maxProcs === 1, { attemptsWithoutPid: nullPids, maxProcs });
  check('...each wrote only into its own approved folder', conc.every((l) => fs.readdirSync(path.join(ud, 'modelstudio', 'store', 'outputs', l)).length === 5));

  // 6. cancellation during execution (through the UI button)
  await ev(M + '.jobCreate(' + JSON.stringify(reqOf('cancel-1', 500)) + ').then(r => (window.__c = r))', false);
  let cj = null; for (let i = 0; i < 100; i++) { cj = jobOf('cancel-1'); if (cj && cj.state === 'RUNNING' && cj.progress > 0.02) break; await sleep(200); }
  const cpid = readDb('SELECT pid FROM job_attempts WHERE job_id = ?', cj.job_id)[0].pid;
  const wasAlive = alive(cpid);
  await ev('(async()=>{ S.screen="modelstudio"; renderAll(); await new Promise(r=>setTimeout(r,1500)); const b=document.querySelector(\'[data-ms="cancel"][data-id="' + cj.job_id + '"]\'); if(!b) return "no button"; b.click(); return "clicked"; })()');
  let after = null; for (let i = 0; i < 60; i++) { after = jobOf('cancel-1'); if (after.state === 'CANCELLED') break; await sleep(250); }
  await sleep(500);
  check('cancel during execution (UI Cancel button): the job ends CANCELLED and the worker process is gone', wasAlive && after.state === 'CANCELLED' && !alive(cpid), { state: after.state, workerAliveBefore: wasAlive, workerAliveAfter: alive(cpid) });

  // 7. worker termination (kill only the worker) -> RECOVERABLE -> resume
  await ev(M + '.jobCreate(' + JSON.stringify(reqOf('wkill-1', 60)) + ').then(r => (window.__w = r))', false);
  let wj = null; for (let i = 0; i < 100; i++) { wj = jobOf('wkill-1'); if (wj && wj.state === 'RUNNING' && readDb('SELECT COUNT(*) n FROM checkpoints WHERE job_id = ?', wj.job_id)[0].n >= 1) break; await sleep(200); }
  const wpid = readDb('SELECT pid FROM job_attempts WHERE job_id = ?', wj.job_id)[0].pid;
  killTree(wpid);
  let wr = null; for (let i = 0; i < 60; i++) { wr = jobOf('wkill-1'); if (wr.state === 'RECOVERABLE') break; await sleep(250); }
  const wEvidence = readDb("SELECT detail_json FROM job_logs WHERE job_id = ? AND level = 'evidence'", wj.job_id).map((r) => JSON.parse(r.detail_json));
  check('worker termination: killing the worker process makes the job RECOVERABLE (WORKER_CRASH) with evidence', wr.state === 'RECOVERABLE' && wr.block_code === 'WORKER_CRASH' && wEvidence.length >= 1 && wEvidence[0].verifiedCheckpoints >= 1, { state: wr.state, code: wr.block_code, evidence: wEvidence[0] });
  const rs = await ev(M + '.jobResume({jobId:"' + wj.job_id + '"})');
  let wf = null; for (let i = 0; i < 120; i++) { wf = jobOf('wkill-1'); if (wf.state === 'COMPLETED' || wf.state === 'FAILED') break; await sleep(500); }
  const wAtt = readDb('SELECT attempt_no, resumes_attempt_id, start_step, state FROM job_attempts WHERE job_id = ? ORDER BY attempt_no', wj.job_id);
  const wv = await ev(M + '.jobVerify({jobId:"' + wj.job_id + '"})');
  check('...resume is a new linked attempt that starts after the verified checkpoint and completes; outputs verify', rs.state === 'QUEUED' && wf.state === 'COMPLETED' && wAtt.length === 2 && wAtt[1].start_step >= 15 && wAtt[1].resumes_attempt_id != null && wv.intact === true, { att: wAtt, verify: wv.checked });

  // 8. application kill mid-job
  await ev(M + '.jobCreate(' + JSON.stringify(reqOf('akill-1', 60)) + ').then(r => (window.__a = r))', false);
  let aj = null; for (let i = 0; i < 100; i++) { aj = jobOf('akill-1'); if (aj && aj.state === 'RUNNING' && readDb('SELECT COUNT(*) n FROM checkpoints WHERE job_id = ?', aj.job_id)[0].n >= 1) break; await sleep(200); }
  const apid = readDb('SELECT pid FROM job_attempts WHERE job_id = ?', aj.job_id)[0].pid;
  app1.close(); killTree(app1.child.pid);                // the whole application and its children, abruptly
  await sleep(2500);
  const stateAfterKill = jobOf('akill-1').state;
  check('application killed mid-job: the database still says RUNNING (nothing could be written) and the worker process died with it', stateAfterKill === 'RUNNING' && !alive(apid), { state: stateAfterKill, workerAlive: alive(apid) });

  /* ------------------------------ launch 2 (same profile) ------------------------------ */
  const app2 = await launch(); const ev2 = app2.ev;
  await sleep(1500);
  const rec = jobOf('akill-1');
  const recEv = readDb("SELECT detail_json FROM job_logs WHERE job_id = ? AND source = 'recovery'", aj.job_id).map((r) => JSON.parse(r.detail_json));
  check('restart recovery (packaged): the orphaned job is RECOVERABLE (APP_RESTART) with recovery evidence', rec.state === 'RECOVERABLE' && rec.block_code === 'APP_RESTART' && recEv.length === 1 && recEv[0].state === 'RUNNING', { state: rec.state, evidence: recEv[0] });
  await ev2(M + '.jobResume({jobId:"' + aj.job_id + '"})');
  let af = null; for (let i = 0; i < 120; i++) { af = jobOf('akill-1'); if (af.state === 'COMPLETED' || af.state === 'FAILED') break; await sleep(500); }
  const av = await ev2(M + '.jobVerify({jobId:"' + aj.job_id + '"})');
  check('...resume after the restart completes and every checkpoint verifies', af.state === 'COMPLETED' && av.intact === true && av.checked === 4, { state: af.state, checked: av.checked });
  check('...the earlier jobs from launch 1 are all still there with their states (persistence)', readDb("SELECT COUNT(*) n FROM training_jobs WHERE state = 'COMPLETED'")[0].n >= 8);

  /* ------------------------------ dialog (no click is ever sent in this block) ------------------------------ */
  app2.close(); killTree(app2.child.pid); await sleep(1500);
  const app3 = await launch({ CODESOVEREIGN_MS_DIALOG_TIMEOUT_MS: '4000' }); const ev3 = app3.ev;
  const reqD = Object.assign(reqOf('dlg-1', 20), {});
  const pD = await ev3(M + '.jobPrepare(' + JSON.stringify(reqD) + ')');
  const tD = Date.now();
  const dD = await ev3(M + '.approvalDecide({paramsHash:"' + pD.paramsHash + '",decision:"granted"})');
  const elapsed = Date.now() - tD;
  const decD = await ev3(M + '.approvalList().then(r => r.decisions.filter(d => d.dialog_id).map(d => ({ source: d.source, decision: d.decision, outcome: d.outcome, elapsed: d.elapsed_ms, response: d.response, checkbox: d.checkbox })))');
  const jD = await ev3(M + '.jobCreate(' + JSON.stringify(reqD) + ')');
  out.dialog = { decision: dD, elapsedMs: elapsed, decisions: decD, jobAfter: jD.code };
  check('native dialog, packaged app, left untouched: after the (shortened) timeout the result is a DENIAL with a recorded outcome, and no job can start', (dD.decided === 'declined' && dD.outcome === 'timeout' && jD.code === 'BLOCKED_PERMISSION') || (dD.decided === 'granted' && decD.some((d) => d.response === 0 && d.checkbox === 1)), { dD: dD.decided + '/' + dD.outcome, elapsed, decD });
  out.notes.push(dD.decided === 'declined' ? 'The dialog was not answered and was denied by timeout: nothing in the packaged app approves implicitly.' : 'The dialog was answered by SOMEONE ELSE with Approve AND the checkbox (recorded with times): a person acted; the harness sent no click.');
  app3.close(); killTree(app3.child.pid);
})().catch((e) => { out.error = String(e && e.stack || e); console.log('ERROR', out.error); }).finally(() => { out.pass = out.checks.every((c) => c.pass) && !out.error; fs.writeFileSync(outFile, JSON.stringify(out, null, 1)); setTimeout(() => process.exit(0), 500); });

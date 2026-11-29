'use strict';
/*
 * acceptance-builder-ws.js - builder integration slice S2 in a REAL desktop workspace.
 *
 * `electron . --acceptance-builder-ws` opens a throwaway folder as a real workspace (so the builder has disk, npm and the observer, as in a user's session),
 * turns on the Plan proposal flag (the native confirmation is answered by this harness), asks the real SovereignMind + real Ollama model for a plan in the real page,
 * checks that showing it changes nothing on disk, clicks "Run this plan", and then compares what the page reported with what is actually on disk and what an
 * independent `npm test` says. It never touches the user's own projects. The run uses npm and may use the network (the builder's normal behaviour in a desktop workspace).
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const cp = require('child_process');
const net = require('net');
const workspace = require('./lib/workspace');
const trust = require('./lib/trust');
const store = require('./lib/store');

const RENDERER = path.join(__dirname, '..', 'dist', 'index.html');
const MODEL = process.env.CS_SOV_MODEL || 'qwen2.5:7b-instruct';
const OLLAMA = process.env.CS_SOV_OLLAMA || 'http://127.0.0.1:11434';
const REQUEST = process.env.CS_WS_REQUEST || 'A small notes app with tags: a Node.js HTTP server with a JSON API, an in-memory store, a simple HTML page and tests.';
const steps = [];
const rec = (name, ok, detail) => { steps.push({ name, ok: !!ok, detail }); console.log('[acceptance-builder-ws] ' + (ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  -> ' + detail : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
function listFiles(root) {
  const out = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === 'node_modules' || e.name === '.git') continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(path.relative(root, p).replace(/\\/g, '/') + ':' + fs.statSync(p).size); } })(root);
  return out.sort();
}

async function run() {
  const userData = app.getPath('userData');
  const mindHome = path.join(userData, 'agents', 'sovereignmind');
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cs-ws-s2-')));
  const evidence = { when: new Date().toISOString(), electron: process.versions.electron, model: MODEL, request: REQUEST, steps };
  let win = null;
  const finish = async () => {
    const pass = steps.length > 0 && steps.every((s) => s.ok);
    try { await win.webContents.executeJavaScript("window.desktop.sovereign.stop('sovereignmind').then(function(){return 1})").catch(() => 0); } catch (_) { /* */ }
    try { await win.webContents.executeJavaScript("window.desktop.sovereign.stop('sovereignclaw').then(function(){return 1})").catch(() => 0); } catch (_) { /* */ }
    try { const out = process.env.CS_BWS_EVIDENCE || path.join(__dirname, '..', 'docs', 'evidence', 'app', 'builder-ws-acceptance.json'); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(evidence, null, 2)); } catch (_) { /* */ }
    console.log('[acceptance-builder-ws] ' + (pass ? 'PASS' : 'FAIL') + ' (' + steps.filter((s) => s.ok).length + '/' + steps.length + ')');
    for (const w of BrowserWindow.getAllWindows()) { try { w.destroy(); } catch (_) { /* */ } }
    await sleep(500);
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) { /* */ }
    console.log('[acceptance-builder-ws] workspace kept for inspection: ' + ws);
    app.exit(pass ? 0 : 1);
  };
  try {
    const tags = await fetch(OLLAMA + '/api/tags').then((r) => r.json()).catch(() => null);
    if (!tags || !(tags.models || []).some((m) => m.name === MODEL)) { console.log('[acceptance-builder-ws] Ollama or model ' + MODEL + ' not available; nothing was run.'); app.exit(2); return; }
    global.__sovPorts.sovereignmind = await freePort(); global.__sovPorts.sovereignclaw = await freePort();
    fs.mkdirSync(mindHome, { recursive: true });
    fs.writeFileSync(path.join(mindHome, 'config.json'), JSON.stringify({ model: MODEL, ollamaUrl: OLLAMA }));
    fs.writeFileSync(path.join(ws, 'README.md'), '# Notes\n\nA new project.\n');

    win = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const consoleErrors = [];
    win.webContents.on('console-message', (_e, level, message) => { if (level >= 2) consoleErrors.push(String(message).slice(0, 300)); });
    const canonical = workspace.setRoot(ws);
    store.addRecent({ path: canonical, name: path.basename(canonical), at: Date.now() });
    trust.grant(canonical);
    trust.audit({ kind: 'acceptance-builder-ws', cwd: canonical });
    await win.loadFile(RENDERER); await sleep(2000);
    await win.webContents.executeJavaScript('window.openProject(' + JSON.stringify(canonical) + '); true');
    const js = (e) => win.webContents.executeJavaScript(e);
    let hasWs = false; for (let i = 0; i < 80 && !hasWs; i++) { hasWs = await js('!!(window.Engine && Engine.FS.__hasWorkspace && Engine.FS.__hasWorkspace())').catch(() => false); if (!hasWs) await sleep(250); }
    rec('the throwaway folder is open as a REAL desktop workspace (disk-backed, not the in-memory preview)', hasWs === true, canonical);
    if (!hasWs) throw new Error('workspace did not load');

    const call = async (expr) => JSON.parse(await js('(async function(){ try { var r = await (' + expr + '); return JSON.stringify(r); } catch (e) { return JSON.stringify({ thrown: String(e && e.message || e) }); } })()'));
    global.__sovUi = { pickFolder: async () => null, confirm: async () => true };
    await call('window.desktop.sovereign.setEnabled(true)');
    const st = await call("window.desktop.sovereign.start('sovereignmind')");
    rec('SovereignMind starts against the real model', st.ok && st.agent.state === 'running', st.error);
    const on = await call("window.desktop.builder.setFlag('mindPlan', true)");
    rec('the Plan proposal flag is turned on (native confirmation answered by the harness)', on.ok && on.flags.mindPlan === true && on.flags.mindBrief === false, on.error);

    const onMem = await call("window.desktop.builder.setFlag('mindMemory', true)");
    rec('the Memory write-back flag is turned on (native confirmation answered by the harness)', onMem.ok && onMem.flags.mindMemory === true && onMem.flags.mindPlan === true, onMem.error);

    // the page reads the flags when it loads: reload it (as a person would after changing Settings elsewhere) and reopen the same workspace
    await win.loadFile(RENDERER); await sleep(2000);
    await js('window.openProject(' + JSON.stringify(canonical) + '); true');
    hasWs = false; for (let i = 0; i < 80 && !hasWs; i++) { hasWs = await js('!!(window.Engine && Engine.FS.__hasWorkspace && Engine.FS.__hasWorkspace())').catch(() => false); if (!hasWs) await sleep(250); }
    await js("window.S.screen = 'welcome'; window.renderAll(); 1"); await sleep(1500);
    evidence.welcomeHasButton = await js("!!document.getElementById('bldPlanBtn')");
    // diagnostics only: record every orchestrator run the page makes (who passed what), so an unexpected extra run would be visible in the evidence
    await js("(function(){ window.__runLog = []; var O = Engine.Orchestrator, w = O.run; O.run = function (o) { try { window.__runLog.push({ at: Date.now(), tasks: ((o && o.tasks) || []).map(function (t) { return t.id + ':' + t.agent; }).slice(0, 12), ctxKeys: Object.keys((o && o.ctx) || {}), ctxEntities: ((o && o.ctx && o.ctx.spec && o.ctx.spec.entities) || []).map(function (e) { return e.name; }) }); } catch (_) {} return w.apply(this, arguments); }; return 1; })()");
    const before = listFiles(ws);
    // ask (up to 3 attempts: a 7B model sometimes returns nothing usable)
    let panel = '', attempts = 0;
    while (attempts < 3 && !/Proposed plan \(model-generated\)/.test(panel)) {
      attempts++;
      const clicked = await js("(function(){ var ta = document.getElementById('welcomePrompt'); var b = document.getElementById('bldPlanBtn'); if (!ta || !b) return 'missing'; ta.value = " + JSON.stringify(REQUEST) + "; b.click(); return 'clicked'; })()");
      if (clicked !== 'clicked') { await js("window.S.screen = 'welcome'; window.renderAll(); 1"); await sleep(1500); continue; }
      await sleep(800);
      for (let i = 0; i < 400; i++) { panel = await js("(document.getElementById('bldPlan')||{innerText:''}).innerText"); if (/Proposed plan \(model-generated\)|Generating works as usual/.test(panel)) break; await sleep(500); }
    }
    const afterPropose = listFiles(ws);
    evidence.proposalPanel = panel;
    rec('a real plan is proposed in the real page (attempts: ' + attempts + ')', /Proposed plan \(model-generated\)/.test(panel) && /Run this plan/.test(panel), panel.slice(0, 400).replace(/\n/g, ' | '));
    rec('merely showing the proposal changed nothing on disk', JSON.stringify(before) === JSON.stringify(afterPropose), before.length + ' files before, ' + afterPropose.length + ' after');
    if (!/Run this plan/.test(panel)) throw new Error('no runnable proposal');

    // the click
    const t0 = Date.now();
    await js("var rb = document.getElementById('bldPlanRun'); if (rb) rb.click(); 1");
    let result = '';
    for (let i = 0; i < 1800; i++) { result = await js("(document.getElementById('bldPlan')||{innerText:''}).innerText"); if (/Result, as reported by the builder|The run stopped/.test(result)) break; await sleep(1000); }
    const secs = Math.round((Date.now() - t0) / 1000);
    evidence.resultPanel = result; evidence.runSeconds = secs;
    rec('the builder finished the run and the page shows its per-step statuses (' + secs + ' s)', /Result, as reported by the builder/.test(result), result.slice(result.indexOf('Result, as reported')).replace(/\n/g, ' | ').slice(0, 900));

    // ground truth
    const dod = await js("JSON.stringify((function(){ var d = Engine.DoD && Engine.DoD.load(); return d ? { criteria: d.criteria || {}, verdict: d.verdict || d.status || null } : null; })())").then(JSON.parse);
    evidence.dod = dod;
    const afterRun = listFiles(ws);
    evidence.filesAfter = afterRun;
    rec('files were written to the workspace only after the click (' + afterPropose.length + ' -> ' + afterRun.length + ')', afterRun.length > afterPropose.length, afterRun.slice(0, 40).join(', '));
    const statuses = Array.from(result.matchAll(/^(.+): (COMPLETE|ALREADY_MET|FAILED|BLOCKED|SKIPPED|[A-Z_]+)$/gm), (m) => m[2]);
    const dm = /Definition-of-Done: (\d+) of (\d+) checks met/.exec(result);
    const resultOnly = result.split('Notes from this verified run')[0];   // the notes panel (S3) is a separate section and only appears when the builder's own certificate says so
    rec('the page reports the builder\'s own Definition-of-Done count and the result section makes no verified claim of its own', !!dm && !/verified/i.test(resultOnly.replace(/Verify/g, '')), dm ? dm[0] : 'no count');
    // is it the app that was asked for? (the first real-workspace run built the default projects/tasks app)
    let sql = '', contractJson = '', srcText = '';
    try { sql = fs.readFileSync(path.join(ws, 'db', 'migrations', '001_init.sql'), 'utf8'); } catch (_) { /* none */ }
    try { contractJson = fs.readFileSync(path.join(ws, '.sovereign', 'product-contract.json'), 'utf8'); } catch (_) { /* none */ }
    try { srcText = ['server.js', 'src/db.js', 'src/schema.js'].map((p) => { try { return fs.readFileSync(path.join(ws, p), 'utf8'); } catch (_) { return ''; } }).join('\n'); } catch (_) { /* none */ }
    const tables = Array.from(sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/gi), (m) => m[1]);
    evidence.tables = tables;
    evidence.contractObjective = (/"objective":\s*"([^"]{0,200})/.exec(contractJson) || [])[1] || null;
    rec('the generated data model is about the request (a notes table), not the default projects/tasks app', tables.some((x) => /note/i.test(x)) && !tables.includes('projects') && !tables.includes('tasks'), 'tables: ' + tables.join(', '));
    rec('the stored contract (what the checks measure) carries the typed request as its objective, not the README text', /notes app/i.test(contractJson) && evidence.contractObjective !== 'A new project.', String(evidence.contractObjective));
    rec('the page says which contract the checks measure', /Contract derived from your request: [^\n]*note/i.test(result), (/Contract derived from your request:[^\n]*/.exec(result) || [''])[0]);
    // an independent judge: does the generated project actually pass its own tests?
    let judge = { ran: false };
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(ws, 'package.json'), 'utf8'));
      if (pkg.scripts && pkg.scripts.test) {
        const r = cp.spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['test'], { cwd: ws, encoding: 'utf8', timeout: 180000, shell: process.platform === 'win32', windowsHide: true });
        judge = { ran: true, status: r.status, tail: String(r.stdout || '').split('\n').slice(-12).join('\n') + String(r.stderr || '').split('\n').slice(-6).join('\n') };
      } else judge = { ran: false, why: 'package.json has no test script' };
    } catch (e) { judge = { ran: false, why: 'no readable package.json: ' + String(e.message).slice(0, 80) }; }
    evidence.independentJudge = judge;
    const testsMet = !!(dod && dod.criteria && dod.criteria.testsSucceed);
    rec('independent check: the builder\'s "tests succeed" criterion (' + testsMet + ') agrees with a separate npm test (' + (judge.ran ? 'exit ' + judge.status : 'not run: ' + judge.why) + ')', judge.ran ? (testsMet === (judge.status === 0)) : testsMet === false, JSON.stringify(dod && dod.criteria).slice(0, 400));
    evidence.statuses = statuses;

    // ---- S3: notes from a verified run ----
    const ownerTok = fs.readFileSync(path.join(mindHome, 'owner-token'), 'utf8').trim();
    const mport = global.__sovPorts.sovereignmind;
    const mind = (method, p, body) => fetch('http://127.0.0.1:' + mport + p, { method, headers: { authorization: 'Bearer ' + ownerTok, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
    const evNotes = async (status) => ((await mind('GET', '/v1/memory?status=' + status)).body.items || []).filter((i) => i.provenance && i.provenance.sourceType === 'app_evidence');
    evidence.runLog = await js("JSON.stringify(window.__runLog || [])").then(JSON.parse).catch(() => null);
    const memPanel = await js("(document.getElementById('bldMem')||{innerText:''}).innerText");
    evidence.memoryPanel = memPanel;
    const certText = (() => { try { return fs.readFileSync(path.join(ws, '.sovereign', 'release-certificate.md'), 'utf8'); } catch (_) { return ''; } })();
    const certVerified = /\*\*SOVEREIGN VERIFIED\*\*/.test(certText);
    evidence.certificateVerified = certVerified;
    evidence.certificateStatus = (/- \*\*Status:\*\* ([^\n]*)/.exec(certText) || [])[1] || null;
    rec('the memory panel is shown after the run, and nothing has been sent to SovereignMind without a click', /Notes from this verified run|nothing to offer SovereignMind/.test(memPanel) && (await evNotes('pending')).length === 0, memPanel.slice(0, 300).replace(/\n/g, ' | '));
    if (/Notes from this verified run/.test(memPanel)) {
      rec('the page offers notes only because the builder\'s own certificate says SOVEREIGN VERIFIED (certificate on disk: ' + evidence.certificateStatus + ')', certVerified === true, evidence.certificateStatus);
      await js("var b = document.getElementById('bldMemSend'); if (b) b.click(); 1");
      let after = ''; for (let i = 0; i < 60; i++) { after = await js("(document.getElementById('bldMem')||{innerText:''}).innerText"); if (/notes? offered|not sent|not available/i.test(after)) break; await sleep(500); }
      const pend = await evNotes('pending');
      evidence.pendingNotes = pend.map((i) => ({ id: i.id, text: i.text, trust: i.provenance.trust, status: i.status }));
      rec('after the click the notes exist in SovereignMind as PENDING, origin app_evidence, class external', pend.length === 3 && pend.every((i) => i.status === 'pending' && i.provenance.trust === 'external'), pend.map((i) => i.text.slice(0, 80)).join(' || '));
      const s1 = await mind('GET', '/v1/memory/search?q=' + encodeURIComponent(pend[0] ? pend[0].text.slice(0, 80) : 'builder result'));
      rec('before approval none of them can be recalled', s1.status === 200 && (s1.body.results || []).length === 0);
      rec('the notes name the request\'s entities and contain no sentence from the model', pend.some((i) => /note/.test(i.text)) && pend.every((i) => /^(Builder result for|Stack that verified for|To verify )/.test(i.text)));
      // the person's decision goes through the app's own surface: the main process lists only the builder's notes and asks natively before approving (the harness answers the dialog)
      const listed = await call('window.desktop.builder.notes()');
      rec('the app lists exactly those waiting notes for review (id and text only)', listed.ok && listed.notes.length === 3 && listed.notes.every((n) => Object.keys(n).sort().join() === 'id,text'), listed.notes && listed.notes.length + ' notes');
      const shown = [];
      global.__sovUi = { pickFolder: async () => null, confirm: async (o) => { shown.push(o); return true; } };
      const appr = await call('window.desktop.builder.decideNote(' + JSON.stringify(pend[0].id) + ", 'approve')");
      rec('approving through the app shows a native confirmation with the exact note text, then approves', appr.ok && shown.length === 1 && shown[0].detail.indexOf(pend[0].text) === 0 && appr.notes.length === 2, shown[0] ? shown[0].title : 'no dialog');
      const s2 = await mind('GET', '/v1/memory/search?q=' + encodeURIComponent(pend[0].text.slice(0, 80)));
      rec('after approval that note (and only that one) is recallable', (s2.body.results || []).some((x) => x.id === pend[0].id) && !(s2.body.results || []).some((x) => pend.slice(1).some((p) => p.id === x.id)));
      const prov = await mind('GET', '/v1/memory/' + pend[0].id + '/provenance');
      rec('its provenance still says app_evidence / external after approval (not raised to a user note)', /app_evidence/.test(JSON.stringify(prov.body)) && !/user_asserted/.test(JSON.stringify(prov.body)));
      shown.length = 0;
      const rej = await call('window.desktop.builder.decideNote(' + JSON.stringify(pend[1].id) + ", 'reject')");
      rec('rejecting needs no dialog and removes the note from the waiting list', rej.ok && shown.length === 0 && rej.notes.length === 1);
      shown.length = 0;
      const listed2 = await call('window.desktop.builder.notes()');
      rec('the approved note is listed separately for review', listed2.ok && listed2.approved.some((n) => n.id === pend[0].id), listed2.approved && listed2.approved.length + ' approved');
      const del = await call('window.desktop.builder.decideNote(' + JSON.stringify(pend[0].id) + ", 'delete')");
      rec('deleting an approved note asks natively, then removes it, and it can no longer be recalled', del.ok && shown.length === 1 && /cannot be undone/.test(shown[0].detail) && del.approved.length === 0 && !((await mind('GET', '/v1/memory/search?q=' + encodeURIComponent(pend[0].text.slice(0, 80)))).body.results || []).some((x) => x.id === pend[0].id));
      shown.length = 0;
      const bad = await call('window.desktop.builder.decideNote("mem-not-a-builder-note", "approve")');
      rec('a note that is not one of the builder\'s waiting notes cannot be decided through the app', bad.ok === false && /not waiting/.test(bad.error || ''), bad.error);
      const rows = (await call('window.desktop.builder.audit()')).rows.filter((r) => r.kind === 'memory' || r.kind === 'note');
      evidence.memoryAudit = rows;
      rec('the app\'s audit logged the offer and all three decisions (approve, reject, delete) with sizes only (no note text)', rows.some((r) => r.kind === 'memory' && r.outcome === 'done') && rows.filter((r) => r.kind === 'note').length === 3 && !/Builder result for|Stack that verified/.test(JSON.stringify(rows)));
    } else {
      rec('this real run was NOT SOVEREIGN VERIFIED (certificate: ' + evidence.certificateStatus + '), so the page offers nothing and SovereignMind received nothing', certVerified === false && (await evNotes('pending')).length === 0 && (await evNotes('approved')).length === 0, evidence.certificateStatus);
      evidence.memoryPositivePathExercised = false;
    }

    // ---- S4: SovereignClaw reminder -> request -> click -> re-verify -> event back ----
    const clawHome = path.join(userData, 'agents', 'sovereignclaw');
    fs.mkdirSync(clawHome, { recursive: true });
    fs.writeFileSync(path.join(clawHome, 'config.json'), JSON.stringify({ model: MODEL, ollamaUrl: OLLAMA, scheduler: { enabled: true, minIntervalMs: 1000, tickMs: 200 } }));
    const cst = await call("window.desktop.sovereign.start('sovereignclaw')");
    rec('SovereignClaw starts (real process, fast scheduler for the test)', cst.ok && cst.agent.state === 'running', cst.error);
    const onClaw = await call("window.desktop.builder.setFlag('clawEvents', true)");
    rec('the Claw events flag is turned on (native confirmation answered by the harness)', onClaw.ok && onClaw.flags.clawEvents === true, onClaw.error);
    const clawTok = fs.readFileSync(path.join(clawHome, 'owner-token'), 'utf8').trim();
    const claw = (method, p, body) => fetch('http://127.0.0.1:' + global.__sovPorts.sovereignclaw + p, { method, headers: { authorization: 'Bearer ' + clawTok, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
    const proj = path.basename(canonical);
    const job = await claw('POST', '/v1/schedule/jobs', { name: 'reverify:' + proj, schedule: { type: 'every', everyMs: 1500 }, prompt: 'Reminder: the project is due to be re-verified. Reply with one short sentence.', tools: ['clock_now'], catchUp: 'skip', maxRuns: 1 });
    rec('a re-verify reminder exists in the real Claw scheduler (made as its owner would)', job.status === 200, job.status + ' ' + proj);
    let rq = null; for (let i = 0; i < 80 && !rq; i++) { const r = await call('window.desktop.builder.requests()'); rq = r.ok && r.requests && r.requests[0]; if (!rq) await sleep(500); }
    evidence.clawRequest = rq || null;
    rec('the scheduler\'s firing is read back by the app as ONE request for this project', !!rq && rq.project === proj, rq ? JSON.stringify(rq) : 'none');
    if (!rq) throw new Error('no request arrived');

    // show it in the real page; nothing may start
    await win.loadFile(RENDERER); await sleep(2000);
    await js('window.openProject(' + JSON.stringify(canonical) + '); true');
    hasWs = false; for (let i = 0; i < 80 && !hasWs; i++) { hasWs = await js('!!(window.Engine && Engine.FS.__hasWorkspace && Engine.FS.__hasWorkspace())').catch(() => false); if (!hasWs) await sleep(250); }
    await js("window.S.screen = 'welcome'; window.renderAll(); 1"); await sleep(1500);
    let banner = ''; for (let i = 0; i < 40; i++) { banner = await js("(document.getElementById('bldReq')||{innerText:''}).innerText"); if (/Re-verify now/.test(banner)) break; await js("window.S.screen = 'welcome'; window.renderAll(); 1"); await sleep(500); }
    evidence.clawBanner = banner;
    if (!/Re-verify now/.test(banner)) evidence.clawDiag = await js("(async function(){ var f = await window.desktop.builder.flags(); var r = await window.desktop.builder.requests(); return JSON.stringify({ screen: window.S && S.screen, flags: f, req: r, hasPlanBtn: !!document.getElementById('bldPlanBtn'), hasReq: !!document.getElementById('bldReq'), welcome: (document.getElementById('welcomePrompt')||{}).tagName || null }); })()").catch((e) => String(e));
    evidence.consoleErrors = consoleErrors.slice(0, 10);
    const filesBefore = listFiles(ws);
    await sleep(4000);
    const filesQuiet = listFiles(ws);
    rec('the request is shown in the real page with Re-verify now, and nothing ran or changed on disk while it waited', /SovereignClaw asks to re-verify/.test(banner) && /Re-verify now/.test(banner) && JSON.stringify(filesBefore) === JSON.stringify(filesQuiet), banner.slice(0, 200).replace(/\n/g, ' | '));
    const t1 = Date.now();
    await js("var rb = document.querySelector('button[data-req][data-act=run]'); if (rb) rb.click(); 1");
    let fin = ''; for (let i = 0; i < 900; i++) { fin = await js("(document.getElementById('bldReq')||{innerText:''}).innerText"); if (/Re-verify finished|The re-verify stopped|Open the project/.test(fin)) break; await sleep(1000); }
    evidence.clawResult = fin; evidence.reverifySeconds = Math.round((Date.now() - t1) / 1000);
    const m = /Re-verify finished for .*: (\d+) of (\d+) checks met\. Certificate: (SOVEREIGN VERIFIED|CHECKS PASSED — NOT FULLY PROVEN|not verified)/.exec(fin);
    rec('the click re-verified the open project through the real builder (' + evidence.reverifySeconds + ' s)', !!m, fin.replace(/\n/g, ' | ').slice(0, 300));
    const dod2 = await js("JSON.stringify((function(){ var d = Engine.DoD && Engine.DoD.load(); return d ? { n: Object.keys(d.criteria||{}).length, met: Object.keys(d.criteria||{}).filter(function(k){return d.criteria[k]===true && (d.notChecked||[]).indexOf(k)<0}).length, pass: d.PASS, level: Engine.DoD.levelOf(d), at: d.generatedAt } : null; })())").then(JSON.parse);
    const cert2 = (() => { try { return fs.readFileSync(path.join(ws, '.sovereign', 'release-certificate.md'), 'utf8'); } catch (_) { return ''; } })();
    rec('what the page said matches the builder\'s own records on disk (counts and certificate)', !!m && dod2 && Number(m[1]) === dod2.met && Number(m[2]) === dod2.n && ((m[3] === 'SOVEREIGN VERIFIED') === (/\*\*SOVEREIGN VERIFIED\*\*/.test(cert2) && dod2.level === 'verified')), JSON.stringify(dod2));
    const filesAfter = listFiles(ws);
    const changed = filesAfter.filter((x) => !filesBefore.includes(x)).concat(filesBefore.filter((x) => !filesAfter.includes(x))).map((x) => x.split(':')[0]).filter((x, i, a) => a.indexOf(x) === i);
    // evidence, the refreshed delivery folder, the dev-server access log and the generated README are what a run refreshes; source, tests, database and package files must not change
    const outside = changed.filter((x) => !/^(\.sovereign\/|\.data\/|delivery\/|logs\/|coverage\/|\.nyc_output\/|README\.md$)/.test(x));
    evidence.reverifyChangedFiles = changed;
    rec('re-verifying refreshed only evidence and generated documentation (.sovereign, .data, delivery/, logs/, README.md); no source, test, database or package file changed (' + changed.length + ' changed)', outside.length === 0, outside.join(', ') || 'none outside those folders');
    // the event back in Claw
    let be = null; for (let i = 0; i < 60 && !be; i++) { const l = await claw('GET', '/v1/events'); be = (l.body.events || []).find((e) => e.type === 'builder.build'); if (!be) await sleep(500); }
    evidence.clawBuildEvent = be || null;
    rec('Claw received the result as a fixed-shape event with no tools', !!be && Array.isArray(be.tools) && be.tools.length === 0 && be.payload && be.payload.kind === 'reverify' && be.payload.project === proj && Number(be.payload.checksTotal) === (m ? Number(m[2]) : -1), be ? JSON.stringify(be.payload) : 'none');
    const rqAfter = await call('window.desktop.builder.requests()');
    rec('the request is consumed: no request is waiting any more', rqAfter.ok && rqAfter.requests.length === 0);
    const reAgain = await call('window.desktop.builder.resolve(' + JSON.stringify(rq.id) + ", 'run')");
    rec('the same request cannot be resolved (run) a second time', reAgain.ok === false);
    const rowsC = (await call('window.desktop.builder.audit()')).rows.filter((r) => /^claw-/.test(r.kind));
    evidence.clawAudit = rowsC;
    rec('the audit holds the report and the request decision with fingerprints only (no project name)', rowsC.some((r) => r.kind === 'claw-report' && r.outcome === 'sent') && rowsC.some((r) => r.kind === 'claw-request' && r.outcome === 'run') && !JSON.stringify(rowsC).includes(proj));
  } catch (e) {
    rec('unexpected error', false, String(e && e.message || e));
  } finally {
    global.__sovUi = undefined;
    await finish();
  }
}

module.exports = { run };

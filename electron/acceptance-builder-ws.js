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
    try { const out = path.join(__dirname, '..', 'docs', 'evidence', 'app', 'builder-ws-acceptance.json'); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(evidence, null, 2)); } catch (_) { /* */ }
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
      const bad = await call('window.desktop.builder.decideNote("mem-not-a-builder-note", "approve")');
      rec('a note that is not one of the builder\'s waiting notes cannot be decided through the app', bad.ok === false && /not waiting/.test(bad.error || ''), bad.error);
      const rows = (await call('window.desktop.builder.audit()')).rows.filter((r) => r.kind === 'memory' || r.kind === 'note');
      evidence.memoryAudit = rows;
      rec('the app\'s audit logged the offer and both decisions with sizes only (no note text)', rows.some((r) => r.kind === 'memory' && r.outcome === 'done') && rows.filter((r) => r.kind === 'note').length === 2 && !/Builder result for|Stack that verified/.test(JSON.stringify(rows)));
    } else {
      rec('this real run was NOT SOVEREIGN VERIFIED (certificate: ' + evidence.certificateStatus + '), so the page offers nothing and SovereignMind received nothing', certVerified === false && (await evNotes('pending')).length === 0 && (await evNotes('approved')).length === 0, evidence.certificateStatus);
      evidence.memoryPositivePathExercised = false;
    }
  } catch (e) {
    rec('unexpected error', false, String(e && e.message || e));
  } finally {
    global.__sovUi = undefined;
    await finish();
  }
}

module.exports = { run };

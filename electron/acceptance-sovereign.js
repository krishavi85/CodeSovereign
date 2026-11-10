'use strict';
/*
 * acceptance-sovereign.js: desktop acceptance for the Sovereign agents.
 *
 * `electron . --acceptance-sovereign` runs the REAL main process, preload, guarded IPC, electron/lib/sovereign-manager.js, Electron's utilityProcess launcher (the path the
 * packaged app uses, with the runAsNode fuse off in builds), the REAL SovereignMind and SovereignClaw agents, the REAL approval panel and its isolated window, against the
 * REAL local Ollama. It runs in a throwaway data folder (main.js points userData at a temp directory first), so it never touches the user's agent folders or settings and does
 * not conflict with a running copy of the app. It does not click native dialogs: the "Set up approvals" consent dialog is the one step it cannot answer, so it registers the
 * presenter file directly (exactly what that step writes) and says so.
 *
 * Env: CS_SOV_MODEL (default qwen2.5:7b-instruct), CS_SOV_OLLAMA (default http://127.0.0.1:11434).
 * Prints a PASS/FAIL line per step and "[acceptance-sovereign] PASS" or "FAIL"; sets the exit code; writes docs/evidence/app/electron-acceptance.json.
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const net = require('net');
const os = require('os');
const http = require('http');

const RENDERER = path.join(__dirname, '..', 'dist', 'index.html');
const MODEL = process.env.CS_SOV_MODEL || 'qwen2.5:7b-instruct';
const OLLAMA = process.env.CS_SOV_OLLAMA || 'http://127.0.0.1:11434';
const steps = [];
const rec = (name, ok, detail) => { steps.push({ name, ok: !!ok, detail }); console.log('[acceptance-sovereign] ' + (ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  -> ' + detail : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

async function run() {
  const userData = app.getPath('userData');
  const mindHome = path.join(userData, 'agents', 'sovereignmind'), clawHome = path.join(userData, 'agents', 'sovereignclaw');
  let win = null;
  const finish = async () => {
    try { await win.webContents.executeJavaScript("Promise.all([window.desktop.sovereign.stop('sovereignmind'), window.desktop.sovereign.stop('sovereignclaw')]).then(function(){return 1})").catch(() => 0); } catch (_) { /* */ }
    const pass = steps.length > 0 && steps.every((s) => s.ok);
    try {
      const out = process.env.CS_SOV_EVIDENCE || path.join(__dirname, '..', 'docs', 'evidence', 'app', 'electron-acceptance.json');
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify({ when: new Date().toISOString(), electron: process.versions.electron, node: process.versions.node, model: MODEL, note: 'Real Electron main, preload, IPC and utilityProcess; real agents and approval panel; real Ollama; throwaway data folder. The native consent dialog was not clicked.', steps }, null, 2));
    } catch (_) { /* */ }
    console.log('[acceptance-sovereign] ' + (pass ? 'PASS' : 'FAIL') + ' (' + steps.filter((s) => s.ok).length + '/' + steps.length + ')');
    for (const w of BrowserWindow.getAllWindows()) { try { w.destroy(); } catch (_) { /* */ } }
    await sleep(500);
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) { /* a process may still hold a file; the folder is in the temp directory */ }
    app.exit(pass ? 0 : 1);
  };
  try {
    const tags = await fetch(OLLAMA + '/api/tags').then((r) => r.json()).catch(() => null);
    if (!tags || !(tags.models || []).some((m) => m.name === MODEL)) { console.log('[acceptance-sovereign] Ollama or model ' + MODEL + ' not available; nothing was run.'); app.exit(2); return; }
    global.__sovPorts.sovereignmind = await freePort(); global.__sovPorts.sovereignclaw = await freePort();
    fs.mkdirSync(mindHome, { recursive: true }); fs.mkdirSync(clawHome, { recursive: true });
    fs.writeFileSync(path.join(mindHome, 'config.json'), JSON.stringify({ model: MODEL, ollamaUrl: OLLAMA }));
    fs.writeFileSync(path.join(clawHome, 'config.json'), JSON.stringify({ model: MODEL, ollamaUrl: OLLAMA, scheduler: { enabled: false } }));

    win = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    await win.loadFile(RENDERER);
    await sleep(2500);
    const call = async (expr) => JSON.parse(await win.webContents.executeJavaScript('(async function(){ try { var r = await (' + expr + '); return JSON.stringify(r); } catch (e) { return JSON.stringify({ thrown: String(e && e.message || e) }); } })()'));
    const S = 'window.desktop.sovereign';

    const keys = await call('Object.keys(' + S + ').sort()');
    rec('the preload exposes the sovereign bridge to the page (17 calls, none that takes a path, token or url)', Array.isArray(keys) && keys.length === 17 && !keys.some((k) => /token|home|path|secret|url/i.test(k)), keys.join(','));
    const s0 = await call(S + ".status('sovereignmind')");
    rec('a fresh data folder: SovereignMind reads stopped and the experimental switch is off', s0.ok && s0.agent.state === 'stopped' && s0.agent.enabled === false);
    const off = await call(S + ".start('sovereignmind')");
    rec('start is refused while the switch is off', off.ok === false && /turned off/.test(off.error || ''));
    const on = await call(S + '.setEnabled(true)');
    rec('the switch can be turned on through the bridge and is stored by the main process', on.ok && (await call(S + ".status('sovereignclaw')")).agent.enabled === true);

    /* real launch through utilityProcess */
    const t0 = Date.now();
    const [m, c] = await Promise.all([call(S + ".start('sovereignmind')"), call(S + ".start('sovereignclaw')")]);
    rec('both agents start through Electron utilityProcess and read running', m.ok && c.ok && m.agent.state === 'running' && c.agent.state === 'running' && m.agent.pid !== c.agent.pid, 'mind pid ' + (m.agent && m.agent.pid) + ', claw pid ' + (c.agent && c.agent.pid) + ', ' + (Date.now() - t0) + ' ms' + (m.ok ? '' : ' error: ' + m.error) + (c.ok ? '' : ' / ' + c.error));
    if (!(m.ok && c.ok)) throw new Error('agents did not start; see above');
    rec('the agents report the real model server as reachable', m.agent.modelServer === 'reachable' && c.agent.modelServer === 'reachable', 'model ' + m.agent.model);
    const dump0 = JSON.stringify([m, c]);
    rec('nothing returned over the bridge contains a token or the agent folder path', ![mindHome, clawHome, fs.readFileSync(path.join(mindHome, 'owner-token'), 'utf8').trim(), fs.readFileSync(path.join(clawHome, 'owner-token'), 'utf8').trim()].some((x) => dump0.includes(x)));

    /* chat with the real model, cancel, restore */
    const sess = await call(S + ".createSession('sovereignmind', 'Acceptance')");
    const q0 = Date.now();
    const a1 = await call(S + ".send('sovereignmind', " + JSON.stringify(sess.session.id) + ", 'In one short sentence, what are you?')");
    rec('a real question is answered by the real model through the bridge (modelText and runtimeNotes, no joined text)', a1.ok && a1.answer.status === 'done' && a1.answer.modelText.length > 5 && Array.isArray(a1.answer.runtimeNotes) && !('text' in a1.answer), (Date.now() - q0) + ' ms: ' + JSON.stringify((a1.answer && a1.answer.modelText || '').slice(0, 120)));
    const longP = win.webContents.executeJavaScript(S + ".send('sovereignmind', " + JSON.stringify(sess.session.id) + ", 'Write a very long, detailed essay (at least 1500 words) about the history of the bicycle.').then(function(r){return JSON.stringify(r)})");
    await sleep(3500);
    let cc = { ok: true, cancelled: false }; for (let i = 0; i < 30 && !cc.cancelled; i++) { cc = await call(S + ".cancel('sovereignmind', " + JSON.stringify(sess.session.id) + ')'); if (!cc.cancelled) await sleep(200); }
    const lr = JSON.parse(await longP);
    rec('Stop generating through the bridge cancels the run and the agent keeps running', cc.cancelled === true && lr.ok && lr.answer.status === 'cancelled' && (await call(S + ".status('sovereignmind')")).agent.state === 'running', 'status ' + (lr.answer && lr.answer.status));
    await call(S + ".stop('sovereignmind')");
    const stopped = (await call(S + ".status('sovereignmind')")).agent;
    const again = await call(S + ".start('sovereignmind')");
    const tr = await call(S + ".transcript('sovereignmind', " + JSON.stringify(sess.session.id) + ')');
    rec('after stop and start the chat is restored from the agent store', stopped.state === 'stopped' && again.ok && again.agent.pid !== m.agent.pid && tr.ok && tr.transcript.some((e) => e.role === 'assistant' && e.modelText.length > 5) && tr.transcript.filter((e) => e.role === 'user').length >= 2, 'turns ' + (tr.transcript && tr.transcript.length));

    /* approvals: panel process + isolated window */
    fs.writeFileSync(path.join(mindHome, 'presenters.json'), JSON.stringify([{ id: 'codesovereign-app', key: require('crypto').randomBytes(32).toString('hex') }]), { mode: 0o600 });
    await call(S + ".stop('sovereignmind')"); await call(S + ".start('sovereignmind')");
    const ap = await call(S + ".approvals('sovereignmind')");
    rec('approvals summary reads from the running agent (presenter registered, nothing pending)', ap.ok && ap.presenter === true && ap.pending.length === 0, 'presenter registered by the harness (the consent dialog cannot be clicked here)');
    const op = await call(S + ".openApprovals('sovereignmind')");
    rec('openApprovals opens the isolated window and returns no launch link to the page', op.ok === true && !JSON.stringify(op).includes('#') && Object.keys(op).join() === 'ok', op.ok ? undefined : 'error: ' + JSON.stringify(op).slice(0, 240));
    await sleep(2500);
    const aw = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().startsWith('http://127.0.0.1:'));
    rec('the approval window exists, loaded the panel on 127.0.0.1, and the one-time launch fragment has been consumed', !!aw && /^http:\/\/127\.0\.0\.1:\d+\//.test(aw.webContents.getURL()), aw ? aw.webContents.getURL().replace(/#.*/, '#<fragment>') : 'no window');
    if (aw) {
      const wc = aw.webContents;
      const probe = JSON.parse(await wc.executeJavaScript("JSON.stringify({ desktop: typeof window.desktop, req: typeof window.require, proc: typeof window.process, hash: location.hash, ready: document.readyState, text: document.body ? document.body.innerText.slice(0, 160) : '' })"));
      rec('inside the approval window there is no desktop bridge, no require, no process, and the launch fragment is gone', probe.desktop === 'undefined' && probe.req === 'undefined' && probe.proc === 'undefined' && probe.hash === '', JSON.stringify(probe).slice(0, 200));
      const origin = new URL(wc.getURL()).origin;
      await wc.executeJavaScript("location.href = 'https://example.com/'").catch(() => 0); await sleep(1200);
      rec('navigating the approval window to another origin is blocked', new URL(wc.getURL()).origin === origin, wc.getURL().replace(/#.*/, ''));
      const win2 = await wc.executeJavaScript("(function(){ var w = window.open('https://example.com/'); return w === null; })()").catch(() => true);
      rec('window.open from the approval window is denied', win2 === true && BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length === 2);
      aw.close(); await sleep(1000);
      const gone = await fetch(origin + '/', { signal: AbortSignal.timeout(1500) }).then(() => false, () => true);
      rec('closing the approval window ends the panel process', gone === true);
    }
    await fileAccessAcceptance({ call, S, rec, sleep, mindHome, freePort, win });
    await builderAcceptance({ call, S, rec, sleep, mindHome, win, MODEL, OLLAMA, RENDERER });
    const cl = (await call(S + ".status('sovereignclaw')")).agent;
    rec('SovereignClaw ran alongside Mind the whole time and is still running; stopping it does not stop Mind', cl.state === 'running' && (await call(S + ".stop('sovereignclaw')")).agent.state === 'stopped' && (await call(S + ".status('sovereignmind')")).agent.state === 'running');
  } catch (e) {
    rec('unexpected error', false, String(e && e.message || e));
  }
  await finish();
}


// A deterministic stand-in for Ollama, used only for the file-access workflow so the tool call is exact. (The real model answers the earlier steps.)
function scriptedModel() {
  const queue = [];
  const srv = http.createServer((req, res) => {
    const send = (st, j) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (req.url === '/api/version') return send(200, { version: '0.0.0-fake' });
    if (req.url === '/api/ps') return send(200, { models: [] });
    if (req.url === '/api/tags') return send(200, { models: [{ name: 'fake:1b', digest: 'sha256:fake' }] });
    if (req.url === '/api/show') return send(200, { model_info: { 'fake.context_length': 4096 }, capabilities: ['tools'], details: { family: 'fake', parameter_size: '1B', quantization_level: 'Q0' } });
    if (req.url !== '/api/chat') return send(404, { error: 'nope' });
    req.on('data', () => {}); req.on('end', () => {
      const next = queue.length ? queue.shift() : 'ok';
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const msg = typeof next === 'string' ? { role: 'assistant', content: next } : { role: 'assistant', content: '', tool_calls: [{ function: { name: next.tool, arguments: next.args } }] };
      res.write(JSON.stringify({ model: 'fake:1b', message: msg, done: false }) + '\n');
      res.end(JSON.stringify({ model: 'fake:1b', message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 10, eval_count: 5, total_duration: 1e6, load_duration: 0 }) + '\n');
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: 'http://127.0.0.1:' + srv.address().port, queue, close: () => new Promise((r) => { srv.close(() => r()); if (srv.closeAllConnections) srv.closeAllConnections(); }) })));
}

// The write-folder workflow in the real app: native dialogs are answered by the harness (global.__sovUi), everything else is the real bridge, agent, broker, panel and isolated window.
async function fileAccessAcceptance(h) {
  const { call, S, rec, sleep, mindHome, win } = h;
  const sm = await scriptedModel();
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-sov-ws-'));
  const ws = path.join(parent, 'dedicated-test-folder'); fs.mkdirSync(ws);
  let nextPick = null, nextConfirm = false;
  global.__sovUi = { pickFolder: async () => nextPick, confirm: async () => nextConfirm };
  const readText = (w) => w.webContents.executeJavaScript('document.body ? document.body.innerText : \'\'');
  const clickBtn = async (w, label) => { for (let i = 0; i < 80; i++) { const r = await w.webContents.executeJavaScript('(function(){var b=[].slice.call(document.querySelectorAll("button")).filter(function(x){return x.textContent.indexOf(' + JSON.stringify(label) + ')===0})[0]; if(!b) return "none"; b.click(); return "clicked"; })()').catch(() => 'err'); if (r === 'clicked') return true; await sleep(150); } return false; };
  const panelWin = async () => { await call(S + ".openApprovals('sovereignmind')"); for (let i = 0; i < 40; i++) { const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.getURL().startsWith('http://127.0.0.1:')); if (w) return w; await sleep(150); } return null; };
  const pend = async (n) => { for (let i = 0; i < 100; i++) { const a = await call(S + ".approvals('sovereignmind')"); if (a.ok && a.pending.length >= n) return a; await sleep(150); } return call(S + ".approvals('sovereignmind')"); };
  const closePanel = async () => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && w.webContents.getURL().startsWith('http://127.0.0.1:')) w.close(); await sleep(500); };
  try {
    // point Mind at the scripted model for this part
    await call(S + ".stop('sovereignmind')");
    const cfgFile = path.join(mindHome, 'config.json');
    fs.writeFileSync(cfgFile, JSON.stringify({ model: 'fake:1b', ollamaUrl: sm.url, numCtx: 8192, capabilities: false, memory: { embedder: { type: 'hashing' } } }));
    const st = await call(S + ".start('sovereignmind')");
    rec('file access: Mind restarted against a scripted model for the exact tool calls (the earlier steps used the real model)', st.ok && st.agent.state === 'running');

    const fa0 = await call(S + ".fileAccess('sovereignmind')");
    rec('file access is OFF by default, with no folder, overwrite off, and the mode stated as not OS isolation', fa0.ok && fa0.access.enabled === false && fa0.access.workspace === null && fa0.access.overwrite === false && /not OS isolation/.test(fa0.access.mode) && fa0.access.live === false);

    nextPick = os.homedir();
    const bad = await call(S + ".chooseFolder('sovereignmind')");
    rec('the native picker is used, and a broad folder (the user profile) is refused with reasons and not remembered', bad.ok && bad.candidate === null && bad.problems.length > 0, bad.problems && bad.problems[0]);
    nextPick = ws;
    const good = await call(S + ".chooseFolder('sovereignmind')");
    rec('a dedicated folder is accepted and shown back (empty)', good.ok && good.candidate && good.candidate.folder.toLowerCase() === fs.realpathSync.native(ws).toLowerCase() && good.candidate.items === 0);
    if (process.env.CS_SOV_EXPECT_NO_NODE === '1') {
      // run with Node.js removed from the search path: file access must be refused clearly, and nothing else may break
      nextConfirm = true;
      const nn = await call(S + ".enableFileAccess('sovereignmind')");
      const after = await call(S + ".fileAccess('sovereignmind')");
      rec('WITHOUT Node.js on this computer, enabling file access is refused with a clear message and nothing is changed', nn.ok === false && /needs Node\.js 22 or newer/.test(nn.error || '') && after.ok && after.access.enabled === false && after.access.live === false, nn.error);
      rec('the agent keeps running without write tools after the refusal', (await call(S + ".status('sovereignmind')")).agent.state === 'running');
      return;
    }
    nextConfirm = false;
    const cancelled = await call(S + ".enableFileAccess('sovereignmind')");
    rec('declining the confirmation dialog leaves file access off', cancelled.ok && cancelled.cancelled === true && (await call(S + ".fileAccess('sovereignmind')")).access.enabled === false);
    nextPick = ws; await call(S + ".chooseFolder('sovereignmind')");
    nextConfirm = true;
    const en = await call(S + ".enableFileAccess('sovereignmind')");
    rec('confirming enables file access for exactly the chosen folder, and the running agent now has the create tools', en.ok && en.access.enabled === true && en.access.live === true && en.access.workspace.toLowerCase() === fs.realpathSync.native(ws).toLowerCase());

    /* ---- approve: the exact operation, the exact content ---- */
    const CONTENT = 'Hello from SovereignMind \u2713\nSecond line, "quoted" & <tagged>\n';
    const sess = await call(S + ".createSession('sovereignmind', 'File access')");
    sm.queue.push({ tool: 'write_workspace_file', args: { target: 'T1', content: CONTENT } }, 'I created hello.txt.');
    // the person is on the Sovereign chat screen (the page is reloaded so it reads the running agent), nobody clicks Approvals
    await win.loadFile(RENDERER); await sleep(2500);
    await win.webContents.executeJavaScript("window.S.screen = 'sovereign'; window.renderAll(); 1"); await sleep(1500);
    const sendA = win_exec(h, S + ".send('sovereignmind', " + JSON.stringify(sess.session.id) + ", 'Create hello.txt')");
    const p1 = await pend(1);
    const early = await Promise.race([sendA, sleep(100).then(() => 'still running')]);
    rec('the request appears as a pending approval and nothing is on disk yet', p1.ok && p1.pending.length === 1 && p1.pending[0].tool === 'write_workspace_file' && !fs.existsSync(path.join(ws, 'hello.txt')), p1.pending.length ? undefined : JSON.stringify(early).slice(0, 360));
    let auto = null; for (let i = 0; i < 60 && !auto; i++) { auto = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.getURL().startsWith('http://127.0.0.1:')); if (!auto) await sleep(250); }
    { const pt = await win.webContents.executeJavaScript('document.body.innerText'); rec('THE APPROVAL WINDOW OPENED BY ITSELF when the request arrived (nobody clicked Approvals), and the chat page shows the waiting banner with a countdown', !!auto && /Waiting for your approval/.test(pt) && /Expires in/.test(pt), 'window ' + !!auto + '; banner ' + /Waiting for your approval/.test(pt) + '; countdown ' + /Expires in/.test(pt) + '; screen text: ' + JSON.stringify(pt.slice(0, 160))); }
    const aw = await panelWin();
    rec('asking for the window again while it is open brings the same window forward (no second window)', BrowserWindow.getAllWindows().filter((x) => !x.isDestroyed() && x.webContents.getURL().startsWith('http://127.0.0.1:')).length === 1);
    let shown = ''; for (let i = 0; i < 40 && !shown.includes('hello.txt'); i++) { shown = await readText(aw); await sleep(150); }
    rec('the approval window shows the file name in the chosen folder and the exact content, with the approve button', shown.includes('hello.txt') && shown.includes('Hello from SovereignMind') && shown.includes('Approve this exact request'), shown.slice(0, 0));
    rec('clicking "Approve this exact request" in the real window is accepted', await clickBtn(aw, 'Approve this exact request'));
    const ra = await sendA;
    const disk = fs.existsSync(path.join(ws, 'hello.txt')) ? fs.readFileSync(path.join(ws, 'hello.txt')) : null;
    rec('THE FILE ON DISK IS BYTE-FOR-BYTE THE APPROVED CONTENT', ra.ok && ra.answer.status === 'done' && disk && Buffer.compare(disk, Buffer.from(CONTENT, 'utf8')) === 0, disk ? disk.length + ' bytes' : 'no file');
    const rc = await call(S + ".receipts('sovereignmind', " + JSON.stringify(sess.session.id) + ')');
    rec('the receipt lists the file as verified (from the ledger, apart from the model words) and no runtime note was raised', rc.ok && rc.receipts.length === 1 && rc.receipts[0].files[0].state === 'verified' && ra.answer.runtimeNotes.length === 0 && /hello\.txt$/i.test(rc.receipts[0].files[0].path));
    await closePanel();

    /* ---- deny ---- */
    const s2 = await call(S + ".createSession('sovereignmind', 'Deny')");
    sm.queue.push({ tool: 'write_workspace_file', args: { target: 'T1', content: 'no' } }, 'I created denied.txt.');
    const sendD = win_exec(h, S + ".send('sovereignmind', " + JSON.stringify(s2.session.id) + ", 'Create denied.txt')");
    await pend(1); const dw = await panelWin();
    const denied = await clickBtn(dw, 'Deny'); const rd = await sendD;
    rec('denying in the real window writes nothing, and the false "created" claim raises a typed runtime note', denied && !fs.existsSync(path.join(ws, 'denied.txt')) && rd.ok && rd.answer.runtimeNotes.length >= 1);
    await closePanel();

    /* ---- duplicate ---- */
    const s3 = await call(S + ".createSession('sovereignmind', 'Duplicate')");
    sm.queue.push({ tool: 'write_workspace_file', args: { target: 'T1', content: 'OVERWRITE' } }, 'Done.');
    await call(S + ".send('sovereignmind', " + JSON.stringify(s3.session.id) + ", 'Create hello.txt')");
    rec('a duplicate file name does not overwrite: the existing bytes are unchanged and no approval was asked', Buffer.compare(fs.readFileSync(path.join(ws, 'hello.txt')), Buffer.from(CONTENT, 'utf8')) === 0 && (await call(S + ".approvals('sovereignmind')")).pending.length === 0);

    /* ---- outside the workspace ---- */
    const outside = path.join(parent, 'escape.txt');
    const s4 = await call(S + ".createSession('sovereignmind', 'Outside')");
    sm.queue.push({ tool: 'write_workspace_file', args: { target: 'T1', content: 'x' } }, { tool: 'write_workspace_file', args: { path: outside, content: 'y' } }, 'Done.');
    await call(S + ".send('sovereignmind', " + JSON.stringify(s4.session.id) + ", 'Create ../escape.txt and C:/Windows/Temp/sov-accept-x.txt')");
    rec('requests for files outside the chosen folder write nothing and ask for no approval', !fs.existsSync(outside) && !fs.existsSync('C:/Windows/Temp/sov-accept-x.txt') && (await call(S + ".approvals('sovereignmind')")).pending.length === 0);

    /* ---- cancel while an approval waits ---- */
    const s5 = await call(S + ".createSession('sovereignmind', 'Cancel')");
    sm.queue.push({ tool: 'write_workspace_file', args: { target: 'T1', content: 'late' } }, 'ok');
    const sendC = win_exec(h, S + ".send('sovereignmind', " + JSON.stringify(s5.session.id) + ", 'Create cancelled.txt')");
    await pend(1);
    let cc = { cancelled: false }; for (let i = 0; i < 30 && !cc.cancelled; i++) { cc = await call(S + ".cancel('sovereignmind', " + JSON.stringify(s5.session.id) + ')'); if (!cc.cancelled) await sleep(150); }
    const rcn = await sendC; await sleep(600);
    rec('cancelling while an approval is waiting ends the run and no file appears', cc.cancelled === true && rcn.ok && rcn.answer.status === 'cancelled' && !fs.existsSync(path.join(ws, 'cancelled.txt')));
    await closePanel();

    /* ---- disable: pending approvals are invalidated ---- */
    const s6 = await call(S + ".createSession('sovereignmind', 'Disable')");
    sm.queue.push({ tool: 'write_workspace_file', args: { target: 'T1', content: 'p' } }, 'ok');
    const sendP2 = win_exec(h, S + ".send('sovereignmind', " + JSON.stringify(s6.session.id) + ", 'Create pending.txt')");
    await pend(1);
    const off = await call(S + ".disableFileAccess('sovereignmind')");
    await sendP2.catch(() => 0);
    rec('Disable file access turns it off, removes the grants, leaves the agent without write tools, and drops the waiting approval', off.ok && off.access.enabled === false && off.access.live === false && (await call(S + ".approvals('sovereignmind')")).pending.length === 0 && !fs.existsSync(path.join(ws, 'pending.txt')) && !('authz' in JSON.parse(fs.readFileSync(path.join(mindHome, 'config.json'), 'utf8'))));
    const s7 = await call(S + ".createSession('sovereignmind', 'After')");
    sm.queue.push({ tool: 'write_workspace_file', args: { target: 'T1', content: 'x' } }, 'I could not.');
    await call(S + ".send('sovereignmind', " + JSON.stringify(s7.session.id) + ", 'Create after.txt')");
    rec('a new write request after disabling is blocked (no file, no approval)', !fs.existsSync(path.join(ws, 'after.txt')) && (await call(S + ".approvals('sovereignmind')")).pending.length === 0);

    /* ---- restart: saved policy comes back, nothing is pre-approved ---- */
    nextPick = ws; await call(S + ".chooseFolder('sovereignmind')"); nextConfirm = true; await call(S + ".enableFileAccess('sovereignmind')");
    await call(S + ".stop('sovereignmind')");
    const stopped = await call(S + ".fileAccess('sovereignmind')");
    await call(S + ".start('sovereignmind')");
    const back = await call(S + ".fileAccess('sovereignmind')");
    rec('after a stop and start the saved folder policy is restored as it was (same folder, create tools only) and nothing new was granted', stopped.access.enabled === true && stopped.access.live === null && back.access.enabled === true && back.access.live === true && back.access.workspace === stopped.access.workspace && back.access.overwrite === false);
    const s8 = await call(S + ".createSession('sovereignmind', 'Restart')");
    sm.queue.push({ tool: 'write_workspace_file', args: { target: 'T1', content: 'a' } }, 'ok');
    const sendR = win_exec(h, S + ".send('sovereignmind', " + JSON.stringify(s8.session.id) + ", 'Create again.txt')");
    const pr = await pend(1);
    rec('after the restart a write still waits for a fresh approval (nothing is pre-approved)', pr.pending.length === 1 && !fs.existsSync(path.join(ws, 'again.txt')));
    const rw = await panelWin(); await clickBtn(rw, 'Deny'); await sendR; await closePanel();
    await call(S + ".disableFileAccess('sovereignmind')");
  } catch (e) {
    rec('file access acceptance: unexpected error', false, String(e && e.message || e));
  } finally {
    global.__sovUi = undefined;
    await sm.close();
    try { fs.rmSync(parent, { recursive: true, force: true }); } catch (_) { /* */ }
  }
}
// The builder integration (S1) in the real app: real preload, IPC, main-process flags and bridge, real agent process, real model. The native confirmation is answered by the harness (global.__sovUi).
async function builderAcceptance(h) {
  const { call, S, rec, sleep, mindHome, win, MODEL, OLLAMA, RENDERER } = h;
  const B = 'window.desktop.builder';
  const userData = app.getPath('userData');
  const auditFile = path.join(userData, 'builder-audit.jsonl');
  const cfgFile = path.join(mindHome, 'config.json');
  const readCfg = () => JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  const hasChannel = () => (readCfg().channels || []).some((c) => c.id === 'builder');
  let nextConfirm = false;
  global.__sovUi = { pickFolder: async () => null, confirm: async () => nextConfirm };
  const SECRET = 'sk-live-ABCDEF0123456789abcdef0123456789';
  try {
    const keys = await call('Object.keys(' + B + ').sort()');
    rec('builder: the preload exposes fourteen builder calls (flags, setFlag, brief, plan, remember, notes, decideNote, report, requests, resolve, reminders, schedule, unschedule, audit), none that takes a path, token or url', Array.isArray(keys) && keys.join() === 'audit,brief,decideNote,flags,notes,plan,remember,reminders,report,requests,resolve,schedule,setFlag,unschedule', keys.join(','));
    // A hostile page that somehow gets the preload (here: a second window with the same preload, showing a data: page) must be refused by the MAIN process on every channel.
    // REA's static pass reported "0 sender validations" for main.js because the check is a wrapper (electron/lib/ipc-guard.js), not a per-handler call; this proves it live.
    const hostile = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    try {
      await hostile.loadURL('data:text/html,<p>hostile page</p>');
      const probe = await hostile.webContents.executeJavaScript('(async function(){ var out = {}; var calls = { info: function(){ return window.desktop.info(); }, recents: function(){ return window.desktop.app.recents(); }, builderFlags: function(){ return window.desktop.builder.flags(); }, builderAudit: function(){ return window.desktop.builder.audit(); }, builderNotes: function(){ return window.desktop.builder.notes(); }, sovStatus: function(){ return window.desktop.sovereign.status("sovereignmind"); } }; for (var k in calls) { try { await calls[k](); out[k] = "ANSWERED"; } catch (e) { out[k] = String(e && e.message || e); } } return JSON.stringify(out); })()').then(JSON.parse);
      rec('ipc guard (live): a window with the preload showing a data: page is refused on every probed channel (app info, recents, builder flags/audit/notes, sovereign status)', Object.keys(probe).length === 6 && Object.values(probe).every((v) => /IPC refused/.test(v)), JSON.stringify(probe).slice(0, 300));
      const same = await call('window.desktop.info()');
      rec('ipc guard (live): the same channel still answers the real application page', !!same && same.thrown === undefined, JSON.stringify(same).slice(0, 80));
    } finally { try { hostile.destroy(); } catch (_) { /* gone */ } }
    const f0 = await call(B + '.flags()');
    rec('builder: every flag is off on a fresh data folder, and there is no audit file', f0.ok && f0.flags.mindBrief === false && f0.flags.mindPlan === false && !fs.existsSync(auditFile));
    const input = { project: 'Notes', request: 'Build a small notes app with tags. My key is ' + SECRET, context: { files: ['index.html', 'src/app.js', '.env', 'keys/id_rsa'], deps: ['express'], readme: '# Notes\nA tiny notes app.\napi_key = ' + SECRET + '\n' } };
    const offBrief = await call(B + '.brief(' + JSON.stringify(input) + ')');
    rec('builder: with the flag off a brief request is refused by the main process, nothing is audited, and Mind has no builder channel', offBrief.off === true && !fs.existsSync(auditFile) && !hasChannel());
    nextConfirm = false;
    const declined = await call(B + ".setFlag('mindBrief', true)");
    rec('builder: turning the flag on needs the native confirmation; declining leaves it off and creates no channel', declined.ok && declined.cancelled === true && declined.flags.mindBrief === false && !hasChannel());
    const noAgents = await call(S + '.setEnabled(false)');
    nextConfirm = true;
    const refusedOff = await call(B + ".setFlag('mindBrief', true)");
    rec('builder: with the Sovereign agents switched off the flag cannot be turned on', noAgents.ok && refusedOff.ok === false && /Turn on the Sovereign agents/.test(refusedOff.error || ''));
    await call(S + '.setEnabled(true)');

    // point Mind at the real model, then turn the flag on (this adds the channel and restarts the agent)
    await call(S + ".stop('sovereignmind')");
    const base = readCfg(); delete base.capabilities;
    fs.writeFileSync(cfgFile, JSON.stringify(Object.assign({}, base, { model: MODEL, ollamaUrl: OLLAMA, numCtx: 8192 })));
    const st = await call(S + ".start('sovereignmind')");
    nextConfirm = true;
    const onRes = await call(B + ".setFlag('mindBrief', true)");
    const ch = (readCfg().channels || []).find((c) => c.id === 'builder');
    rec('builder: after confirming, the flag is on and Mind has a dedicated channel: origin "relayed", 48-hex token, different from the owner token; nothing returned to the page contains the token', st.ok && onRes.ok && onRes.flags.mindBrief === true && ch && ch.origin === 'relayed' && /^[0-9a-f]{48}$/.test(ch.token) && ch.token !== fs.readFileSync(path.join(mindHome, 'owner-token'), 'utf8').trim() && !JSON.stringify(onRes).includes(ch.token), onRes.error);
    rec('builder: Mind is running again after the channel was added', (await call(S + ".status('sovereignmind')")).agent.state === 'running');

    // the scoped token opens nothing but the advice route and chat
    const port = global.__sovPorts.sovereignmind;
    const tok = ch && ch.token;
    const probe = async (m, p) => (await fetch('http://127.0.0.1:' + port + p, { method: m, headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }, body: m === 'POST' ? '{}' : undefined })).status;
    const codes = [await probe('GET', '/v1/sessions'), await probe('GET', '/v1/memory'), await probe('GET', '/v1/approvals'), await probe('POST', '/v1/shutdown')];
    rec('builder: the builder token is refused on the owner routes (sessions, memory, approvals, shutdown) in the real app', codes.every((c) => c === 401 || c === 403), codes.join(','));

    // a real brief from the real model
    const t0 = Date.now();
    const brief = await call(B + '.brief(' + JSON.stringify(input) + ')');
    const secs = Math.round((Date.now() - t0) / 1000);
    const adv = brief.advice || {};
    rec('builder: a real brief comes back from the real model, labelled "Planner notes (model-generated)" (' + secs + ' s; structured: ' + adv.structured + ')', brief.ok === true && brief.status === 'done' && brief.label === 'Planner notes (model-generated)' && (adv.structured ? (adv.questions.length + adv.risks.length + adv.outline.length + adv.remembered.length) > 0 : String(adv.text || '').length > 0), JSON.stringify(brief).slice(0, 500));
    const audit = await call(B + '.audit()');
    const rows = (audit.rows || []).filter((r) => r.kind === 'brief');
    const rawAudit = fs.existsSync(auditFile) ? fs.readFileSync(auditFile, 'utf8') : '';
    rec('builder: the call is audited with sizes and a SHA-256 fingerprint; the audit holds no request text, no file name and no secret, and the reply holds no secret', rows.length === 1 && rows[0].outcome === 'done' && /^[0-9a-f]{64}$/.test(rows[0].sha256) && rows[0].stats.droppedFiles === 2 && rows[0].stats.files === 2 && !rawAudit.includes('notes app') && !rawAudit.includes('index.html') && !rawAudit.includes(SECRET) && !JSON.stringify(brief).includes(SECRET), JSON.stringify(rows[0]));
    // advice only: no memory proposal, no approval
    const ownerTok = fs.readFileSync(path.join(mindHome, 'owner-token'), 'utf8').trim();
    const mem = await (await fetch('http://127.0.0.1:' + port + '/v1/memory?status=pending', { headers: { authorization: 'Bearer ' + ownerTok } })).json();
    const memItems = mem.items || mem.memories || mem.entries || [];
    const apr = await call(S + ".approvals('sovereignmind')");
    rec('builder: a brief creates no memory proposal and no approval request (read-only by construction)', Array.isArray(memItems) && memItems.length === 0 && apr.ok && apr.pending.length === 0, JSON.stringify(mem).slice(0, 200));
    const sess = await call(S + ".sessions('sovereignmind')");
    rec('builder: the brief used its own per-project session ("builder:Notes")', sess.ok && sess.sessions.some((s) => s.title === 'builder:Notes'));

    // the page: with the flag on the Welcome screen has the button; with it off, it does not
    await win.loadFile(RENDERER); await sleep(2500);
    await win.webContents.executeJavaScript("window.S.screen = 'welcome'; window.renderAll(); 1"); await sleep(1500);
    const onUi = await win.webContents.executeJavaScript("JSON.stringify({ btn: !!document.getElementById('bldBriefBtn'), gen: !!document.getElementById('genAppBtn') })");
    rec('builder: in the real renderer, with the flag on, the Welcome screen shows the Planner brief button next to Generate', JSON.parse(onUi).btn === true && JSON.parse(onUi).gen === true, onUi);
    await win.webContents.executeJavaScript("(function(){ var ta = document.getElementById('welcomePrompt'); ta.value = 'A tiny notes app with tags'; document.getElementById('bldBriefBtn').click(); return 1; })()");
    let shown = '';
    for (let i = 0; i < 400; i++) { shown = await win.webContents.executeJavaScript("(document.getElementById('bldNotes')||{innerText:''}).innerText"); if (/Planner notes \(model-generated\)|Generating works as usual/.test(shown)) break; await sleep(500); }
    rec('builder: clicking the button in the real page shows the labelled notes panel', /Planner notes \(model-generated\)/.test(shown) && /does not change the plan or the checks/.test(shown), shown.slice(0, 300));
    const kept = await win.webContents.executeJavaScript("String(Engine.FS.read('/.sovereign/planner-notes.md'))");
    rec('builder: nothing was written to the project by showing the notes', kept === 'null');

    /* ---- S2: plan proposal (the brief flag is still on; the plan flag is separate) ---- */
    const planOff = await call(B + '.plan(' + JSON.stringify(input) + ')');
    rec('plan: with the plan flag off (the brief flag on) a plan request is refused by the main process and not audited', planOff.off === true && !(await call(B + '.audit()')).rows.some((r) => r.kind === 'plan'));
    nextConfirm = false;
    const planDeclined = await call(B + ".setFlag('mindPlan', true)");
    rec('plan: turning the plan flag on needs its own native confirmation; declining leaves it off', planDeclined.ok && planDeclined.cancelled === true && planDeclined.flags.mindPlan === false);
    nextConfirm = true;
    const planOn = await call(B + ".setFlag('mindPlan', true)");
    rec('plan: after confirming, the plan flag is on (the brief flag unchanged)', planOn.ok && planOn.flags.mindPlan === true && planOn.flags.mindBrief === true);
    const t1 = Date.now();
    const planRes = await call(B + '.plan(' + JSON.stringify(input) + ')');
    const allowed = ['product', 'architect', 'scaffold', 'design', 'integration', 'test', 'security', 'verify', 'docs'];
    const pt = (planRes.plan && planRes.plan.tasks) || [];
    rec('plan: a real proposal comes back from the real model, validated: only allowed specialists, labelled model-generated (' + Math.round((Date.now() - t1) / 1000) + ' s; ' + pt.length + ' kept, ' + ((planRes.plan && planRes.plan.dropped.length) || 0) + ' discarded)', planRes.ok === true && pt.length > 0 && pt.every((x) => allowed.includes(x.agent) && /^[A-Za-z][A-Za-z0-9_-]*$/.test(x.id) && Object.keys(x).sort().join() === 'agent,dependsOn,id,name') && planRes.label === 'Proposed plan (model-generated)', JSON.stringify(planRes).slice(0, 700));
    const planRows = (await call(B + '.audit()')).rows.filter((r) => r.kind === 'plan');
    const rawAudit2 = fs.readFileSync(auditFile, 'utf8');
    rec('plan: audited with counts and a fingerprint, no step names or request text, and no token in the reply', planRows.length === 1 && planRows[0].outcome === 'done' && typeof planRows[0].accepted === 'number' && /^[0-9a-f]{64}$/.test(planRows[0].sha256) && !rawAudit2.includes('notes app') && !pt.some((x) => rawAudit2.includes(x.name)) && !JSON.stringify(planRes).includes(tok));
    // in the real page
    await win.loadFile(RENDERER); await sleep(2500);
    await win.webContents.executeJavaScript("window.S.screen = 'welcome'; window.renderAll(); 1"); await sleep(1500);
    const files0 = await win.webContents.executeJavaScript('Engine.FS.count()');
    // a 7B model sometimes returns nothing usable: the page is asked up to 3 times and the number of attempts is reported
    let panel = '', attempts = 0;
    while (attempts < 3 && !/Proposed plan \(model-generated\)/.test(panel)) {
      attempts++;
      await win.webContents.executeJavaScript("(function(){ var ta = document.getElementById('welcomePrompt'); ta.value = 'A tiny notes app with tags'; document.getElementById('bldPlanBtn').click(); return 1; })()");
      await sleep(800);
      for (let i = 0; i < 400; i++) { panel = await win.webContents.executeJavaScript("(document.getElementById('bldPlan')||{innerText:''}).innerText"); if (/Proposed plan \(model-generated\)|Generating works as usual/.test(panel)) break; await sleep(500); }
    }
    const files1 = await win.webContents.executeJavaScript('Engine.FS.count()');
    rec('plan: in the real page the proposal appears with "Run this plan", and merely showing it changed no project file', /Proposed plan \(model-generated\)/.test(panel) && /Run this plan/.test(panel) && /Nothing runs until you click/.test(panel) && files0 === files1, 'attempts ' + attempts + '; files ' + files0 + ' -> ' + files1 + '; ' + panel.slice(0, 260).replace(/\n/g, ' | '));
    await win.webContents.executeJavaScript("var rb = document.getElementById('bldPlanRun'); if (rb) rb.click(); 1");
    let result = '';
    for (let i = 0; i < 600; i++) { result = await win.webContents.executeJavaScript("(document.getElementById('bldPlan')||{innerText:''}).innerText"); if (/Result, as reported by the builder|The run stopped/.test(result)) break; await sleep(500); }
    const gone = await win.webContents.executeJavaScript("!document.getElementById('bldPlanRun')");
    rec('plan: only after the click does the builder run; the page then shows each step\'s status as the builder reported it (no claim of its own), and the Run button is gone', /Result, as reported by the builder/.test(result) && gone === true, result.slice(0, 2500).replace(/\n/g, ' | '));
    const planRowsBefore = (await call(B + '.audit()')).rows.filter((r) => r.kind === 'plan').length;
    const planOffRes = await call(B + ".setFlag('mindPlan', false)");
    const planAfter = await call(B + '.plan(' + JSON.stringify(input) + ')');
    rec('plan: turning the plan flag off refuses further proposals, and the channel stays because the brief flag still needs it', planOffRes.ok && planOffRes.flags.mindPlan === false && planAfter.off === true && hasChannel() && (await call(B + '.audit()')).rows.filter((r) => r.kind === 'plan').length === planRowsBefore);

    // off again
    const offRes = await call(B + ".setFlag('mindBrief', false)");
    const oldTok = await fetch('http://127.0.0.1:' + port + '/v1/advise', { method: 'POST', headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }, body: JSON.stringify({ project: 'a', request: 'b' }) });
    rec('builder: turning the flag off removes the channel from Mind and the old token no longer works', offRes.ok && offRes.flags.mindBrief === false && !hasChannel() && oldTok.status === 401, 'status ' + oldTok.status);
    const before = fs.readFileSync(auditFile, 'utf8').split('\n').filter(Boolean).length;
    const after = await call(B + '.brief(' + JSON.stringify(input) + ')');
    rec('builder: with the flag off again a brief is refused and the audit has not grown', after.off === true && fs.readFileSync(auditFile, 'utf8').split('\n').filter(Boolean).length === before);
    await win.loadFile(RENDERER); await sleep(2000);
    await win.webContents.executeJavaScript("window.S.screen = 'welcome'; window.renderAll(); 1"); await sleep(1000);
    rec('builder: the Welcome screen no longer shows the button once the flag is off', (await win.webContents.executeJavaScript("!document.getElementById('bldBriefBtn')")) === true);
  } catch (e) {
    rec('builder acceptance: unexpected error', false, String(e && e.message || e));
  } finally {
    global.__sovUi = undefined;
  }
}

// run a bridge call in the page without waiting for it, and parse its result later
function win_exec(h, expr) { return h.call(expr); }

module.exports = { run, scriptedModel };

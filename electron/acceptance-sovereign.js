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
      const out = path.join(__dirname, '..', 'docs', 'evidence', 'app', 'electron-acceptance.json');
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
    const cl = (await call(S + ".status('sovereignclaw')")).agent;
    rec('SovereignClaw ran alongside Mind the whole time and is still running; stopping it does not stop Mind', cl.state === 'running' && (await call(S + ".stop('sovereignclaw')")).agent.state === 'stopped' && (await call(S + ".status('sovereignmind')")).agent.state === 'running');
  } catch (e) {
    rec('unexpected error', false, String(e && e.message || e));
  }
  await finish();
}

module.exports = { run };

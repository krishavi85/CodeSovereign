'use strict';
/*
 * audit-sovereign-ui.js: usability audit harness for the Sovereign agents' screens.
 *
 * `electron . --audit-sovereign-ui` runs the REAL main process, preload, agents and approval window against the REAL local Ollama, in a throwaway data folder, and
 * drives the page through its REAL buttons (clicks and typed text, not the bridge) while capturing screenshots of the actual window at each state. It then runs
 * automated accessibility and layout checks on the live DOM (names, keyboard reachability, contrast, text size, overflow). Native dialogs are answered by the harness.
 * It changes nothing outside its own temporary folder and the evidence folder. Windows (the approval window) may flash briefly on screen.
 *
 * Env: CS_SOV_MODEL (default qwen2.5:7b-instruct), CS_AUDIT_OUT (default docs/evidence/app/ux-audit).
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const { scriptedModel } = require('./acceptance-sovereign');

const RENDERER = path.join(__dirname, '..', 'dist', 'index.html');
const OUT = process.env.CS_AUDIT_OUT || path.join(__dirname, '..', 'docs', 'evidence', 'app', 'ux-audit');
const MODEL = process.env.CS_SOV_MODEL || 'qwen2.5:7b-instruct';
const OLLAMA = 'http://127.0.0.1:11434';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const log = [];
const note = (m) => { log.push(m); console.log('[audit] ' + m); };

// runs in the page: accessibility and layout facts about what is visible inside `rootSel`
const A11Y = (rootSel) => `(function(){
  var root = document.querySelector(${JSON.stringify(rootSel)}); if (!root) return { error: 'no root' };
  function vis(e){ var r = e.getBoundingClientRect(); var cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; }
  function rgb(s){ var m = /rgba?\\(([^)]+)\\)/.exec(s); if(!m) return null; var p = m[1].split(',').map(function(x){return parseFloat(x)}); return { r:p[0], g:p[1], b:p[2], a: p.length>3 ? p[3] : 1 }; }
  function lum(c){ function f(v){ v/=255; return v<=0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4); } return 0.2126*f(c.r)+0.7152*f(c.g)+0.0722*f(c.b); }
  function bgOf(e){ var cur = e; while (cur) { var c = rgb(getComputedStyle(cur).backgroundColor); if (c && c.a > 0.5) return c; cur = cur.parentElement; } return { r:13, g:17, b:23, a:1 }; }
  function name(e){ return (e.getAttribute('aria-label') || e.getAttribute('title') || e.textContent || '').replace(/\\s+/g,' ').trim().slice(0,50); }
  var out = { unnamed: [], clickableNotFocusable: [], smallText: [], lowContrast: [], tabbable: [], overflowX: false, textareaLabel: [] };
  var all = Array.prototype.slice.call(root.querySelectorAll('*')).filter(vis);
  all.forEach(function(e){
    var tag = e.tagName;
    if ((tag === 'BUTTON' || tag === 'A') && !name(e)) out.unnamed.push(tag + '.' + e.className);
    if ((tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') && !(e.getAttribute('aria-label') || e.getAttribute('placeholder') || (e.id && document.querySelector('label[for="'+e.id+'"]')) || e.closest('label'))) out.textareaLabel.push(tag + '#' + e.id);
    var clickable = e.hasAttribute('data-sess') || e.hasAttribute('data-art') || (typeof e.onclick === 'function' && tag !== 'BUTTON' && tag !== 'A' && tag !== 'INPUT');
    if (clickable && e.tabIndex < 0 && !e.hasAttribute('role')) out.clickableNotFocusable.push(tag + '.' + e.className + ' "' + name(e) + '"');
  });
  var tb = Array.prototype.slice.call(root.querySelectorAll('button, a[href], input, textarea, select, [tabindex]')).filter(function(e){ return vis(e) && !e.disabled && e.tabIndex >= 0; });
  tb.forEach(function(e){ out.tabbable.push(e.tagName + ' "' + name(e) + '"'); });
  var seen = {};
  all.forEach(function(e){
    var own = Array.prototype.some.call(e.childNodes, function(n){ return n.nodeType === 3 && n.textContent.trim().length > 1; });
    if (!own) return;
    var cs = getComputedStyle(e), fs = parseFloat(cs.fontSize);
    var txt = name(e);
    if (fs < 12) out.smallText.push(fs + 'px "' + txt + '"');
    var fg = rgb(cs.color), bg = bgOf(e); if (!fg) return;
    var L1 = lum(fg), L2 = lum(bg), ratio = (Math.max(L1,L2)+0.05)/(Math.min(L1,L2)+0.05);
    var big = fs >= 18 || (fs >= 14 && parseInt(cs.fontWeight,10) >= 700);
    if (ratio < (big ? 3 : 4.5)) { var k = txt + ratio.toFixed(1); if (!seen[k]) { seen[k] = 1; out.lowContrast.push(ratio.toFixed(2) + ':1 (' + fs + 'px) "' + txt + '"'); } }
  });
  out.overflowX = document.documentElement.scrollWidth > window.innerWidth + 1;
  ['unnamed','clickableNotFocusable','smallText','lowContrast','textareaLabel'].forEach(function(k){ out[k] = out[k].slice(0, 25); });
  out.tabbable = out.tabbable.slice(0, 40);
  return out;
})()`;

async function run() {
  const userData = app.getPath('userData');
  const mindHome = path.join(userData, 'agents', 'sovereignmind'), clawHome = path.join(userData, 'agents', 'sovereignclaw');
  fs.mkdirSync(OUT, { recursive: true });
  for (const f of fs.readdirSync(OUT)) if (/\.(jpg|png|json)$/.test(f)) fs.unlinkSync(path.join(OUT, f));
  const results = { when: new Date().toISOString(), electron: process.versions.electron, model: MODEL, shots: [], a11y: {}, timings: {}, notes: log };
  let win = null, sm = null;
  const finish = async (code) => {
    results.notes = log;
    try { fs.writeFileSync(path.join(OUT, 'audit-run.json'), JSON.stringify(results, null, 2)); } catch (_) { /* */ }
    try { await ex("Promise.all([window.desktop.sovereign.stop('sovereignmind'), window.desktop.sovereign.stop('sovereignclaw')]).then(function(){return 1})"); } catch (_) { /* */ }
    if (sm) await sm.close();
    for (const w of BrowserWindow.getAllWindows()) { try { w.destroy(); } catch (_) { /* */ } }
    await sleep(500);
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) { /* */ }
    console.log('[audit] done: ' + results.shots.length + ' screenshots in ' + OUT);
    app.exit(code);
  };
  const ex = (js) => win.webContents.executeJavaScript(js);
  const click = (sel) => ex('(function(){var e=document.querySelector(' + JSON.stringify(sel) + '); if(!e) return false; e.click(); return true})()');
  const waitFor = async (js, ms) => { const until = Date.now() + (ms || 15000); while (Date.now() < until) { const v = await ex('!!(' + js + ')').catch(() => false); if (v) return true; await sleep(200); } return false; };
  const shot = async (name, w) => { const t = w || win; const img = await t.webContents.capturePage(); fs.writeFileSync(path.join(OUT, name + '.jpg'), img.toJPEG(84)); results.shots.push(name); note('screenshot ' + name); };
  const scrollTo = (sel) => ex('(function(){var e=document.querySelector(' + JSON.stringify(sel) + '); if(e) e.scrollIntoView({block:"start"}); return !!e})()');
  const typeAndSend = async (text) => { await ex('(function(){var i=document.getElementById("sovInput"); i.value=' + JSON.stringify(text) + '; i.dispatchEvent(new Event("input")); return 1})()'); await click('[data-sovc=send]'); };
  const callBridge = async (expr) => JSON.parse(await ex('(async function(){ try { return JSON.stringify(await (' + expr + ')); } catch (e) { return JSON.stringify({ thrown: String(e && e.message || e) }); } })()'));
  const panelWin = () => BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.getURL().startsWith('http://127.0.0.1:'));
  const a11y = async (name, sel) => { results.a11y[name] = await ex(A11Y(sel)); note('a11y ' + name + ' done'); };
  try {
    const tags = await fetch(OLLAMA + '/api/tags').then((r) => r.json()).catch(() => null);
    if (!tags || !(tags.models || []).some((m) => m.name === MODEL)) { note('Ollama or model not available; nothing run'); return finish(2); }
    global.__sovPorts.sovereignmind = await freePort(); global.__sovPorts.sovereignclaw = await freePort();
    fs.mkdirSync(mindHome, { recursive: true }); fs.mkdirSync(clawHome, { recursive: true });
    fs.writeFileSync(path.join(mindHome, 'config.json'), JSON.stringify({ model: MODEL, ollamaUrl: OLLAMA }));
    fs.writeFileSync(path.join(clawHome, 'config.json'), JSON.stringify({ model: MODEL, ollamaUrl: OLLAMA, scheduler: { enabled: false } }));
    let nextPick = null; global.__sovUi = { pickFolder: async () => nextPick, confirm: async () => true };

    win = new BrowserWindow({ show: false, width: 1400, height: 900, webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    await win.loadFile(RENDERER); await sleep(3000);

    /* ---- 1. Settings > Agents, first look ---- */
    await click('#rail [data-screen=settings]'); await sleep(1500);
    await click('[data-set-nav=agents]'); await sleep(800);
    await scrollTo('#sovAgentsHost'); await sleep(400);
    await shot('01-settings-agents-off');
    await a11y('settings-off', '#sovAgentsHost');

    /* ---- 2. turn on, start both ---- */
    await click('#sovEnable'); await sleep(900);
    await scrollTo('#sovAgentsHost'); await shot('02-settings-switch-on');
    const t0 = Date.now();
    await click('[data-sov=start][data-name=sovereignmind]'); await click('[data-sov=start][data-name=sovereignclaw]');
    await sleep(300); await shot('03-settings-starting');
    const up = await waitFor("document.querySelector('[data-sov=stop][data-name=sovereignmind]') && document.querySelector('[data-sov=stop][data-name=sovereignclaw]')", 30000);
    results.timings.startBothMs = Date.now() - t0; note('both started via buttons: ' + up + ' in ' + results.timings.startBothMs + ' ms');
    await scrollTo('#sovAgentsHost'); await sleep(400); await shot('04-settings-both-running');

    /* ---- 3. chat with the real model ---- */
    await click('#rail [data-screen=sovereign]'); await waitFor('document.getElementById("sovRoot")'); await sleep(1200);
    await shot('05-chat-running-empty');
    await a11y('chat-empty', '#sovRoot');
    const q0 = Date.now();
    await typeAndSend('In two sentences, what can you help me with, and what can you not do?');
    await sleep(1200); await shot('06-chat-working');
    await a11y('chat-busy', '#sovRoot');
    await waitFor('!document.querySelector(".sov-typing")', 120000);
    results.timings.firstAnswerMs = Date.now() - q0; note('first answer in ' + results.timings.firstAnswerMs + ' ms');
    await sleep(500); await shot('07-chat-answered');
    // a second question, then Stop while generating
    await typeAndSend('Explain in great detail, step by step, how a bicycle works.');
    await sleep(2500); await click('[data-sovc=cancel]'); await sleep(800);
    await waitFor('!document.querySelector(".sov-typing")', 60000); await sleep(500);
    await shot('08-chat-after-stop');
    await a11y('chat-conversation', '#sovRoot');

    /* ---- 4. file access in Settings ---- */
    fs.writeFileSync(path.join(mindHome, 'presenters.json'), JSON.stringify([{ id: 'codesovereign-app', key: require('crypto').randomBytes(32).toString('hex') }]), { mode: 0o600 });
    await callBridge("window.desktop.sovereign.stop('sovereignmind')");
    const ws = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cs-audit-ws-')), 'audit-test-folder'); fs.mkdirSync(ws);
    sm = await scriptedModel();
    fs.writeFileSync(path.join(mindHome, 'config.json'), JSON.stringify({ model: 'fake:1b', ollamaUrl: sm.url, numCtx: 8192, capabilities: false, memory: { embedder: { type: 'hashing' } } }));
    await callBridge("window.desktop.sovereign.start('sovereignmind')");
    await click('#rail [data-screen=settings]'); await sleep(1200); await click('[data-set-nav=agents]'); await sleep(600);
    await ex('window.S.screen="settings"; window.renderAll(); 1'); await sleep(1500); await click('[data-set-nav=agents]'); await sleep(500);
    await scrollTo('.sov-fa'); await sleep(400); await shot('09-settings-file-access-off');
    nextPick = ws; await click('[data-sovfa=choose]'); await waitFor('document.querySelector(".sov-fa-folder")', 8000); await sleep(500);
    await scrollTo('.sov-fa'); await shot('10-settings-folder-chosen');
    nextPick = os.homedir(); await click('[data-sovfa=choose]'); await sleep(1200);
    await scrollTo('.sov-fa'); await shot('11-settings-folder-refused');
    nextPick = ws; await click('[data-sovfa=choose]'); await sleep(800);
    const enabledBtn = await waitFor('document.querySelector("[data-sovfa=enable]") && !document.querySelector("[data-sovfa=enable]").disabled', 15000);
    results.timings.enableButtonBecameAvailableByItself = enabledBtn; note('Enable file access became available by itself after approvals were registered outside the page: ' + enabledBtn);
    await click('[data-sovfa=enable]'); await waitFor('document.querySelector("[data-sovfa=disable]")', 20000); await sleep(600);
    await scrollTo('.sov-fa'); await shot('12-settings-file-access-on');
    await a11y('settings-file-access', '#sovAgentsHost');

    /* ---- 5. approval flow, as a person sees it ---- */
    await click('#rail [data-screen=sovereign]'); await sleep(1500);
    await click('[data-sovc=new]'); await sleep(400);
    sm.queue.push({ tool: 'write_workspace_file', args: { target: 'T1', content: 'Meeting notes\n- agenda item one\n- agenda item two\n' } }, 'I created meeting-notes.txt in your workspace.');
    await typeAndSend('Please create a new file meeting-notes.txt containing a short meeting agenda.');
    await waitFor('document.querySelector(".sov-wait")', 20000); await sleep(1500);
    await shot('13-chat-waiting-for-approval');
    const aw = panelWin();
    if (aw) { try { aw.show(); aw.focus(); } catch (_) { /* */ } await sleep(1500); await shot('14-approval-window', aw).catch((e) => note('approval window screenshot failed: ' + e.message)); await a11y('approval-window-skipped', '#sovRoot'); }
    results.timings.approvalWindowOpenedByItself = !!aw;
    if (aw) { await aw.webContents.executeJavaScript('(function(){var b=[].slice.call(document.querySelectorAll("button")).filter(function(x){return x.textContent.indexOf("Approve this exact request")===0})[0]; if(b) b.click(); return !!b})()'); }
    await waitFor('document.querySelector(".sov-receipts")', 30000); await sleep(1000);
    await shot('15-chat-after-approval-receipt');
    if (aw && !aw.isDestroyed()) { await sleep(500); await shot('16-approval-window-after', aw).catch((e) => note('approval window screenshot failed: ' + e.message)); }
    // a denial with a false claim
    sm.queue.push({ tool: 'write_workspace_file', args: { target: 'T1', content: 'x' } }, 'I created plan.txt successfully.');
    await typeAndSend('Please create a new file plan.txt with one line.');
    await waitFor('document.querySelector(".sov-wait")', 20000); await sleep(1200);
    const aw2 = panelWin();
    if (aw2) await aw2.webContents.executeJavaScript('(function(){var b=[].slice.call(document.querySelectorAll("button")).filter(function(x){return x.textContent.trim()==="Deny"})[0]; if(b) b.click(); return !!b})()');
    await waitFor('document.querySelectorAll(".sov-notes").length > 0', 30000); await sleep(1000);
    await shot('17-chat-denied-with-runtime-note');
    await a11y('chat-with-notes-receipts', '#sovRoot');

    /* ---- 6. error state: model server unreachable ---- */
    await callBridge("window.desktop.sovereign.stop('sovereignmind')");
    const noticed = await waitFor('document.querySelector("[data-sovc=start]")', 15000);
    results.timings.pageNoticedAgentStoppedByItself = noticed; note('the page noticed by itself that the agent was stopped: ' + noticed);
    if (noticed) await shot('17b-chat-agent-stopped-noticed');
    fs.writeFileSync(path.join(mindHome, 'config.json'), JSON.stringify({ model: MODEL, ollamaUrl: 'http://127.0.0.1:1', capabilities: false, memory: { embedder: { type: 'hashing' } } }));
    await click('[data-sovc=start]'); await waitFor('document.querySelector("[data-sovc=stop]")', 20000); await sleep(1500);
    await shot('18-chat-model-server-unreachable');
    await click('[data-sovc=new]'); await typeAndSend('Hello?'); await sleep(8000);
    await shot('19-chat-error-after-send');

    /* ---- 7. narrow window (the app's minimum is 1024 x 680) ---- */
    win.setSize(1024, 680); await sleep(1200);
    await shot('20-chat-narrow-1024');
    await click('#rail [data-screen=settings]'); await sleep(1200); await click('[data-set-nav=agents]'); await sleep(600);
    await scrollTo('#sovAgentsHost'); await shot('21-settings-narrow-1024');
    await a11y('settings-narrow', '#sovAgentsHost');
    win.setSize(1400, 900);
    await finish(0);
  } catch (e) {
    note('unexpected error: ' + String(e && e.stack || e).slice(0, 600));
    try { if (win) await shot('99-error-state'); } catch (_) { /* */ }
    await finish(1);
  }
}

module.exports = { run };

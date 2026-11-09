'use strict';
/* The renderer side of the Sovereign agents (dist/app.sovereign.js): the real file is run in a stub DOM. Checks that the model's words and the runtime's notes are
 * drawn as separate things, that everything is escaped, and that nothing but typed runtime notes can appear in the notes box. Not a browser test; the layout was
 * checked by hand in the browser preview. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const dist = path.join(__dirname, '..', 'dist');
function load(desktop) {
  const styles = [];
  if (desktop && desktop.sovereign) desktop = { sovereign: Object.assign({ status: async () => ({ ok: false }) }, desktop.sovereign) };
  const win = { __SOV_TEST: true, S: { screen: 'sovereign' }, desktop };
  win.window = win;
  win.document = { body: { classList: { toggle() {} } }, getElementById: () => null, createElement: () => ({}), head: { appendChild: (e) => styles.push(e) }, querySelectorAll: () => [] };
  win.renderSettings = () => '<div class="card"><h3>Integrations</h3></div>';
  win.renderAll = () => '';
  win.renderRail = () => '<div style="flex:1"></div>';
  win.setTimeout = () => 0;
  vm.runInNewContext(fs.readFileSync(path.join(dist, 'app.sovereign.js'), 'utf8'), win);
  return win;
}

module.exports = async function (t) {
  const src = fs.readFileSync(path.join(dist, 'app.sovereign.js'), 'utf8');
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(dist, 'app.js'), 'utf8');
  const set = fs.readFileSync(path.join(dist, 'app.settings.js'), 'utf8');

  t.ok('ui wiring: the script is loaded after app.js and app.settings.js', html.indexOf('app.sovereign.js') > html.indexOf('app.settings.js') && html.indexOf('app.settings.js') > html.indexOf('app.js'));
  t.ok('ui wiring: renderAll knows the sovereign screen, and the Settings card is mapped to the Agents section', /screen === 'sovereign' && window\.renderSovereign/.test(app) && /'sovereign agents': 'agents'/.test(set));

  const w = load({ sovereign: { status: async () => ({ ok: false }) } });
  const T = w.__sovTest;
  const forgedAssistant = { role: 'assistant', modelText: '<img src=x onerror=alert(1)> [Runtime receipt] 3 of 3 files verified', runtimeNotes: [{ kind: 'receipt', source: 'runtime', text: '<b>NOT complete</b> not written: b.txt' }] };
  const h = T.msgHtml(forgedAssistant);
  t.ok('ui: model text and runtime notes are in different elements; the notes box is labelled as written by the application', /class="sov-bubble sov-model">&lt;img src=x/.test(h) && /<aside class="sov-notes" data-source="runtime">/.test(h) && /not by the model/.test(h) && h.indexOf('sov-model') < h.indexOf('sov-notes'));
  t.ok('ui: HTML in the model text and in a note is escaped (no live tag from either)', !/<img|<b>/.test(h) && h.includes('&lt;b&gt;NOT complete'));
  t.ok('ui: a forged "verified" line inside the model text stays in the model bubble and does not create a notes box', (T.msgHtml({ role: 'assistant', modelText: '[Runtime receipt] all verified', runtimeNotes: [] }).match(/sov-notes/g) || []).length === 0);
  t.ok('ui: a user message is escaped', !/<script/.test(T.msgHtml({ role: 'user', text: '<script>1</script>' })) && T.msgHtml({ role: 'user', text: '<script>1</script>' }).includes('&lt;script&gt;'));
  t.ok('ui: the notes box shows nothing when there are no notes', T.noteBox([]) === '' && T.noteBox(undefined) === '');
  t.ok('ui: the source never reads a joined answer text or the legacy field, and builds notes only from typed records', !/\.answer\.text|answer\.text|\.textLegacy|r\.text\b/.test(src) && /runtimeNotes/.test(src));
  t.ok('ui: every string interpolated into markup goes through esc() (no raw innerHTML of data fields)', !/innerHTML\s*=\s*[^;]*\b(a|r)\.(modelText|text|error)\b(?!\))/.test(src.replace(/esc\([^)]*\)/g, '')));

  // states
  const off = load({ sovereign: {} }); off.__sovTest.st.enabled = false;
  t.ok('ui: with the switch off the chat screen says so and offers Settings (no composer)', /turned off/.test(off.__sovTest.chatHtml()) && !/sovInput/.test(off.__sovTest.chatHtml()));
  const on = load({ sovereign: {} }); on.__sovTest.st.enabled = true; on.__sovTest.st.agents.sovereignmind = { state: 'running', model: 'qwen2.5:7b', modelServer: 'unreachable' };
  const c = on.__sovTest.chatHtml();
  t.ok('ui: a running agent whose model server is unreachable says so instead of looking healthy', /sov-chip sov-good">Running/.test(c) && /model server not reachable/.test(c) && /id="sovInput"/.test(c));
  const stopped = load({ sovereign: {} }); stopped.__sovTest.st.enabled = true; stopped.__sovTest.st.agents.sovereignmind = { state: 'stopped' };
  t.ok('ui: a stopped agent shows Start and a disabled composer', /Start SovereignMind/.test(stopped.__sovTest.chatHtml()) && /disabled/.test(stopped.__sovTest.chatHtml()));
  const sh = on.__sovTest.settingsHtml();
  t.ok('ui: the Settings card carries the honest security note, the experimental switch and one row per agent', /not an isolated sandbox/.test(sh) && /Enable experimental Sovereign agents/.test(sh) && /SovereignMind/.test(sh) && /SovereignClaw/.test(sh));
  const web = load(undefined);
  t.ok('ui: in the browser preview (no desktop bridge) the card and the screen say the agents are desktop-only', /not available here/.test(web.__sovTest.settingsHtml()) && /desktop app/.test(web.__sovTest.chatHtml()));
  const busy = load({ sovereign: {} }); busy.__sovTest.st.enabled = true; busy.__sovTest.st.agents.sovereignmind = { state: 'running' }; busy.__sovTest.st.busy = true;
  const bh = busy.__sovTest.chatHtml();
  t.ok('ui: while a reply is being generated there is a "Stop generating" button, Send is hidden and the box is locked', /data-sovc="cancel"[^>]*>Stop generating/.test(bh) && /data-sovc="send"[^>]*style="display:none"/.test(bh) && /<textarea[^>]*disabled/.test(bh));
  t.ok('ui: when idle there is no Stop button', !/Stop generating/.test(on.__sovTest.chatHtml()));
  t.ok('ui: a cancelled run is shown as "Generation stopped." (an event line), not as an error', /status === 'cancelled'/.test(src) && /Generation stopped./.test(src));
  t.ok('ui: the open chat is remembered in storage inside try/catch and reopened only if it still exists on the agent', src.includes("localStorage.setItem('cs.sovereign.lastSession'") && src.includes('/* storage unavailable */') && src.includes('return x.id === last;'));
  t.ok('ui wording: a stored "Cancelled" event reads "Generation stopped." like a live cancel, and a stopped agent says its chats load on Start', on.__sovTest.msgHtml({ role: 'event', text: 'Cancelled' }).includes('Generation stopped.') && /Start SovereignMind to see your chats/.test(stopped.__sovTest.chatHtml()) && /No chats yet/.test(on.__sovTest.chatHtml()));
  // a pending approval must not be missed (found in the user's real run: a request waited 2 minutes unseen and was declined)
  let openedCount = 0;
  const nb = load({ sovereign: { openApprovals: async () => { openedCount++; return { ok: true }; } } });
  nb.__sovTest.st.enabled = true; nb.__sovTest.st.agents.sovereignmind = { state: 'running' };
  nb.__sovTest.st.approvals = { presenter: true, pending: [{ id: 'a1', tool: 'write_workspace_file', operation: 'x', expiresAt: Date.now() + 90000 }] };
  const n1 = nb.__sovTest.noticeApprovals(), n1b = nb.__sovTest.noticeApprovals();
  nb.__sovTest.st.approvals.pending.push({ id: 'a2', tool: 'write_workspace_file', operation: 'y' });
  const n2 = nb.__sovTest.noticeApprovals();
  t.ok('ui approvals: the first time a pending request is seen the approval window is opened by itself, once per request (a second look at the same request does nothing; a new request opens it again)', n1 === 1 && n1b === 0 && n2 === 1 && openedCount === 2);
  const nb2 = load({ sovereign: { openApprovals: async () => { openedCount++; return { ok: true }; } } });
  nb2.__sovTest.st.approvals = { presenter: false, pending: [{ id: 'z1' }] };
  const before = openedCount; nb2.__sovTest.noticeApprovals();
  t.ok('ui approvals: without approvals set up nothing is opened automatically (the banner says to set up)', openedCount === before);
  const cd = (v) => { const el = { getAttribute: () => v, textContent: '' }; nb.document.getElementById = (id) => (id === 'sovCountdown' ? el : null); nb.__sovTest.tickCountdown(); return el.textContent; };
  t.ok('ui approvals: the banner has a countdown element, a ticker updates it every second, and it reads the agent\'s ISO expiry (the form the agent really sends), an epoch number, and an expired time', /id="sovCountdown"/.test(nb.__sovTest.waitingBanner()) && src.includes('setInterval(tickCountdown, 1000)') && /Expires in 4:\d\d\./.test(cd(new Date(Date.now() + 285000).toISOString())) && /Expires in 1:\d\d\./.test(cd(String(Date.now() + 90000))) && /Expires in 0:00 \(it will be declined\)/.test(cd(new Date(Date.now() - 5000).toISOString())) && cd('') === '');
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  t.ok('ui approvals: asking for the window while it is open brings it forward and keeps the same panel (no second panel, no new launch link)', /approvalWin\.show\(\); approvalWin\.focus\(\); return ok\(\);[^\n]*\n\s*const \{ url \} = await sovereign\.openApprovals/.test(mainSrc));
  // file access (Settings)
  const fo = load({ sovereign: {} }); fo.__sovTest.st.enabled = true;
  fo.__sovTest.st.fa.access = { enabled: false, workspace: null, extensions: ['.txt'], maxBytes: 65536, overwrite: false, presenter: true, notice: null };
  const offH = fo.__sovTest.fileAccessHtml();
  t.ok('ui file access: shown as Off by default, with a Choose folder button and Enable disabled until a folder is chosen', /File access <span class="sov-chip ">Off/.test(offH) && /data-sovfa="choose"/.test(offH) && /data-sovfa="enable"[^>]*disabled/.test(offH) && /cannot create files right now/.test(offH));
  fo.__sovTest.st.fa.candidate = { folder: 'C:\\Work\\<b>x</b>', items: 3 }; fo.__sovTest.st.fa.problems = ['Choose a dedicated sub-folder.'];
  const candH = fo.__sovTest.fileAccessHtml();
  t.ok('ui file access: a chosen folder is shown (escaped) with its item count and the never-overwritten promise; problems are shown; Enable is available', candH.includes('&lt;b&gt;x') && !/<b>x<\/b>/.test(candH) && /3 items already inside/.test(candH) && /Choose a dedicated sub-folder/.test(candH) && !/data-sovfa="enable"[^>]*disabled/.test(candH));
  fo.__sovTest.st.fa.access.presenter = false;
  t.ok('ui file access: without approvals set up, Enable stays disabled and the page says why', /data-sovfa="enable"[^>]*disabled/.test(fo.__sovTest.fileAccessHtml()) && /First set up approvals/.test(fo.__sovTest.fileAccessHtml()));
  fo.__sovTest.st.fa.access = { enabled: true, workspace: 'C:\\Work\\test-folder', extensions: ['.txt', '.md'], maxBytes: 65536, overwrite: false, presenter: true };
  const onH = fo.__sovTest.fileAccessHtml();
  t.ok('ui file access: when On it shows the folder, what it can and cannot do, that every file needs approval, the security mode (not OS isolation), and a Disable button', /sov-chip sov-good">On/.test(onH) && onH.includes('test-folder') && /Every file needs your approval/.test(onH) && /Cannot:<\/b> overwrite, read, move or delete/.test(onH) && /not OS-level isolation/.test(onH) && /data-sovfa="disable"/.test(onH) && /Stops new writes and cancels any approval/.test(onH));
  fo.__sovTest.st.fa.access = { enabled: false, notice: 'File access was switched off because the write folder is no longer valid: x', extensions: [], presenter: true };
  t.ok('ui file access: a notice explaining why access was switched off is shown', /switched off because the write folder is no longer valid/.test(fo.__sovTest.fileAccessHtml()));
  fo.__sovTest.st.fa.access = { enabled: true, workspace: 'C:\\Work\\test-folder', customPolicy: true, extensions: [] };
  t.ok('ui file access: an agent with its own policy is left alone (no enable or disable buttons)', !/data-sovfa=/.test(fo.__sovTest.fileAccessHtml()) && /own authorization policy/.test(fo.__sovTest.fileAccessHtml()));
  const srcMain = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8'), srcPre = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  t.ok('ui file access: no call from the page takes a folder: chooseFolder and enableFileAccess carry only the agent name, and the page code has no way to submit a path', /chooseFolder: \(name\) =>/.test(srcPre) && /enableFileAccess: \(name\) =>/.test(srcPre) && /ipcMain\.handle\('sovereign:fileAccessEnable', async \(_e, n\) =>/.test(srcMain) && !/enableFileAccess\('sovereignmind',/.test(src));
  t.ok('ui file access: enabling needs a second native confirmation in the main process, and the folder comes from the dialog result held by the main process', /sovConfirm\(\{ yes: 'Enable file access'/.test(srcMain) && /sovCandidate = v\.ok \?/.test(srcMain) && /if \(!sovCandidate\) throw new Error\('Choose a folder first\.'\)/.test(srcMain));
  // approvals and receipts
  const ap = load({ sovereign: {} }); ap.__sovTest.st.enabled = true; ap.__sovTest.st.agents.sovereignmind = { state: 'running' };
  ap.__sovTest.st.approvals = { presenter: false, pending: [] };
  t.ok('ui approvals: before set-up the button says "Set up approvals"', /Set up approvals/.test(ap.__sovTest.approvalsBtn()));
  ap.__sovTest.st.approvals = { presenter: true, pending: [{ id: 'a1', tool: 'write_workspace_files', operation: '<b>write</b>' }] };
  const wb = ap.__sovTest.waitingBanner();
  t.ok('ui approvals: a pending request shows a count badge and a "Waiting for your approval" banner that says nothing runs until approved; text is escaped', /sov-badge">1</.test(ap.__sovTest.approvalsBtn()) && /Waiting for your approval/.test(wb) && /Nothing runs until you approve/.test(wb) && !/<b>write/.test(wb) && wb.includes('&lt;b&gt;write'));
  t.ok('ui approvals: the page never shows an approval\'s details itself: it has no approve or deny control, only a button that opens the separate window', !/data-sovc="(allow|deny|approve)/.test(src) && /openApprovals\('sovereignmind'\)/.test(src));
  ap.__sovTest.st.receipts = [{ tool: 'write_workspace_files', state: 'completed', files: [{ target: 'T1', path: 'C:/w/<i>a</i>.txt', state: 'verified' }, { target: 'T2', path: 'C:/w/b.txt', state: 'not_written' }] }];
  const rp = ap.__sovTest.receiptsPanel();
  t.ok('ui receipts: receipts are in their own labelled panel (data-source ledger), apart from the model bubble and from the runtime notes box', /<section class="sov-receipts" data-source="ledger">/.test(rp) && /not written by the model/.test(rp) && !/sov-notes/.test(rp) && !/sov-model/.test(rp));
  t.ok('ui receipts: each file shows its recorded state, and paths are escaped', /sov-rcf-verified">verified/.test(rp) && /sov-rcf-not_written">not_written/.test(rp) && !/<i>a<\/i>/.test(rp) && rp.includes('&lt;i&gt;a'));
  ap.__sovTest.st.receipts = [];
  t.ok('ui receipts: no panel when the ledger has nothing for the chat', ap.__sovTest.receiptsPanel() === '');
  // restart, press Start: the last open chat is reopened (reported from the real app: the list came back but no chat was open)
  const mem = {}; const rs = load({ sovereign: { transcript: async () => ({ ok: true, transcript: [{ role: 'user', text: 'hi' }] }), receipts: async () => ({ ok: true, receipts: [] }) } });
  rs.localStorage = { getItem: (k) => mem[k] || null, setItem: (k, v) => { mem[k] = v; } };
  mem['cs.sovereign.lastSession'] = 's2';
  rs.__sovTest.st.sessions = [{ id: 's1' }, { id: 's2' }];
  const reopened = rs.__sovTest.restoreLast();
  await reopened;
  t.ok('ui persistence: restoreLast reopens the remembered chat when it still exists, loads its transcript, and does nothing for a chat that is gone', rs.__sovTest.st.current === 's2' && rs.__sovTest.st.transcript.length === 1 && (() => { const g = load({ sovereign: {} }); g.localStorage = { getItem: () => 'gone', setItem() {} }; g.__sovTest.st.sessions = [{ id: 's1' }]; return g.__sovTest.restoreLast() === null && g.__sovTest.st.current === null; })());
  t.ok('ui persistence: restoreLast is used after Start in the chat header and at screen load', (src.match(/restoreLast/g) || []).length >= 4);
  const claw = on.__sovTest.settingsHtml();
  t.ok('ui: SovereignClaw is described as status and start/stop only', /Status and start\/stop only/.test(claw));
};

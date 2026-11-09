/* =====================================================================
   app.sovereign.js  -  the experimental Sovereign agents in the desktop app.
     1. Settings > Agents: a card to turn them on, and Start / Stop with a real status for SovereignMind and SovereignClaw.
     2. A "Sovereign" chat screen for SovereignMind. The model's words and the runtime's notes are DIFFERENT things on screen:
        the notes come from the agent as typed records (source "runtime") and are drawn in their own labelled box; the joined legacy
        text is never used, and everything is escaped.
   The page gets status and a chat bridge over IPC (window.desktop.sovereign); it never sees a token or a path.
   These agents run as the signed-in Windows user. That is stated on screen: it is not OS isolation.
   ===================================================================== */
(function () {
  'use strict';
  var NAMES = ['sovereignmind', 'sovereignclaw'];
  var LABEL = { sovereignmind: 'SovereignMind', sovereignclaw: 'SovereignClaw' };
  var BLURB = {
    sovereignmind: 'Memory-backed assistant with approvals and receipts. Chat is available here.',
    sovereignclaw: 'Personal-automation runtime (scheduler, gateway, channels). Status and start/stop only in this version.'
  };
  var st = { rev: {}, statusPoll: null, workTick: null, busySince: 0, seen: {}, tick: null, fa: { access: null, candidate: null, problems: [], busy: '' }, approvals: { presenter: false, pending: [] }, receipts: [], poll: null, enabled: false, agents: {}, sessions: [], current: null, transcript: [], busy: false, error: '', draft: '', loaded: false, settingsBusy: '' };

  function api() { return window.desktop && window.desktop.sovereign ? window.desktop.sovereign : null; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function $(id) { return document.getElementById(id); }

  /* ---------------- state ---------------- */
  // A status read that was started BEFORE an action finished must not overwrite the result of that action (it would show the old state): every action bumps a per-agent revision, and a refresh applies
  // its answer only if the revision has not moved since it started.
  function bump(n) { st.rev[n] = (st.rev[n] || 0) + 1; }
  function signature() { return JSON.stringify([st.enabled, NAMES.map(function (n) { var a = st.agents[n] || {}; return [a.state, a.model, a.modelServer]; }), st.fa.access && [st.fa.access.enabled, st.fa.access.workspace, st.fa.access.presenter, st.fa.access.live, st.fa.access.notice]]); }
  function refresh() {
    var a = api();
    if (!a) return Promise.resolve();
    var revs = {}; NAMES.concat(['fa']).forEach(function (n) { revs[n] = st.rev[n] || 0; });
    return Promise.all(NAMES.map(function (n) { return a.status(n).then(function (r) { if (r && r.ok && (st.rev[n] || 0) === revs[n]) { st.agents[n] = r.agent; st.enabled = !!r.agent.enabled; } }, function () { /* ignore */ }); })).then(function () { return a.fileAccess ? a.fileAccess('sovereignmind').then(function (r) { if (r && r.ok && (st.rev.fa || 0) === revs.fa) { st.fa.access = r.access; if (!r.candidate) st.fa.candidate = null; } }, function () { /* not available */ }) : null; }).then(function () { st.loaded = true; });
  }
  // While the Settings or Sovereign screen is open, the real state of the agents is re-read every few seconds, so a chip never keeps saying Running for an agent that has stopped (or the reverse).
  function startStatusPoll() {
    if (st.statusPoll) return;
    st.statusPoll = setInterval(function () {
      if (!window.S || (S.screen !== 'settings' && S.screen !== 'sovereign') || !api() || !st.enabled || st.settingsBusy || st.fa.busy) return;
      var before = signature();
      refresh().then(function () { if (signature() !== before) { repaint(); if (S.screen === 'sovereign' && st.agents.sovereignmind && st.agents.sovereignmind.state === 'running') { startPolling(); } } });
    }, 4000);
  }
  function repaint() {
    if (window.S && S.screen === 'settings') paintSettings();
    if (window.S && S.screen === 'sovereign') paintChat();
    if (window.renderRail && $('rail')) { var rl = $('rail'); rl.outerHTML = window.renderRail(); bindRail(); }
  }
  function bindRail() { var b = document.querySelectorAll('#rail [data-screen]'); /* the app's own handler binds the buttons after renderAll; for a repaint we bind here */ Array.prototype.forEach.call(b, function (el) { if (el.__sov) return; el.__sov = true; el.addEventListener('click', function () { if (window.S && el.dataset.screen === 'sovereign') { S.screen = 'sovereign'; if (window.renderAll) renderAll(); } }); }); }

  /* ---------------- Settings card ---------------- */
  function chip(a) {
    var s = a ? a.state : 'unknown';
    var map = { running: ['Running', 'good'], stopped: ['Stopped', 'idle'], unhealthy: ['Not responding', 'bad'], not_installed: ['Not in this build', 'idle'], unknown: ['Checking…', 'idle'] };
    var m = map[s] || map.unknown;
    return '<span class="sov-chip sov-' + m[1] + '">' + esc(m[0]) + '</span>';
  }
  function agentRow(n) {
    var a = st.agents[n], busy = st.settingsBusy === n, run = a && a.state === 'running';
    var detail = '';
    if (a && a.state === 'running') detail = (a.model ? 'Model ' + esc(a.model) + ' · ' : '') + (a.modelServer === 'unreachable' ? '<span class="sov-warn">model server not reachable (start Ollama)</span>' : a.modelServer === 'reachable' ? 'model server reachable' : '');
    else if (a && a.reason) detail = esc(a.reason);
    var btn = !a || a.state === 'not_installed' ? '' : (run
      ? '<button class="cs-btn cs-btn-ghost sov-btn" data-sov="stop" data-name="' + n + '"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Stopping…' : 'Stop') + '</button>'
      : '<button class="cs-btn cs-btn-primary sov-btn" data-sov="start" data-name="' + n + '"' + (busy || !st.enabled ? ' disabled' : '') + ' title="' + (st.enabled ? '' : 'Turn on the experimental switch first') + '">' + (busy ? 'Starting…' : 'Start') + '</button>');
    return '<div class="sov-row"><div class="sov-row-main"><div class="sov-name">' + esc(LABEL[n]) + ' ' + chip(a) + '</div><div class="sov-desc">' + esc(BLURB[n]) + '</div>' + (detail ? '<div class="sov-detail">' + detail + '</div>' : '') + '</div><div>' + btn + '</div></div>';
  }
  function faBasename(p) { var s = String(p || '').replace(/[\\/]+$/, ''); var i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')); return i >= 0 ? s.slice(i + 1) : s; }
  function fileAccessHtml() {
    var fa = st.fa, a = fa.access;
    if (!a) return '';
    var on = a.enabled === true, busy = !!fa.busy;
    var head = '<div class="sov-fa-h"><div class="sov-name">File access <span class="sov-chip ' + (on ? 'sov-good' : '') + '">' + (on ? 'On' : 'Off') + '</span></div><div class="sov-desc">Lets SovereignMind create new text files in one folder you choose. Off by default.</div></div>';
    var notice = a.notice ? '<div class="sov-warnbox">' + esc(a.notice) + '</div>' : '';
    if (a.customPolicy) return '<div class="sov-fa">' + head + '<div class="sov-warnbox">This agent has its own authorization policy, so the app does not manage file access for it.</div></div>';
    var body;
    if (on) {
      body = '<div class="sov-fa-folder"><span class="sov-fa-label">Folder</span><code>' + esc(a.workspace) + '</code></div>' +
        '<ul class="sov-fa-list"><li><b>Can:</b> create new files ending in ' + esc((a.extensions || []).join(', ')) + ', up to ' + Math.round((a.maxBytes || 65536) / 1024) + ' KB each, inside this folder only.</li>' +
        '<li><b>Every file needs your approval</b> in the approval window, which shows the exact file and content first.</li>' +
        '<li><b>Cannot:</b> overwrite, read, move or delete files, or write anywhere else. Existing files are never replaced.</li>' +
        '<li><b>Security mode:</b> application-level controls. The agent runs as your Windows account, so this is not OS-level isolation. Use a dedicated folder.</li></ul>' +
        '<div class="sov-fa-actions"><button class="cs-btn cs-btn-ghost sov-btn sov-danger" data-sovfa="disable"' + (busy ? ' disabled' : '') + '>' + (fa.busy === 'disable' ? 'Disabling…' : 'Disable file access') + '</button><span class="sov-desc">Stops new writes and cancels any approval that is waiting.</span></div>';
    } else {
      var c = fa.candidate;
      var probs = fa.problems && fa.problems.length ? '<div class="sov-warnbox">' + fa.problems.map(esc).join('<br>') + '</div>' : '';
      var cand = c ? '<div class="sov-fa-folder"><span class="sov-fa-label">Chosen</span><code>' + esc(c.folder) + '</code><span class="sov-desc">' + (c.items ? c.items + ' items already inside; they will never be overwritten.' : 'Empty folder.') + '</span></div>' : '';
      var need = !a.presenter ? '<div class="sov-desc">Every write needs your approval in the approval window, so approvals have to be set up first. <button class="cs-btn cs-btn-ghost sov-btn" data-sovfa="approvals"' + (busy ? ' disabled' : '') + '>Set up approvals…</button></div>' : '';
      body = '<div class="sov-desc">SovereignMind cannot create files right now.</div>' + cand + probs + need +
        '<div class="sov-fa-actions"><button class="cs-btn cs-btn-ghost sov-btn" data-sovfa="choose"' + (busy ? ' disabled' : '') + '>' + (c ? 'Choose a different folder…' : 'Choose folder…') + '</button>' +
        '<button class="cs-btn cs-btn-primary sov-btn" data-sovfa="enable"' + (!c || !a.presenter || busy ? ' disabled' : '') + '>' + (fa.busy === 'enable' ? 'Enabling…' : 'Enable file access…') + '</button></div>';
    }
    return '<div class="sov-fa">' + head + notice + body + '</div>';
  }
  function settingsHtml() {
    if (!api()) return '<div id="sovAgentsHost"><div class="card sov-card"><h3 class="cs-h3">Sovereign agents (experimental)</h3><div class="sov-desc">SovereignMind and SovereignClaw run in the desktop app. This is the browser preview, so they are not available here.</div></div></div>';
    return '<div id="sovAgentsHost"><div class="card sov-card"><h3 class="cs-h3">Sovereign agents (experimental)</h3>' +
      '<div class="sov-desc" style="margin-bottom:12px">Local agents that run on this computer. Off by default. When turned on they start only when you press Start, and they stop when you quit the app.</div>' +
      '<label class="sov-toggle"><input type="checkbox" id="sovEnable"' + (st.enabled ? ' checked' : '') + '><span>Enable experimental Sovereign agents</span></label>' +
      '<div class="sov-rows">' + NAMES.map(agentRow).join('') + '</div>' + fileAccessHtml() +
      '<div class="sov-note"><b>Security note.</b> These agents run as your Windows account. Other programs running as you can read their files and credentials, so this is not an isolated sandbox. File writing is off unless you turn on File access below; Telegram and webhooks stay off. They need a local model server (Ollama) to answer.</div>' +
      '</div></div>';
  }
  function paintSettings() {
    var h = $('sovAgentsHost'); if (!h) return;
    var sec = h.getAttribute('data-set-sec'), disp = h.style.display;
    h.outerHTML = settingsHtml();
    var n = $('sovAgentsHost'); if (n) { n.__b = true; if (sec) { n.setAttribute('data-set-sec', sec); n.style.display = disp; } }
    bindSettings();
  }
  function bindSettings() {
    var h = $('sovAgentsHost'); if (!h) return;
    var en = $('sovEnable');
    if (en) en.onchange = function () { api().setEnabled(en.checked).then(function () { return refresh(); }).then(repaint); };
    Array.prototype.forEach.call(h.querySelectorAll('[data-sovfa]'), function (b) {
      b.onclick = function () {
        var act = b.getAttribute('data-sovfa'), a = api();
        if (act === 'approvals') {
          st.fa.busy = 'approvals'; paintSettings();
          a.enableApprovals('sovereignmind').then(function (r) {
            st.fa.busy = '';
            if (r && r.ok && r.presenter) { if (window.toast) toast('Approvals are set up', '#34d399'); }
            else if (r && !r.ok && window.toast) toast(r.error || 'Approvals were not set up', '#f59e0b');
            return refresh();
          }).then(repaint, function () { st.fa.busy = ''; repaint(); });
        } else if (act === 'choose') {
          a.chooseFolder('sovereignmind').then(function (r) { if (r && r.ok) { st.fa.candidate = r.candidate; st.fa.problems = r.problems || []; } else if (window.toast) toast((r && r.error) || 'Could not open the folder picker', '#f59e0b'); paintSettings(); });
        } else if (act === 'enable') {
          st.fa.busy = 'enable'; paintSettings();
          a.enableFileAccess('sovereignmind').then(function (r) {
            st.fa.busy = '';
            if (r && r.ok && r.access) { bump('fa'); st.fa.access = r.access; st.fa.candidate = null; st.fa.problems = []; if (window.toast) toast('File access is on for the folder you chose', '#34d399'); }
            else if (r && !r.ok && window.toast) toast(r.error || 'File access was not enabled', '#f59e0b');
            return refresh();
          }).then(repaint, function () { st.fa.busy = ''; repaint(); });
        } else if (act === 'disable') {
          st.fa.busy = 'disable'; paintSettings();
          a.disableFileAccess('sovereignmind').then(function (r) { st.fa.busy = ''; if (r && r.ok) { bump('fa'); st.fa.access = r.access; if (window.toast) toast('File access is off. Pending approvals were cancelled.', '#34d399'); } else if (window.toast) toast((r && r.error) || 'Could not disable file access', '#f59e0b'); return refresh(); }).then(repaint, function () { st.fa.busy = ''; repaint(); });
        }
      };
    });
    Array.prototype.forEach.call(h.querySelectorAll('[data-sov]'), function (b) {
      b.onclick = function () {
        var n = b.getAttribute('data-name'), act = b.getAttribute('data-sov');
        st.settingsBusy = n; st.error = ''; paintSettings();
        api()[act](n).then(function (r) {
          st.settingsBusy = '';
          if (r && r.ok) { bump(n); st.agents[n] = r.agent; } else if (window.toast) toast((LABEL[n] || n) + ': ' + (r && r.error || 'failed'), '#f59e0b');
          repaint();
        }, function (e) { st.settingsBusy = ''; if (window.toast) toast(String(e && e.message || e), '#f59e0b'); repaint(); });
      };
    });
  }

  /* ---------------- chat screen ---------------- */
  function noteBox(notes) {
    if (!notes || !notes.length) return '';
    return '<aside class="sov-notes" data-source="runtime"><div class="sov-notes-h"><span class="sov-shield">&#9873;</span> Runtime notes <span class="sov-notes-sub">written by the application from its own records, not by the model</span></div>' +
      notes.map(function (n) { var tx = String(n.text == null ? '' : n.text).trim(); if (tx.charAt(0) === '[' && tx.charAt(tx.length - 1) === ']') tx = tx.slice(1, -1); return '<div class="sov-note-item" data-kind="' + esc(n.kind) + '">' + esc(tx) + '</div>'; }).join('') + '</aside>';
  }
  function msgHtml(m) {
    if (m.role === 'user') return '<div class="sov-msg sov-user"><div class="sov-bubble">' + esc(m.text) + '</div></div>';
    if (m.role === 'assistant') return '<div class="sov-msg sov-asst"><div class="sov-who">SovereignMind</div><div class="sov-bubble sov-model">' + esc(m.modelText) + '</div>' + noteBox(m.runtimeNotes) + '</div>';
    if (m.role === 'event') return '<div class="sov-event">' + esc(m.text === 'Cancelled' ? 'Generation stopped.' : m.text) + '</div>';
    return '';
  }
  function approvalsBtn() {
    var n = st.approvals.pending.length;
    var label = !st.approvals.presenter ? 'Set up approvals' : (n ? 'Review approvals' : 'Approvals');
    return '<button class="cs-btn ' + (n ? 'cs-btn-primary' : 'cs-btn-ghost') + ' sov-btn" data-sovc="approvals" title="Approvals open in a separate, isolated window">' + esc(label) + (n ? ' <span class="sov-badge">' + n + '</span>' : '') + '</button>';
  }
  function waitingBanner() {
    var n = st.approvals.pending.length, p = st.approvals.pending[0] || {};
    return '<div class="sov-wait" role="status"><b>Waiting for your approval.</b> ' + (n === 1 ? 'SovereignMind asked to run ' + esc(p.tool || 'an action') + (p.operation ? ' (' + esc(p.operation) + ')' : '') + '.' : n + ' requests are waiting.') + ' Nothing runs until you approve it.<span id="sovCountdown" class="sov-count" data-exp="' + esc(p.expiresAt || '') + '"></span> <button class="cs-btn cs-btn-primary sov-btn" data-sovc="approvals">' + (st.approvals.presenter ? 'Open approval window' : 'Set up approvals') + '</button></div>';
  }
  function receiptsPanel() {
    if (!st.receipts.length) return '';
    return '<section class="sov-receipts" data-source="ledger"><div class="sov-receipts-h">Execution receipts <span class="sov-rc-sub">recorded by the application\'s own ledger for this chat; not written by the model</span></div>' +
      st.receipts.map(function (r) {
        return '<div class="sov-rc"><div class="sov-rc-top"><span class="sov-rc-tool">' + esc(r.tool) + '</span> <span class="sov-chip sov-rc-' + esc(r.state) + '">' + esc(r.state) + '</span></div>' +
          (r.files && r.files.length ? '<ul class="sov-rc-files">' + r.files.map(function (x) { return '<li><span class="sov-chip sov-rcf-' + esc(x.state) + '">' + esc(x.state) + '</span> ' + esc(x.path || x.target) + '</li>'; }).join('') + '</ul>' : '') + '</div>';
      }).join('') + '</section>';
  }
  function loadReceipts() { if (!st.current) { st.receipts = []; return Promise.resolve(); } return api().receipts('sovereignmind', st.current).then(function (r) { st.receipts = r && r.ok ? r.receipts : []; }, function () { st.receipts = []; }); }
  // A request that needs the person must not be missed: the first time a pending request is seen, the approval window opens by itself (once per request). The window is the same isolated
  // window as the Approvals button; the page still cannot approve anything.
  function noticeApprovals() {
    var fresh = st.approvals.pending.filter(function (p) { return p && p.id && !st.seen[p.id]; });
    fresh.forEach(function (p) { st.seen[p.id] = true; });
    if (fresh.length && st.approvals.presenter && api() && api().openApprovals) api().openApprovals('sovereignmind').then(function (x) { if (x && !x.ok) { st.error = x.error || 'The approval window could not be opened'; paintChat(); } }, function () { /* shown by the banner */ });
    return fresh.length;
  }
  function tickWork() { var el = $('sovWork'); if (!el || !st.busySince) return; var s = Math.round((Date.now() - st.busySince) / 1000); el.textContent = s + ' s' + (s >= 20 ? ' · a larger model can take a while; you can press Stop generating' : ''); }
  function stopWorkTick() { if (st.workTick) { clearInterval(st.workTick); st.workTick = null; } st.busySince = 0; }
  function tickCountdown() { var el = $('sovCountdown'); if (!el) return; var raw = String(el.getAttribute('data-exp') || ''); var exp = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw); if (!exp) { el.textContent = ''; return; } var s = Math.max(0, Math.round((exp - Date.now()) / 1000)); el.textContent = ' Expires in ' + Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2) + (s === 0 ? ' (it will be declined)' : '') + '.'; }
  function loadApprovals() { return api().approvals('sovereignmind').then(function (r) { if (r && r.ok) { st.approvals = { presenter: !!r.presenter, pending: r.pending || [] }; noticeApprovals(); } }, function () { /* agent not running */ }); }
  function startPolling() {
    if (st.poll) return;
    st.poll = setInterval(function () {
      if (!window.S || S.screen !== 'sovereign' || !api() || !st.enabled || !st.agents.sovereignmind || st.agents.sovereignmind.state !== 'running') { stopPolling(); return; }
      var before = st.approvals.pending.length;
      loadApprovals().then(function () { if (st.approvals.pending.length !== before) paintChat(); });
    }, 2500);
    if (!st.tick) st.tick = setInterval(tickCountdown, 1000);
  }
  function stopPolling() { if (st.poll) { clearInterval(st.poll); st.poll = null; } if (st.tick) { clearInterval(st.tick); st.tick = null; } }
  function chatHtml() {
    var a = st.agents.sovereignmind, run = a && a.state === 'running';
    if (!api()) return '<div class="sov-empty"><h2>Sovereign</h2><p>SovereignMind chat is available in the desktop app.</p></div>';
    var head = '<div class="sov-head"><div><div class="sov-title">SovereignMind ' + chip(a) + '</div><div class="sov-sub">' + (run ? (a.model ? 'Model ' + esc(a.model) : 'Running') + (st.fa.access && st.fa.access.enabled ? ' · <span class="sov-chip sov-good">Files: ' + esc(faBasename(st.fa.access.workspace)) + '</span>' : '') + (a.modelServer === 'unreachable' ? ' · <span class="sov-warn">model server not reachable</span>' : '') : 'Experimental agent. Start it to chat.') + '</div></div>' +
      '<div class="sov-head-btns">' + (run ? approvalsBtn() + '<button class="cs-btn cs-btn-ghost sov-btn" data-sovc="stop" title="Stops the SovereignMind agent (not just the current answer)">Stop agent</button>' : '<button class="cs-btn cs-btn-primary sov-btn" data-sovc="start"' + (st.settingsBusy === 'sovereignmind' ? ' disabled' : '') + '>' + (st.settingsBusy === 'sovereignmind' ? 'Starting…' : 'Start SovereignMind') + '</button>') + '</div></div>';
    if (!st.enabled) return '<div class="sov-wrap">' + head + '<div class="sov-empty"><p>The experimental Sovereign agents are turned off.</p><button class="cs-btn cs-btn-primary" data-sovc="settings">Open Settings</button></div></div>';
    var list = '<div class="sov-side"><button class="cs-btn cs-btn-primary sov-btn" data-sovc="new"' + (run ? '' : ' disabled') + '>New chat</button><div class="sov-sessions">' +
      (st.sessions.length ? st.sessions.map(function (s) { return '<button type="button" class="sov-sess' + (st.current === s.id ? ' active' : '') + '" data-sess="' + esc(s.id) + '"' + (st.current === s.id ? ' aria-current="true"' : '') + ' title="' + esc(s.title || 'Chat') + '">' + esc(s.title || 'Chat') + '</button>'; }).join('') : '<div class="sov-muted">' + (run ? 'No chats yet' : 'Start SovereignMind to see your chats') + '</div>') + '</div></div>';
    var msgs = st.transcript.length ? st.transcript.map(msgHtml).join('') : '<div class="sov-empty"><p>' + (run ? 'Ask SovereignMind something.' : 'Start SovereignMind to begin.') + '</p></div>';
    if (st.busy) msgs += '<div class="sov-msg sov-asst"><div class="sov-who">SovereignMind</div><div class="sov-bubble sov-model sov-typing" role="status">Working… <span id="sovWork"></span></div></div>';
    if (run && st.approvals.pending.length) msgs += waitingBanner();
    msgs += receiptsPanel();
    var err = st.error ? '<div class="sov-error">' + esc(st.error) + '</div>' : '';
    var comp = '<div class="sov-comp"><textarea id="sovInput" rows="2" aria-label="Message SovereignMind" placeholder="' + (run ? 'Message SovereignMind' : 'Start SovereignMind first') + '"' + (run && !st.busy ? '' : ' disabled') + '>' + esc(st.draft) + '</textarea><button class="cs-btn cs-btn-primary sov-btn" data-sovc="send"' + (run && !st.busy ? '' : ' disabled') + (st.busy ? ' style="display:none"' : '') + '>Send</button>' + (st.busy ? '<button class="cs-btn cs-btn-ghost sov-btn" data-sovc="cancel" id="sovCancel">Stop generating</button>' : '') + '</div>';
    return '<div class="sov-wrap">' + head + '<div class="sov-body">' + list + '<div class="sov-main"><div class="sov-scroll" id="sovScroll">' + msgs + '</div>' + err + comp + '</div></div></div>';
  }
  function paintChat() {
    var r = $('sovRoot'); if (!r) return;
    var ae = document.activeElement, hadFocus = ae && ae.id === 'sovInput', ss = hadFocus ? ae.selectionStart : 0, se = hadFocus ? ae.selectionEnd : 0;
    r.innerHTML = chatHtml(); bindChat(); tickCountdown(); tickWork();
    var sc = $('sovScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
    if (hadFocus) { var ni = $('sovInput'); if (ni && !ni.disabled) { ni.focus(); try { ni.setSelectionRange(ss, se); } catch (_) { /* */ } } }
  }
  function loadSessions() { return api().sessions('sovereignmind').then(function (r) { if (r && r.ok) st.sessions = r.sessions.filter(function (s, i, arr) { return arr.findIndex(function (x) { return x.id === s.id; }) === i; }).sort(function (a, b) { return String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')); }); }); }
  function remember(id) { try { localStorage.setItem('cs.sovereign.lastSession', id || ''); } catch (_) { /* storage unavailable */ } }
  function recall() { try { return localStorage.getItem('cs.sovereign.lastSession') || ''; } catch (_) { return ''; } }
  function restoreLast() { var last = recall(); if (!st.current && last && st.sessions.some(function (x) { return x.id === last; })) return openSession(last); return null; }
  function openSession(id) {
    remember(id);
    st.current = id; st.transcript = []; st.error = ''; paintChat();
    return api().transcript('sovereignmind', id).then(function (r) { if (r && r.ok) st.transcript = r.transcript; else st.error = (r && r.error) || 'Could not load the chat'; return loadReceipts(); }).then(function () { paintChat(); });
  }
  function send() {
    var inp = $('sovInput'); var text = inp ? inp.value.trim() : '';
    if (!text || st.busy) return;
    var go = st.current ? Promise.resolve(st.current) : api().createSession('sovereignmind', text.slice(0, 40)).then(function (r) { if (!r || !r.ok) throw new Error((r && r.error) || 'Could not create the chat'); st.current = r.session.id; remember(st.current); if (!st.sessions.some(function (x) { return x.id === r.session.id; })) st.sessions.unshift(r.session); return r.session.id; });
    st.draft = ''; st.error = ''; st.busy = true; st.busySince = Date.now(); if (!st.workTick) st.workTick = setInterval(tickWork, 1000);
    go.then(function (id) {
      st.transcript.push({ role: 'user', text: text }); paintChat();
      return api().send('sovereignmind', id, text);
    }).then(function (r) {
      st.busy = false;
      if (r && r.ok) {
        var a = r.answer;
        if (a.status === 'done') st.transcript.push({ role: 'assistant', modelText: a.modelText, runtimeNotes: a.runtimeNotes });
        else if (a.status === 'cancelled') st.transcript.push({ role: 'event', text: 'Generation stopped.' });
        else st.error = failureText(a);
      } else { st.error = (r && r.error) || 'The message failed'; if (/not running/i.test(st.error)) { refresh().then(repaint); } }
      stopWorkTick();
      paintChat();
      loadReceipts().then(function () { return loadApprovals(); }).then(paintChat);
    }, function (e) { st.busy = false; stopWorkTick(); st.error = String(e && e.message || e); if (/not running/i.test(st.error)) { refresh().then(repaint); } paintChat(); });
  }
  // plain words for a run that did not finish; the cause comes from the agent's own error text
  function failureText(a) {
    var msg = a && a.error && a.error.message ? String(a.error.message) : '';
    var hint = /cannot reach the model server|PROVIDER_UNREACHABLE|fetch failed/i.test(msg) ? ' Start Ollama (or check its address in the agent settings) and send the message again.' : (/time budget|RUN_TIMEOUT/i.test(msg) ? ' Try a shorter request.' : '');
    return 'SovereignMind could not finish this reply' + (msg ? ': ' + msg.replace(/\.$/, '') + '.' : ' (status ' + String(a && a.status) + ').') + hint;
  }
  function openApprovalsFlow() {
    var go = st.approvals.presenter ? Promise.resolve({ ok: true }) : api().enableApprovals('sovereignmind').then(function (r) { if (r && r.ok && r.presenter) { st.approvals.presenter = true; return refresh().then(function () { return { ok: true }; }); } return { ok: false, quiet: !!(r && r.cancelled), error: r && r.error }; });
    go.then(function (r) { if (!r.ok) { if (!r.quiet) st.error = r.error || 'Approvals could not be set up'; paintChat(); return null; } paintChat(); return api().openApprovals('sovereignmind'); })
      .then(function (x) { if (x && !x.ok) { st.error = x.error || 'The approval window could not be opened'; paintChat(); } }, function (e) { st.error = String(e && e.message || e); paintChat(); });
  }
  function bindChat() {
    var r = $('sovRoot'); if (!r) return;
    var inp = $('sovInput');
    if (inp) { inp.oninput = function () { st.draft = inp.value; }; inp.onkeydown = function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); st.draft = inp.value; send(); } }; }
    Array.prototype.forEach.call(r.querySelectorAll('[data-sovc]'), function (b) {
      b.onclick = function () {
        var act = b.getAttribute('data-sovc');
        if (act === 'send') { st.draft = inp ? inp.value : st.draft; send(); }
        else if (act === 'approvals') { openApprovalsFlow(); }
        else if (act === 'cancel') { b.disabled = true; b.textContent = 'Stopping…'; api().cancel('sovereignmind', st.current); }
        else if (act === 'new') { st.current = null; st.transcript = []; st.error = ''; paintChat(); }
        else if (act === 'settings') { S.screen = 'settings'; S.settingsSection = 'agents'; renderAll(); }
        else if (act === 'start' || act === 'stop') {
          st.settingsBusy = 'sovereignmind'; paintChat();
          api()[act]('sovereignmind').then(function (x) {
            st.settingsBusy = '';
            if (x && x.ok) { bump('sovereignmind'); st.agents.sovereignmind = x.agent; } else st.error = (x && x.error) || 'failed';
            return act === 'start' && x && x.ok ? loadSessions().then(restoreLast) : null;
          }).then(function () { paintChat(); }, function (e) { st.settingsBusy = ''; st.error = String(e && e.message || e); paintChat(); });
        }
      };
    });
    Array.prototype.forEach.call(r.querySelectorAll('[data-sess]'), function (el) { el.onclick = function () { openSession(el.getAttribute('data-sess')); }; });
  }
  window.renderSovereign = function () { return '<div id="sovRoot" class="sov-root">' + chatHtml() + '</div>'; };

  /* ---------------- styles ---------------- */
  function css() {
    if ($('sovStyles')) return;
    var s = document.createElement('style'); s.id = 'sovStyles';
    s.textContent =
      '.sov-card{padding:20px;margin-bottom:18px}.sov-desc{font-size:12.5px;color:var(--muted);line-height:1.5}.sov-toggle{display:flex;align-items:center;gap:10px;font-size:13px;margin-bottom:14px;cursor:pointer}' +
      '.sov-rows{display:flex;flex-direction:column;gap:10px}.sov-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px;border:1px solid var(--line);border-radius:10px}' +
      '.sov-row-main{min-width:0}.sov-name{font-weight:600;font-size:14px;display:flex;align-items:center;gap:8px}.sov-detail{font-size:12px;color:var(--muted);margin-top:4px}.sov-warn{color:#f59e0b}' +
      '.sov-chip{font-size:12px;font-weight:600;border-radius:999px;padding:2px 8px;border:1px solid var(--line);color:var(--muted)}.sov-good{color:#34d399;border-color:#34d399}.sov-bad{color:#f87171;border-color:#f87171}' +
      '.sov-note{margin-top:14px;font-size:12px;color:var(--muted);border-left:2px solid #f59e0b;padding:8px 12px;background:rgba(245,158,11,.06);border-radius:0 8px 8px 0;line-height:1.5}' +
      '.sov-root{height:100%;min-height:0}.sov-wrap{height:100%;display:flex;flex-direction:column;min-height:0}.sov-head{display:flex;align-items:center;justify-content:space-between;padding:16px 24px;border-bottom:1px solid var(--line)}' +
      '.sov-title{font-size:16px;font-weight:700;display:flex;align-items:center;gap:10px}.sov-sub{font-size:12px;color:var(--muted);margin-top:3px}.sov-body{flex:1;display:flex;min-height:0}' +
      '.sov-side{width:240px;flex:none;border-right:1px solid var(--line);padding:14px;display:flex;flex-direction:column;gap:10px;overflow:auto}.sov-sess{padding:8px 10px;border-radius:8px;font-size:12.5px;cursor:pointer;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.sov-sess:hover{background:rgba(255,255,255,.04)}.sov-sess.active{background:rgba(124,92,255,.14);color:var(--text,#e6e9f2)}' +
      '.sov-muted{font-size:12px;color:var(--muted);padding:6px 4px}.sov-main{flex:1;min-width:0;display:flex;flex-direction:column}.sov-scroll{flex:1;overflow:auto;padding:22px 28px;display:flex;flex-direction:column;gap:18px}' +
      '.sov-msg{max-width:760px;display:flex;flex-direction:column;gap:8px}.sov-user{align-self:flex-end}.sov-who{font-size:12px;font-weight:600;color:var(--muted);letter-spacing:.04em;text-transform:uppercase}' +
      '.sov-bubble{white-space:pre-wrap;word-break:break-word;font-size:13.5px;line-height:1.55;padding:11px 14px;border-radius:12px;background:rgba(255,255,255,.05)}.sov-user .sov-bubble{background:rgba(124,92,255,.2)}.sov-typing{color:var(--muted)}' +
      '.sov-notes{border:1px solid #2dd4bf;background:rgba(45,212,191,.07);border-radius:10px;padding:10px 12px;font-size:12.5px;line-height:1.5}.sov-notes-h{font-weight:700;color:#2dd4bf;margin-bottom:6px}.sov-notes-sub,.sov-rc-sub{font-weight:400;color:var(--muted);margin-left:6px}.sov-note-item+.sov-note-item{margin-top:6px;padding-top:6px;border-top:1px dashed rgba(45,212,191,.3)}' +
      '.sov-event{align-self:center;font-size:12px;color:var(--muted)}.sov-error{margin:0 28px 8px;padding:9px 12px;border-radius:8px;background:rgba(248,113,113,.1);border:1px solid #f87171;font-size:12.5px;color:#fca5a5}' +
      '.sov-comp{display:flex;gap:10px;padding:14px 28px 20px;border-top:1px solid var(--line)}.sov-comp textarea{flex:1;resize:none;border-radius:10px;border:1px solid var(--line);background:rgba(255,255,255,.03);color:inherit;padding:10px 12px;font:inherit;font-size:13.5px}' +
      '.sov-head-btns{display:flex;gap:8px;align-items:center}.sov-badge{display:inline-block;min-width:18px;padding:0 5px;margin-left:4px;border-radius:9px;background:#fff;color:#4c3fd6;font-size:12px;font-weight:700;text-align:center}' +
      '.sov-count{font-weight:600;margin-left:4px}.sov-wait{align-self:stretch;border:1px solid #f59e0b;background:rgba(245,158,11,.08);border-radius:10px;padding:10px 14px;font-size:13px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}' +
      '.sov-receipts{border:1px solid #60a5fa;background:rgba(96,165,250,.07);border-radius:10px;padding:10px 12px;font-size:12.5px;align-self:stretch}.sov-receipts-h{font-weight:700;color:#60a5fa;margin-bottom:6px}.sov-rc+.sov-rc{margin-top:8px;padding-top:8px;border-top:1px dashed rgba(96,165,250,.3)}.sov-rc-tool{font-family:ui-monospace,Consolas,monospace}.sov-rc-files{margin:6px 0 0;padding-left:18px}.sov-rc-files li{margin:2px 0;word-break:break-all}' +
      '.sov-rcf-verified,.sov-rc-completed,.sov-rc-verified{color:#34d399;border-color:#34d399}.sov-rcf-not_written,.sov-rc-denied,.sov-rc-failed,.sov-rcf-unknown{color:#f87171;border-color:#f87171}' +
      '.sov-fa{margin-top:14px;padding:14px;border:1px solid var(--line);border-radius:10px}.sov-fa-h{margin-bottom:10px}.sov-fa-folder{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0;font-size:12.5px}.sov-fa-label{font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}.sov-fa-folder code{background:rgba(255,255,255,.06);padding:3px 8px;border-radius:6px;word-break:break-all}' +
      '.sov-fa-list{margin:8px 0 12px;padding-left:18px;font-size:12.5px;line-height:1.6;color:var(--muted)}.sov-fa-list b{color:inherit}.sov-fa-actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:10px}.sov-warnbox{margin:8px 0;padding:8px 12px;border-radius:8px;border:1px solid #f59e0b;background:rgba(245,158,11,.08);font-size:12.5px}.sov-danger{color:#f87171;border-color:#f87171}' +
      '.sov-btn.cs-btn-primary{background:#5b44e8;color:#fff}.sov-btn.cs-btn-primary:hover:not([disabled]){background:#6b55f0}.sov-sess{display:block;width:100%;text-align:left;background:none;border:0;font-family:inherit}.sov-sess:focus-visible,.sov-btn:focus-visible,.sov-comp textarea:focus-visible,.sov-toggle input:focus-visible{outline:2px solid #a99cff;outline-offset:2px}' +
      'body.sov-screen #modelChip{display:none!important}body.sov-screen #csDesktopBanner{display:none!important}.sov-empty{margin:auto;text-align:center;color:var(--muted);padding:40px}.sov-empty h2{color:var(--text,#e6e9f2)}.sov-btn[disabled]{opacity:.5;cursor:not-allowed}';
    document.head.appendChild(s);
  }

  /* ---------------- install ---------------- */
  function install() {
    if (!window.renderSettings || !window.renderAll || !window.renderRail) { setTimeout(install, 50); return; }
    css();
    if (!renderSettings.__sov) {
      var rs = window.renderSettings;
      window.renderSettings = function () {
        var out = rs.apply(this, arguments);
        var first = /[\s>]Agents<\/h3>/.exec(out);          // the existing "Agents" card: the Sovereign card goes in front of it
        var at = first ? first.index : out.indexOf('Integrations</h3>');
        var cardStart = at >= 0 ? out.lastIndexOf('<div class="card"', at) : -1;
        return cardStart >= 0 ? out.slice(0, cardStart) + settingsHtml() + '\n' + out.slice(cardStart) : out.slice(0, out.lastIndexOf('</div>')) + settingsHtml() + '</div>';
      };
      window.renderSettings.__sov = true;
    }
    if (!renderRail.__sov) {
      var rr = window.renderRail;
      window.renderRail = function () {
        var out = rr.apply(this, arguments);
        if (!api() || !st.enabled) return out;
        var active = window.S && S.screen === 'sovereign';
        var btn = '<button data-screen="sovereign" title="Sovereign agents" aria-label="Sovereign" class="' + (active ? 'active' : '') + '"><span style="display:inline-flex;width:20px;height:20px;align-items:center;justify-content:center"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6l7-3z"/><path d="M9.5 12l2 2 3.5-4"/></svg></span></button>';
        var i = out.indexOf('<div style="flex:1"></div>');
        return i >= 0 ? out.slice(0, i) + btn + out.slice(i) : out;
      };
      window.renderRail.__sov = true;
    }
    if (!renderAll.__sov) {
      var ra = window.renderAll;
      window.renderAll = function () {
        var r = ra.apply(this, arguments);
        try { document.body.classList.toggle('sov-screen', !!(window.S && S.screen === 'sovereign')); } catch (_) { /* no DOM */ }
        try {
          if (window.S && S.screen === 'settings') { var h = $('sovAgentsHost'); if (h && !h.__b) { h.__b = true; bindSettings(); if (!st.loaded) refresh().then(paintSettings); } }
          if (window.S && S.screen === 'sovereign') { bindChat(); if (api() && st.enabled && st.agents.sovereignmind && st.agents.sovereignmind.state === 'running') { loadApprovals().then(paintChat); startPolling(); } if (api() && st.enabled && st.agents.sovereignmind && st.agents.sovereignmind.state === 'running' && !st.sessions.length) loadSessions().then(function () { return restoreLast() || paintChat(); }); var sc = $('sovScroll'); if (sc) sc.scrollTop = sc.scrollHeight; }
        } catch (_) { /* best effort */ }
        return r;
      };
      window.renderAll.__sov = true;
    }
    startStatusPoll();
    refresh().then(function () { if (st.enabled && window.renderAll) renderAll(); });
  }
  if (window.__SOV_TEST) window.__sovTest = { failureText: failureText, refresh: refresh, bump: bump, signature: signature, noticeApprovals: noticeApprovals, tickCountdown: tickCountdown, fileAccessHtml: fileAccessHtml, restoreLast: restoreLast, receiptsPanel: receiptsPanel, waitingBanner: waitingBanner, approvalsBtn: approvalsBtn, st: st, msgHtml: msgHtml, noteBox: noteBox, chatHtml: chatHtml, settingsHtml: settingsHtml };
  install();
})();

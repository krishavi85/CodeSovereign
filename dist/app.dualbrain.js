/* =====================================================================
   app.dualbrain.js - the experimental Dual-Brain workspace in the desktop app (DB-4). OFF by default: with the flag off the only thing added
   is one Settings card holding the switch (no rail button, no screen). Talks to the main process through window.desktop.dualBrain only: it never
   sees a path, starts a process, loads a model directly, or chooses a verdict. Run approval is a native dialog in the main process.
   ===================================================================== */
(function () {
  'use strict';
  var st = { handoffEnabled: false, hand: null, enabled: false, loaded: false, phase: '', resources: null, probe: null, runs: [], detail: null, events: [], artifact: null, form: { title: '', goal: '', brainA: 'mock-planner', brainB: 'mock-coder', repairLimit: 1 }, busy: false, error: '', notice: '' };

  function api() { return window.desktop && window.desktop.dualBrain ? window.desktop.dualBrain : null; }
  function view() { return window.CSDualBrainView; }
  function $(id) { return document.getElementById(id); }
  function repaint() { if (window.renderAll) window.renderAll(); }
  function fail(r) { return r && r.error ? (r.code ? r.code + ': ' : '') + String(r.error) : 'Something went wrong.'; }

  function refresh() {
    var a = api(); if (!a) return Promise.resolve();
    return a.status().then(function (r) {
      st.enabled = !!(r && r.ok && r.enabled); st.phase = r && r.phase || ''; st.handoffEnabled = !!(r && r.ok && r.handoffEnabled);
      if (!st.enabled) { st.loaded = true; return null; }
      return Promise.all([
        a.resources().then(function (x) { st.resources = x && x.ok ? x.resources : null; }, function () { /* keep */ }),
        a.runs().then(function (x) { st.runs = x && x.ok ? x.runs : []; }, function () { /* keep */ })
      ]).then(function () { st.loaded = true; return reloadDetail(); });
    }, function () { st.loaded = true; });
  }
  function reloadDetail() {
    var a = api(); if (!a || !st.detail) return Promise.resolve();
    var id = st.detail.run_id;
    return a.run({ runId: id }).then(function (r) {
      if (!r || !r.ok) return;
      st.detail = r.run;
      return a.events({ runId: id, limit: 500 }).then(function (e) { if (e && e.ok) st.events = e.events; });
    });
  }
  function toggle(on) {
    var a = api(); if (!a) return;
    a.setEnabled(on).then(function (r) {
      if (!r || !r.ok) { st.error = fail(r); return; }
      st.enabled = !!r.enabled; st.error = '';
      if (!st.enabled && window.S && S.screen === 'dualbrain') S.screen = 'welcome';
      return refresh();
    }).then(repaint, repaint);
  }
  function readForm() {
    var f = st.form;
    if ($('dbTitle')) f.title = $('dbTitle').value; if ($('dbGoal')) f.goal = $('dbGoal').value;
    if ($('dbBrainA')) f.brainA = $('dbBrainA').value; if ($('dbBrainB')) f.brainB = $('dbBrainB').value;
    if ($('dbRepair')) f.repairLimit = Math.max(0, Math.min(3, parseInt($('dbRepair').value, 10) || 0));
    return f;
  }
  function create() {
    var a = api(); if (!a || st.busy) return;
    var f = readForm();
    if (!f.title.trim() || !f.goal.trim()) { st.error = 'Give the run a title and a goal.'; repaint(); return; }
    st.busy = true; st.error = ''; st.notice = ''; repaint();
    a.createRun({ title: f.title.trim(), goal: f.goal.trim(), brainA: f.brainA, brainB: f.brainB, repairLimit: f.repairLimit }).then(function (r) {
      st.busy = false;
      if (!r || !r.ok) { st.error = fail(r); return; }
      st.notice = 'Run created. It waits for your approval; nothing has been loaded.'; st.form.title = ''; st.form.goal = '';
      return refresh().then(function () { return open(r.runId); });
    }).then(repaint, function () { st.busy = false; st.error = 'The run could not be created.'; repaint(); });
  }
  function open(id) {
    var a = api(); if (!a) return Promise.resolve();
    st.artifact = null;
    return a.run({ runId: id }).then(function (r) {
      if (!r || !r.ok) { st.error = fail(r); return; }
      st.detail = r.run;
      return a.events({ runId: id, limit: 500 }).then(function (e) { st.events = e && e.ok ? e.events : []; });
    });
  }
  function act(kind, id) {
    var a = api(); if (!a) return;
    st.error = ''; st.notice = '';
    var p = kind === 'approve' ? a.approveRun({ runId: id, decision: 'granted' }) : kind === 'start' ? a.startRun({ runId: id }) : a.cancelRun({ runId: id });
    p.then(function (r) {
      if (!r || !r.ok) { st.error = fail(r); return; }
      if (kind === 'approve') st.notice = r.decided === 'granted' ? 'Approved in the native dialog.' : 'Nothing was approved (the dialog was declined or closed).';
      if (kind === 'start') st.notice = 'Started. This page re-reads the real state every second.';
    }).then(refresh).then(function () { return open(id); }).then(repaint, repaint);
  }
  function probe() {
    var a = api(); if (!a || st.busy) return;
    st.busy = true; st.error = ''; repaint();
    a.probe().then(function (r) { st.busy = false; if (!r || !r.ok) { st.error = fail(r); return; } st.probe = { server: r.server, models: r.models }; return a.resources().then(function (x) { if (x && x.ok) st.resources = x.resources; }); }).then(repaint, function () { st.busy = false; repaint(); });
  }
  function showArtifact(id) {
    var a = api(); if (!a) return;
    st.artifactId = id; st.check = null; st.hand = null;
    a.artifact({ artifactId: id }).then(function (r) { st.artifact = r && r.ok ? r.artifact.content : null; if (!r || !r.ok) st.error = fail(r); }).then(repaint, repaint);
  }
  /* ---- the hand-off (DB-5.9): this page only ASKS; the main process verifies, records, reads the disk and words every result ---- */
  function hmsg(m) { st.hand = st.hand || {}; st.hand.message = m; }
  function toggleHandoff(on) {
    var a = api(); if (!a) return;
    a.setHandoffEnabled(on).then(function (r) { if (!r || !r.ok) { st.error = fail(r); return; } st.handoffEnabled = !!r.enabled; if (!st.handoffEnabled) st.hand = null; }).then(refresh).then(repaint, repaint);
  }
  function hprepare() {
    var a = api(); if (!a || st.busy || !st.artifactId) return;
    st.busy = true; st.error = ''; st.hand = {}; repaint();
    a.handoffPrepare({ artifactId: st.artifactId }).then(function (r) { st.busy = false; if (!r || !r.ok) { st.error = fail(r); return; } st.hand = { view: r }; hmsg('Prepared. Nothing has been changed. Review the exact files and approve them.'); }).then(repaint, function () { st.busy = false; st.error = 'The hand-off could not be prepared.'; repaint(); });
  }
  function hreload(id) { var a = api(); return a.handoff({ handoffId: id }).then(function (v) { if (v && v.ok) st.hand = Object.assign(st.hand || {}, { view: v }); }); }
  function happrove(id) {
    var a = api(); if (!a || st.busy) return;
    st.busy = true; st.error = ''; repaint();
    a.handoffApprove({ handoffId: id, decision: 'granted' }).then(function (r) {
      st.busy = false; if (!r || !r.ok) { st.error = fail(r); return; }
      hmsg(r.decided === 'granted' ? 'Approved in the native dialog. It is valid for 30 minutes and only while these files stay as they are.' : 'Nothing was approved (the dialog was declined or closed).');
      return hreload(id);
    }).then(repaint, function () { st.busy = false; repaint(); });
  }
  // the native agent is the ONLY thing that applies anything: its own Edit-mode proposals, reviewed hunk by hunk by the person (the existing review), through its own tools and checks
  function toNativeAgent(changes) {
    var chat = window.CSChat, x = chat && chat._x, FS = window.Engine && window.Engine.FS;
    if (!x || typeof x.toolbox !== 'function' || typeof x.normPath !== 'function' || typeof chat.reviewAll !== 'function') return 'The native coding agent is not available in this window, so nothing was handed over.';
    var tb = x.toolbox(); if (!tb || !tb.proposals) return 'The native coding agent is not available in this window, so nothing was handed over.';
    changes.forEach(function (c) {
      var p = x.normPath(c.target), exists = !!(FS && FS.isFile && FS.isFile(p));
      tb.proposals.set(p, { path: p, before: exists ? (FS.read(p) || '') : '', after: c.content, isNew: !exists });
    });
    chat.reviewAll(); return '';
  }
  function htake(id) {
    var a = api(); if (!a || st.busy) return;
    st.busy = true; st.error = ''; repaint();
    a.handoffTake({ handoffId: id }).then(function (r) {
      st.busy = false; if (!r || !r.ok) { st.error = fail(r); return; }
      var problem = toNativeAgent(r.changes || []);
      hmsg(problem || 'Handed to the native agent as proposals. Review every change there: nothing is written until you accept it. Then choose "Check what was applied".');
      return hreload(id);
    }).then(repaint, function () { st.busy = false; repaint(); });
  }
  function hassess(id) {
    var a = api(); if (!a || st.busy) return;
    st.busy = true; st.error = ''; repaint();
    a.handoffAssess({ handoffId: id }).then(function (r) { st.busy = false; if (!r || !r.ok) { st.error = fail(r); return; } st.hand = Object.assign(st.hand || {}, { assessment: r }); hmsg(''); return hreload(id); }).then(repaint, function () { st.busy = false; repaint(); });
  }
  function hcancel(id) {
    var a = api(); if (!a) return;
    a.handoffCancel({ handoffId: id }).then(function (r) { if (!r || !r.ok) { st.error = fail(r); return; } st.hand = { message: 'Hand-off cancelled. Nothing more can be taken from it.' }; }).then(repaint, repaint);
  }
  function checkArtifact(id) {
    var a = api(); if (!a || st.busy) return;
    st.busy = true; st.error = ''; repaint();
    a.checkProposal({ artifactId: id }).then(function (r) { st.busy = false; if (!r || !r.ok) { st.error = fail(r); return; } st.check = r; }).then(repaint, function () { st.busy = false; st.error = 'The check failed.'; repaint(); });
  }

  // while the workspace is open the real state is re-read: every second while a run is active, every third second otherwise (memory and the lease change by themselves)
  var tick = 0;
  setInterval(function () {
    if (!window.S || S.screen !== 'dualbrain' || !st.enabled || !api() || st.busy) return;
    tick++;
    var live = st.detail && view().isActive(st.detail.status);
    if (live || tick % 3 === 0) {
      var a = document.activeElement; if (a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return;
      refresh().then(repaint);
    }
  }, 1000);

  document.addEventListener('click', function (ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest('[data-db]') : null; if (!el) return;
    var k = el.getAttribute('data-db'), id = el.getAttribute('data-id');
    if (k === 'toggle' || k === 'htoggle') return;
    if (k === 'create') create();
    else if (k === 'open') open(id).then(repaint, repaint).then(function () { var e = $('dbDetail'); if (e && e.scrollIntoView) e.scrollIntoView({ block: 'start' }); });
    else if (k === 'approve' || k === 'start' || k === 'cancel') act(k, id);
    else if (k === 'probe') probe();
    else if (k === 'artifact') showArtifact(id);
    else if (k === 'check') checkArtifact(id);
    else if (k === 'hprepare') hprepare();
    else if (k === 'happrove') happrove(id);
    else if (k === 'htake') htake(id);
    else if (k === 'hassess') hassess(id);
    else if (k === 'hcancel') hcancel(id);
  });
  document.addEventListener('change', function (ev) { var el = ev.target; if (!el || !el.getAttribute) return; var k = el.getAttribute('data-db'); if (k === 'toggle') toggle(!!el.checked); else if (k === 'htoggle') toggleHandoff(!!el.checked); });

  function css() {
    if (document.getElementById('dbCss')) return;
    var s = document.createElement('style'); s.id = 'dbCss';
    s.textContent = '.db-wrap{padding:24px;overflow:auto;height:100%;display:flex;flex-direction:column;gap:14px}.db-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.db-chip{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--muted)}.db-muted{color:var(--muted);font-size:12.5px;line-height:1.5}.db-box{border:1px solid var(--line);border-radius:10px;padding:14px;display:flex;flex-direction:column;gap:8px}.db-h{font-weight:700;font-size:13px}.db-banner{border:1px solid #f59e0b;background:rgba(245,158,11,.08);border-radius:10px;padding:10px 14px;font-size:12.5px}.db-note{border:1px solid #38bdf8;border-radius:8px;padding:8px 12px;font-size:12.5px}.db-warn{border:1px solid #f59e0b;border-radius:8px;padding:8px 12px;font-size:12.5px}.db-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:13px}.db-col{display:flex;flex-direction:column;gap:4px;font-size:13px}.db-col textarea,.db-row input,.db-row select{background:rgba(255,255,255,.04);color:inherit;border:1px solid var(--line);border-radius:6px;padding:6px 8px;font:inherit}.db-col textarea{width:100%}.db-list{margin:4px 0;padding-left:18px;font-size:12.5px}.db-table{width:100%;border-collapse:collapse;font-size:13px}.db-table th,.db-table td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}.db-sel{background:rgba(109,93,252,.12)}.db-state{font-size:12px;padding:2px 8px;border-radius:6px;border:1px solid var(--line)}.db-st-ok,.db-adm-ok{border-color:#22c55e;color:#22c55e}.db-st-bad,.db-adm-bad{border-color:#ef4444;color:#ef4444}.db-st-warn,.db-adm-warn{border-color:#f59e0b;color:#f59e0b}.db-st-running,.db-st-info{border-color:#38bdf8;color:#38bdf8}.db-link{background:none;border:0;color:#8b93f8;cursor:pointer;font:inherit;padding:0;text-align:left}.db-cols{display:grid;grid-template-columns:1.4fr 1fr;gap:16px}.db-chat{display:flex;flex-direction:column;gap:6px;max-height:340px;overflow:auto}.db-msg{border-left:3px solid var(--line);padding:4px 10px;font-size:13px}.db-who{font-weight:600;font-size:12px}.db-a{border-color:#a78bfa}.db-b{border-color:#38bdf8}.db-v{border-color:#22c55e}.db-u{border-color:#f59e0b}.db-o{border-color:#64748b}.db-vbox{border:1px solid var(--line);border-radius:8px;padding:8px}.db-pre{max-height:260px;overflow:auto;font:12px/1.5 ui-monospace,monospace;white-space:pre-wrap}';
    document.head.appendChild(s);
  }
  window.renderDualBrain = function () { return view().screenHtml(st); };

  function install() {
    if (!window.renderSettings || !window.renderAll || !window.renderRail) { setTimeout(install, 50); return; }
    try { css(); } catch (_) { /* no DOM */ }
    if (!window.renderSettings.__db) {
      var rs = window.renderSettings;
      window.renderSettings = function () {
        var out = rs.apply(this, arguments);
        if (!api()) return out;
        var at = out.indexOf('Integrations</h3>');
        var cardStart = at >= 0 ? out.lastIndexOf('<div class="card"', at) : -1;
        var card = view().settingsCardHtml(st);
        return cardStart >= 0 ? out.slice(0, cardStart) + card + '\n' + out.slice(cardStart) : out.slice(0, out.lastIndexOf('</div>')) + card + '</div>';
      };
      window.renderSettings.__db = true;
    }
    if (!window.renderRail.__db) {
      var rr = window.renderRail;
      window.renderRail = function () {
        var out = rr.apply(this, arguments);
        if (!api() || !st.enabled) return out;                                   // flag off: the rail is exactly what it was
        var active = window.S && S.screen === 'dualbrain';
        var btn = '<button data-screen="dualbrain" title="Dual-Brain (experimental)" aria-label="Dual-Brain" class="' + (active ? 'active' : '') + '"><span style="display:inline-flex;width:20px;height:20px;align-items:center;justify-content:center"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="8" cy="12" r="5"/><circle cx="16" cy="12" r="5"/></svg></span></button>';
        var i = out.indexOf('<div style="flex:1"></div>');
        return i >= 0 ? out.slice(0, i) + btn + out.slice(i) : out;
      };
      window.renderRail.__db = true;
    }
    if (!window.renderAll.__db) {
      var ra = window.renderAll;
      window.renderAll = function () {
        var r = ra.apply(this, arguments);
        try { if (window.S && S.screen === 'dualbrain') { if (!st.visible) { st.visible = true; refresh().then(repaint); } } else st.visible = false; } catch (_) { /* best effort */ }
        return r;
      };
      window.renderAll.__db = true;
    }
    refresh().then(function () { if (st.enabled) repaint(); });
  }
  if (window.__MS_TEST) window.__dbTest = { st: st, refresh: refresh };
  install();
})();

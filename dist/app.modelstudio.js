/* =====================================================================
   app.modelstudio.js - the experimental Sovereign Model Studio in the desktop app (PR 1 foundation + PR 2 dataset factory).
   OFF by default. With the flag off this file adds NOTHING to the page: no rail button, no screen. The only thing it does while off is
   one Settings card holding the switch. It talks to the main process through window.desktop.modelStudio only; it never sees a path,
   starts a process or writes a file. There is no training in this build.
   ===================================================================== */
(function () {
  'use strict';
  var st = { enabled: false, loaded: false, capability: null, datasets: [], pending: [], busy: false, error: '', result: null, draftName: '', jobs: [], prep: null, prepReq: null, detail: null };

  function api() { return window.desktop && window.desktop.modelStudio ? window.desktop.modelStudio : null; }
  function view() { return window.CSModelStudioView; }
  function $(id) { return document.getElementById(id); }

  function refresh() {
    var a = api();
    if (!a) return Promise.resolve();
    return a.status().then(function (r) {
      st.enabled = !!(r && r.ok && r.enabled);
      if (!st.enabled) { st.loaded = true; return null; }
      return Promise.all([
        a.capability({}).then(function (c) { st.capability = c && c.ok ? c : null; }, function () { /* ignore */ }),
        a.datasets().then(function (d) { st.datasets = d && d.ok ? d.datasets : []; }, function () { /* ignore */ }),
        a.jobs().then(function (j) { st.jobs = j && j.ok ? j.jobs : []; }, function () { /* ignore */ })
      ]).then(function () { st.loaded = true; });
    }, function () { st.loaded = true; });
  }
  function repaint() { if (window.renderAll) window.renderAll(); }
  function fail(r) { return (r && r.error) ? String(r.error) : 'Something went wrong.'; }

  function toggle(on) {
    var a = api(); if (!a) return;
    a.setEnabled(on).then(function (r) { if (!r || !r.ok) { st.error = fail(r); return; } st.enabled = !!r.enabled; st.error = ''; if (!st.enabled && window.S && S.screen === 'modelstudio') S.screen = 'welcome'; return refresh(); }).then(repaint, repaint);
  }
  function pick() {
    var a = api(); if (!a) return;
    a.datasetPickSource().then(function (r) {
      if (r && r.ok && !r.cancelled && r.sourceId) { if (!st.pending.some(function (p) { return p.sourceId === r.sourceId; })) st.pending.push({ sourceId: r.sourceId, displayName: r.displayName }); st.error = ''; }
      else if (r && !r.ok) st.error = fail(r);
    }).then(repaint, repaint);
  }
  function doImport() {
    var a = api(); if (!a || st.busy || !st.pending.length) return;
    var name = ($('msName') && $('msName').value || '').trim();
    var role = $('msRole') ? $('msRole').value : 'train';
    var own = $('msOwn') ? $('msOwn').value : 'third_party';
    var att = !!($('msAttest') && $('msAttest').checked);
    st.draftName = name; st.busy = true; st.error = ''; st.result = null; repaint();
    var req = { name: name, role: role, sources: st.pending.map(function (p) { return { sourceId: p.sourceId, ownership: own, attested: att }; }) };
    a.datasetImport(req).then(function (r) {
      st.busy = false;
      if (!r || !r.ok) { st.error = fail(r); return; }
      st.result = r; if (r.created) st.pending = [];
      return a.datasets().then(function (d) { st.datasets = d && d.ok ? d.datasets : st.datasets; });
    }).then(repaint, function () { st.busy = false; st.error = 'The import failed.'; repaint(); });
  }
  function verify(id) {
    var a = api(); if (!a) return;
    a.datasetVerify({ datasetId: id }).then(function (r) { st.error = r && r.ok ? '' : fail(r); st.result = r && r.ok ? { outcome: r.problems.length ? 'VERIFY FAILED' : 'VERIFIED', blocked: [], splitWarnings: r.problems } : null; }).then(repaint, repaint);
  }


  /* ---- training jobs: every privileged step is asked of the main process; approvals are granted only in a native dialog ---- */
  function jobRequest() {
    var ds = $('msJobDs'), ad = $('msJobAdapter'), steps = $('msJobSteps');
    if (!ds || !ds.value) return null;
    return { experimentName: 'Job ' + new Date().toISOString().slice(0, 16).replace('T', ' '), baseModelId: 'qwen3.5-9b', datasetId: ds.value, adapter: ad ? ad.value : 'mock', workload: { steps: Math.max(1, Math.min(1000, parseInt(steps && steps.value, 10) || 20)) } };
  }
  function prepare() {
    var a = api(), req = jobRequest(); if (!a || !req) return;
    st.error = ''; st.prepReq = req;
    a.jobPrepare(req).then(function (r) { if (r && r.ok) { st.prep = r; st.prepReq = Object.assign({}, req, { outputLabel: r.params.outputRel.replace(/^outputs\//, '') }); } else st.error = fail(r); }).then(repaint, repaint);
  }
  function decide(decision) {
    var a = api(); if (!a || !st.prep) return;
    a.approvalDecide({ paramsHash: st.prep.paramsHash, decision: decision }).then(function (r) { if (!r || !r.ok) { st.error = fail(r); return; } st.error = r.decided === 'declined' ? 'Nothing was approved.' : ''; return a.jobPrepare(st.prepReq).then(function (p) { if (p && p.ok) st.prep = p; }); }).then(repaint, repaint);
  }
  function start() {
    var a = api(); if (!a || !st.prepReq) return;
    st.busy = true; st.error = ''; repaint();
    a.jobCreate(st.prepReq).then(function (r) { st.busy = false; if (!r || !r.ok) { st.error = fail(r); return; } st.prep = null; st.error = r.state === 'BLOCKED' ? ((r.code || 'BLOCKED') + ': ' + r.reason) : ''; return refreshJobs(); }).then(repaint, function () { st.busy = false; repaint(); });
  }
  function refreshJobs() {
    var a = api(); if (!a) return Promise.resolve();
    return a.jobs().then(function (j) { if (j && j.ok) st.jobs = j.jobs; if (st.detail) return a.jobGet({ jobId: st.detail.job_id }).then(function (d) { if (d && d.ok) st.detail = d.job; }); });
  }
  function jobAction(kind, id) {
    var a = api(); if (!a) return;
    var p = kind === 'cancel' ? a.jobCancel({ jobId: id }) : a.jobResume({ jobId: id });
    p.then(function (r) { if (!r || !r.ok) st.error = fail(r); else if (r.code) st.error = r.code + ': ' + (r.reason || ''); }).then(refreshJobs).then(repaint, repaint);
  }
  function detail(id) { var a = api(); if (!a) return; a.jobGet({ jobId: id }).then(function (d) { if (d && d.ok) st.detail = d.job; }).then(repaint, repaint); }
  // while the screen is open and something is running, the real state is re-read every second (progress, state, logs)
  var tick = 0;
  setInterval(function () {
    if (!window.S || S.screen !== 'modelstudio' || !st.enabled || !api()) return;
    tick++;
    var live = (st.jobs || []).some(function (j) { return ['QUEUED', 'STARTING', 'RUNNING', 'VALIDATING', 'CANCEL_REQUESTED'].indexOf(j.state) >= 0; });
    // while something runs: every second; otherwise every third second, so a job submitted from anywhere else still shows up
    if (live || tick % 3 === 0) refreshJobs().then(function () { var a = document.activeElement; if (a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return; repaint(); });
  }, 1000);

  // one delegated listener: the page is re-rendered often, so no per-element binding
  document.addEventListener('click', function (ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest('[data-ms]') : null;
    if (!el) return;
    var k = el.getAttribute('data-ms');
    if (k === 'toggle') return;                       // handled on 'change'
    if (k === 'pick') pick();
    else if (k === 'import') doImport();
    else if (k === 'verify') verify(el.getAttribute('data-id'));
    else if (k === 'prepare') prepare();
    else if (k === 'approve') decide('granted');
    else if (k === 'deny') decide('denied');
    else if (k === 'start') start();
    else if (k === 'clearprep') { st.prep = null; repaint(); }
    else if (k === 'cancel') jobAction('cancel', el.getAttribute('data-id'));
    else if (k === 'resume') jobAction('resume', el.getAttribute('data-id'));
    else if (k === 'detail') detail(el.getAttribute('data-id'));
    else if (k === 'unpick') { st.pending = st.pending.filter(function (p) { return p.sourceId !== el.getAttribute('data-id'); }); repaint(); }
  });
  document.addEventListener('change', function (ev) { var el = ev.target; if (el && el.getAttribute && el.getAttribute('data-ms') === 'toggle') toggle(!!el.checked); });

  function css() {
    if (document.getElementById('msCss')) return;
    var s = document.createElement('style'); s.id = 'msCss';
    s.textContent = '.ms-wrap{padding:24px;overflow:auto;height:100%;display:flex;flex-direction:column;gap:14px}.ms-head{display:flex;align-items:center;gap:10px}.ms-chip{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--muted)}.ms-muted{color:var(--muted);font-size:12.5px;line-height:1.5}.ms-box{border:1px solid var(--line);border-radius:10px;padding:14px;display:flex;flex-direction:column;gap:8px}.ms-h{font-weight:700;font-size:13px}.ms-banner{border:1px solid #f59e0b;background:rgba(245,158,11,.08);border-radius:10px;padding:10px 14px;font-size:12.5px}.ms-warn{border:1px solid #f59e0b;border-radius:8px;padding:8px 12px;font-size:12.5px}.ms-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:13px}.ms-list{margin:4px 0;padding-left:18px;font-size:12.5px}.ms-table{width:100%;border-collapse:collapse;font-size:13px}.ms-table th,.ms-table td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}.ms-state{font-size:12px;padding:2px 8px;border-radius:6px;border:1px solid var(--line)}.ms-st-completed{border-color:#22c55e;color:#22c55e}.ms-st-failed{border-color:#ef4444;color:#ef4444}.ms-st-blocked{border-color:#f59e0b;color:#f59e0b}.ms-bl-blocked_resource{border-color:#f97316;color:#f97316}.ms-bl-blocked_permission{border-color:#eab308;color:#eab308}.ms-st-running{border-color:#38bdf8;color:#38bdf8}.ms-bar{display:inline-block;width:120px;height:8px;border-radius:4px;background:rgba(255,255,255,.1);margin-right:8px;vertical-align:middle}.ms-bar span{display:block;height:100%;border-radius:4px;background:#38bdf8}.ms-logs{max-height:180px;overflow:auto;font:12px/1.5 ui-monospace,monospace}.ms-log-error{color:#ef4444}.ms-log-warn{color:#f59e0b}.ms-log-evidence{color:#a78bfa}';
    document.head.appendChild(s);
  }
  window.renderModelStudio = function () { return view().screenHtml(st); };

  function install() {
    if (!window.renderSettings || !window.renderAll || !window.renderRail) { setTimeout(install, 50); return; }
    try { css(); } catch (_) { /* no DOM */ }
    if (!window.renderSettings.__ms) {
      var rs = window.renderSettings;
      window.renderSettings = function () {
        var out = rs.apply(this, arguments);
        if (!api()) return out;
        var at = out.indexOf('Integrations</h3>');
        var cardStart = at >= 0 ? out.lastIndexOf('<div class="card"', at) : -1;
        var card = view().settingsCardHtml(st);
        return cardStart >= 0 ? out.slice(0, cardStart) + card + '\n' + out.slice(cardStart) : out.slice(0, out.lastIndexOf('</div>')) + card + '</div>';
      };
      window.renderSettings.__ms = true;
    }
    if (!window.renderRail.__ms) {
      var rr = window.renderRail;
      window.renderRail = function () {
        var out = rr.apply(this, arguments);
        if (!api() || !st.enabled) return out;                                   // flag off: the rail is exactly what it was
        var active = window.S && S.screen === 'modelstudio';
        var btn = '<button data-screen="modelstudio" title="Model Studio (experimental)" aria-label="Model Studio" class="' + (active ? 'active' : '') + '"><span style="display:inline-flex;width:20px;height:20px;align-items:center;justify-content:center"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/></svg></span></button>';
        var i = out.indexOf('<div style="flex:1"></div>');
        return i >= 0 ? out.slice(0, i) + btn + out.slice(i) : out;
      };
      window.renderRail.__ms = true;
    }
    if (!window.renderAll.__ms) {
      var ra = window.renderAll;
      window.renderAll = function () {
        var r = ra.apply(this, arguments);
        // every time the screen is ENTERED the real state (datasets, jobs, host) is re-read; staying on it does not loop
        try { if (window.S && S.screen === 'modelstudio') { if (!st.visible) { st.visible = true; refresh().then(repaint); } } else st.visible = false; } catch (_) { /* best effort */ }
        return r;
      };
      window.renderAll.__ms = true;
    }
    refresh().then(function () { if (st.enabled) repaint(); });
  }
  if (window.__MS_TEST) window.__msTest = { st: st, refresh: refresh };
  install();
})();

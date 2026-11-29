/* =====================================================================
   app.hostedgpu.js - the Hosted GPU card in Settings. OFF by default: with the flag off the card holds only the switch.
   Talks to the main process through window.desktop.hostedGpu only: it never sees a path, starts a process or approves an upload
   (a native dialog in the main process does that).
   ===================================================================== */
(function () {
  'use strict';
  var st = { enabled: false, status: null, preview: null, jobs: [], detail: null, results: null, busy: false, error: '', notice: '', form: { model: 'qwen3.5:9b', minutes: 30, maxOutputTokens: 1024 } };
  var lastHtml = '';

  function api() { return window.desktop && window.desktop.hostedGpu ? window.desktop.hostedGpu : null; }
  function view() { return window.CSHostedGpuView; }
  function repaint() { if (window.renderAll) window.renderAll(); }
  function fail(r) { return r && r.error ? (r.code ? r.code + ': ' : '') + String(r.error) : 'Something went wrong.'; }
  function onSettings() { return !!document.getElementById('hgSettingsCard'); }

  function refresh() {
    var a = api(); if (!a) return Promise.resolve();
    return a.status().then(function (r) {
      st.enabled = !!(r && r.ok && r.enabled); st.status = r && r.ok ? r : null;
      if (!st.enabled) { st.jobs = []; st.detail = null; st.results = null; st.preview = null; return null; }
      return a.jobs().then(function (x) { st.jobs = x && x.ok ? x.jobs : []; return reloadDetail(); });
    });
  }
  function reloadDetail() {
    var a = api(); if (!a || !st.detail) return Promise.resolve();
    var id = st.detail.jobId;
    return a.job({ jobId: id }).then(function (r) {
      if (!r || !r.ok) { st.detail = null; st.results = null; return null; }
      st.detail = r.job;
      return a.results({ jobId: id }).then(function (x) { st.results = x && x.ok && x.results ? { partial: x.partial, results: x.results } : null; });
    });
  }

  // one action at a time: run it, report a refusal, then re-read the real state
  function act(call, after) {
    var a = api(); if (!a || st.busy) return;
    st.busy = true; st.error = ''; st.notice = ''; repaint();
    call(a).then(function (r) {
      if (!r || !r.ok) st.error = fail(r); else if (after) after(r);
      return refresh();
    }).then(function () { st.busy = false; repaint(); }, function () { st.busy = false; st.error = 'The request did not reach the application.'; repaint(); });
  }
  function select(id) { st.detail = { jobId: id }; st.results = null; reloadDetail().then(repaint, repaint); }

  var ACTIONS = {
    check: function () { act(function (a) { return a.refreshAccount(); }); },
    pickcli: function () { act(function (a) { return a.pickCli(); }, function (r) { if (r.chosen) st.notice = 'Program chosen. Check the connection.'; }); },
    pick: function () { act(function (a) { return a.pickPrompts(); }, function (r) { if (!r.cancelled) st.preview = r; }); },
    prepare: function () {
      if (!st.preview) return;
      var req = { sourceId: st.preview.sourceId, model: st.form.model, minutes: Number(st.form.minutes), maxOutputTokens: Number(st.form.maxOutputTokens) };
      act(function (a) { return a.prepare(req); }, function (r) { st.preview = null; st.detail = { jobId: r.jobId }; st.results = null; st.notice = 'Prepared. Nothing has been uploaded.'; });
    },
    submit: function (id) { act(function (a) { return a.approveAndSubmit({ jobId: id, decision: 'granted' }); }, function (r) { st.notice = r.decided === 'granted' ? 'Approved in the native dialog. State: ' + r.state + '.' : 'Nothing was uploaded (the dialog was declined or closed).'; }); },
    local: function (id) { act(function (a) { return a.runLocal({ jobId: id }); }, function (r) { st.detail = { jobId: r.jobId }; st.results = null; }); },
    cancel: function (id) { var a = api(); if (a) a.cancelLocal({ jobId: id }).then(function (r) { if (!r || !r.ok) st.error = fail(r); return refresh(); }).then(repaint, repaint); },
    discard: function (id) { act(function (a) { return a.discard({ jobId: id }); }); },
    resolve: function (id) { act(function (a) { return a.resolveUnknown({ jobId: id }); }); },
    delete: function (id) { act(function (a) { return a.deleteRemote({ jobId: id }); }, function (r) { st.notice = r.deleted ? 'The notebook was deleted from Kaggle.' : 'Nothing was deleted.'; }); },
    export: function (id) { act(function (a) { return a.exportResults({ jobId: id }); }, function (r) { st.notice = r.saved ? 'Exported.' : 'Nothing was saved.'; }); },
    open: function (id) { act(function (a) { return a.openOnKaggle({ jobId: id }); }); },
    select: select
  };

  function toggle(on) {
    if (!on && st.status && st.status.activeJobId && !window.confirm('A Kaggle job is active. It will keep running on Kaggle, but this app will stop checking it. Turn Hosted GPU off?')) { repaint(); return; }
    act(function (a) { return a.setEnabled(on); });
  }

  document.addEventListener('click', function (ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest('button[data-hg]') : null;
    if (!el) return;
    var run = ACTIONS[el.getAttribute('data-hg')];
    if (run) run(el.getAttribute('data-id'));
  });
  document.addEventListener('change', function (ev) {
    var el = ev.target; if (!el || !el.getAttribute) return;
    if (el.getAttribute('data-hg') === 'toggle') toggle(!!el.checked);
    var field = el.getAttribute('data-hg-field');
    if (field) st.form[field] = el.value;
  });

  function css() {
    if (document.getElementById('hgCss')) return;
    var s = document.createElement('style'); s.id = 'hgCss';
    s.textContent = '.hg-wrap{display:flex;flex-direction:column;gap:10px;margin-top:10px}.hg-box{border:1px solid var(--line);border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:8px;font-size:13px}.hg-h{font-weight:700}.hg-muted{color:var(--muted);font-size:12.5px;line-height:1.5}.hg-chip{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--muted)}.hg-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.hg-row input,.hg-row select{background:rgba(255,255,255,.04);color:inherit;border:1px solid var(--line);border-radius:6px;padding:4px 8px;font:inherit}.hg-row input[type=number]{width:90px}.hg-note{border:1px solid #38bdf8;border-radius:8px;padding:8px 12px}.hg-warn{border:1px solid #f59e0b;border-radius:8px;padding:6px 10px}.hg-table{width:100%;border-collapse:collapse}.hg-table th,.hg-table td{text-align:left;padding:5px 8px;border-bottom:1px solid var(--line)}.hg-link{background:none;border:0;color:#8b93f8;cursor:pointer;font:inherit;padding:0;text-align:left}.hg-list{margin:4px 0;padding-left:22px;max-height:260px;overflow:auto}.hg-pre{white-space:pre-wrap;word-break:break-word;max-height:200px;overflow:auto;margin:2px 0 6px;font:12px/1.5 ui-monospace,monospace}';
    document.head.appendChild(s);
  }

  function install() {
    if (!window.renderSettings || !window.renderAll) { setTimeout(install, 50); return; }
    try { css(); } catch (_) { /* no DOM */ }
    if (!window.renderSettings.__hg) {
      var rs = window.renderSettings;
      window.renderSettings = function () {
        var out = rs.apply(this, arguments);
        if (!api()) return out;
        var at = out.indexOf('Integrations</h3>');
        var cardStart = at >= 0 ? out.lastIndexOf('<div class="card"', at) : -1;
        var card = view().settingsCardHtml(st);
        return cardStart >= 0 ? out.slice(0, cardStart) + card + '\n' + out.slice(cardStart) : out.slice(0, out.lastIndexOf('</div>')) + card + '</div>';
      };
      for (var k in rs) if (Object.prototype.hasOwnProperty.call(rs, k)) window.renderSettings[k] = rs[k];   // keep the markers of earlier wrappers
      window.renderSettings.__hg = true;
    }
    refresh().then(function () { lastHtml = view().settingsCardHtml(st); if (st.enabled) repaint(); });
  }

  // while the card is on screen the state is re-read every 5 seconds; it is repainted only when something changed and nobody is typing
  setInterval(function () {
    if (!api() || !st.enabled || st.busy || !onSettings()) return;
    var f = document.activeElement; if (f && /^(INPUT|SELECT|TEXTAREA)$/.test(f.tagName)) return;
    refresh().then(function () {
      var html = view().settingsCardHtml(st);
      if (html !== lastHtml) { lastHtml = html; repaint(); }
    }, function () { /* keep what is shown */ });
  }, 5000);
  if (window.__MS_TEST) window.__hgTest = { st: st, refresh: refresh };
  install();
})();

/* =====================================================================
   app.learning.js - the experimental Autonomous Learning Center in the desktop app (SALE-4). OFF by default: with the flag off the only thing
   added is one Settings card holding the switch. Talks to the main process through window.desktop.learning only. It cannot approve a source,
   a document or internet access (native dialogs in the main process do), cannot name a file, program or header, and has no call that trains
   or deploys anything. Every automation setting is shown explicitly and defaults to OFF in the main process.
   ===================================================================== */
(function () {
  'use strict';
  var st = { enabled: false, loaded: false, phase: '', tab: 'overview', egress: null, knowledge: null, schedule: null, sources: [], jobs: [], jobDetail: null, documents: [], claims: [], inspect: null,
    searchResult: null, query: '', form: {}, formOpen: false, confirmPublish: false, busy: false, error: '', notice: '' };

  function api() { return window.desktop && window.desktop.learning ? window.desktop.learning : null; }
  function view() { return window.CSLearningView; }
  function $(id) { return document.getElementById(id); }
  function repaint() { if (window.renderAll) window.renderAll(); }
  function fail(r) { return r && r.error ? (r.code ? r.code + ': ' : '') + String(r.error) : 'Something went wrong.'; }
  function take(p, f) { return p.then(function (r) { if (r && r.ok) f(r); return r; }, function () { return null; }); }

  function refresh() {
    var a = api(); if (!a) return Promise.resolve();
    return a.status().then(function (r) {
      st.enabled = !!(r && r.ok && r.enabled); st.phase = r && r.phase || ''; st.egress = r && r.egress || null;
      if (!st.enabled) { st.loaded = true; return null; }
      return Promise.all([
        take(a.knowledge(), function (x) { st.knowledge = x.knowledge; }),
        take(a.schedule(), function (x) { st.schedule = x.schedule; }),
        take(a.sources(), function (x) { st.sources = x.sources; }),
        take(a.jobs(), function (x) { st.jobs = x.jobs; }),
        take(a.documents({ limit: 200 }), function (x) { st.documents = x.documents; }),
        take(a.claims({ limit: 100 }), function (x) { st.claims = x.claims; })
      ]).then(function () { st.loaded = true; });
    }, function () { st.loaded = true; });
  }
  function toggle(on) {
    var a = api(); if (!a) return;
    a.setEnabled(on).then(function (r) {
      if (!r || !r.ok) { st.error = fail(r); return; }
      st.enabled = !!r.enabled; st.error = '';
      if (!st.enabled && window.S && S.screen === 'learning') S.screen = 'welcome';
      return refresh();
    }).then(repaint, repaint);
  }
  // run one backend call, show its outcome honestly, then re-read the real state
  function run(promise, okText) {
    st.error = ''; st.notice = ''; st.busy = true; repaint();
    return promise.then(function (r) {
      st.busy = false;
      if (!r || !r.ok) { st.error = fail(r); return; }
      var n = typeof okText === 'function' ? okText(r) : okText; if (n) st.notice = n;
    }, function () { st.busy = false; st.error = 'The request failed.'; }).then(refresh).then(repaint, repaint);
  }
  var val = function (id) { var e = $(id); return e ? e.value : ''; };
  function readForm() {
    var f = st.form;
    f.name = val('lcName'); f.topic = val('lcTopic') || f.topic; f.kind = val('lcKind') || f.kind; f.urls = val('lcUrls'); f.prefix = val('lcPrefix'); f.lic = val('lcLic'); f.terms = val('lcTerms');
    ['discover', 'fetch', 'index', 'summarize', 'cite'].forEach(function (k) { var e = $('lcP_' + k); if (e) f['p_' + k] = !!e.checked; });
    return f;
  }
  function propose() {
    var a = api(), f = readForm(); if (!a) return;
    var urls = String(f.urls || '').split(/\s+/).filter(Boolean);
    if (!f.name.trim() || !urls.length || !f.lic.trim() || !f.terms.trim()) { st.error = 'A name, at least one address, a licence and its terms address are required.'; repaint(); return; }
    var perms = { train: false };
    ['discover', 'fetch', 'index', 'summarize', 'cite'].forEach(function (k) { perms[k] = f['p_' + k] !== false; });
    var req = { name: f.name.trim(), topic: f.topic || 'software_engineering', kind: f.kind || 'feed', urls: urls, license: { id: f.lic.trim(), termsUrl: f.terms.trim() }, permissions: perms };
    if ((f.prefix || '').trim()) req.urlPrefix = f.prefix.trim();
    run(a.proposeSource(req), function (r) { st.formOpen = false; st.form = {}; return 'Source proposed (' + r.proposalId + '). It is not approved yet: use "Review and approve…" to decide in the native dialog.'; });
  }
  function approveProposal(id) {
    var a = api(); if (!a) return;
    run(a.approveSource({ sourceId: id, decision: 'granted' }), function (r) { return r.decided === 'granted' ? 'Approved in the native dialog.' : 'Nothing was approved (the dialog was declined or closed).'; });
  }
  function setSched(key, on) {
    var a = api(); if (!a) return; var req = {}; req[key] = !!on;
    run(a.setSchedule(req), 'Setting saved.');
  }

  function loadJob(id) { var a = api(); if (!a) return; take(a.job({ jobId: id }), function (x) { st.jobDetail = x.job; }).then(repaint, repaint); }
  function inspect(id) { var a = api(); if (!a) return; st.inspect = null; take(a.document({ documentId: id }), function (x) { st.inspect = x; }).then(function (r) { if (!r || !r.ok) st.error = fail(r); repaint(); }); }
  function search() {
    var a = api(); if (!a) return; st.query = val('lcQuery').trim(); if (!st.query) return;
    take(a.search({ query: st.query, limit: 8 }), function (x) { st.searchResult = x; st.error = ''; }).then(function (r) { if (!r || !r.ok) st.error = fail(r); repaint(); });
  }

  // while the page is open and a collection is running, its real state is re-read every second; otherwise every five seconds
  var tick = 0;
  setInterval(function () {
    if (!window.S || S.screen !== 'learning' || !st.enabled || !api() || st.busy) return;
    tick++;
    var live = (st.jobs || []).some(function (j) { return j.status === 'running' || j.status === 'queued'; });
    if (live || tick % 5 === 0) { var a = document.activeElement; if (a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return; refresh().then(repaint); }
  }, 1000);

  document.addEventListener('click', function (ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest('[data-lc]') : null; if (!el) return;
    var k = el.getAttribute('data-lc'), id = el.getAttribute('data-id'), x = el.getAttribute('data-x'), a = api();
    if (k === 'toggle' || k === 'sched' || !a) return;
    if (k === 'tab') { st.tab = id; st.error = ''; st.notice = ''; repaint(); }
    else if (k === 'egress') run(a.setEgress({ decision: id }), function (r) { return r.decided === 'granted' ? 'Internet access granted.' : r.decided === 'revoked' ? 'Internet access revoked.' : 'Nothing changed (the dialog was declined or closed).'; });
    else if (k === 'validate') run(a.validate({ limit: 200 }), function (r) { var q = r.result || {}; return 'Validation finished: ' + (q.examined || 0) + ' examined, ' + (q.accepted || 0) + ' accepted, ' + (q.rejected || 0) + ' rejected, ' + (q.review || 0) + ' need your review.'; });
    else if (k === 'askpub') { st.confirmPublish = true; repaint(); }
    else if (k === 'cancelpub') { st.confirmPublish = false; repaint(); }
    else if (k === 'publish') { st.confirmPublish = false; run(a.publish(), function (r) { return r.status === 'published' ? 'Published snapshot v' + r.version + '.' : 'Publication result: ' + r.status; }); }
    else if (k === 'rollback') run(a.rollback(), function (r) { return 'Rolled back: snapshot v' + r.version + ' is active.'; });
    else if (k === 'sync') run(a.startSync({}), function (r) { return 'Collection ' + r.status + '.'; });
    else if (k === 'cancelsync') run(a.cancelSync({ jobId: id }), 'Cancel requested.');
    else if (k === 'job') loadJob(id);
    else if (k === 'propose') propose();
    else if (k === 'approvesrc') approveProposal(id);
    else if (k === 'srcstate') run(a.setSourceState({ sourceId: id, action: x }), ({ pause: 'Source paused.', resume: 'Source resumed.', revoke: 'Source revoked.' })[x]);
    else if (k === 'authority') run(a.setSourceAuthority({ sourceId: id, rank: x }), function (r) { return r.decided === 'granted' ? 'Source ranked ' + x + '.' : 'Nothing changed (the dialog was declined or closed).'; });
    else if (k === 'review') run(a.reviewDocument({ documentId: id, decision: 'granted' }), function (r) { return r.decided === 'granted' ? 'Document accepted after your review (status ' + r.status + ').' : r.decided === 'denied' ? 'Document rejected.' : 'Nothing was decided (the dialog was declined or closed).'; });
    else if (k === 'inspect') inspect(id);
    else if (k === 'search') search();
  });
  document.addEventListener('change', function (ev) {
    var el = ev.target; if (!el || !el.getAttribute) return;
    var k = el.getAttribute('data-lc');
    if (k === 'toggle') toggle(!!el.checked);
    else if (k === 'sched') setSched(el.getAttribute('data-id'), !!el.checked);
  });
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' && ev.target && ev.target.id === 'lcQuery') search(); });

  function css() {
    if (document.getElementById('lcCss')) return;
    var s = document.createElement('style'); s.id = 'lcCss';
    s.textContent = '.lc-wrap{padding:24px;overflow:auto;height:100%;display:flex;flex-direction:column;gap:14px}.lc-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.lc-chip{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--muted)}.lc-muted{color:var(--muted);font-size:12.5px;line-height:1.5}.lc-box{border:1px solid var(--line);border-radius:10px;padding:14px;display:flex;flex-direction:column;gap:8px}.lc-h{font-weight:700;font-size:13px}.lc-banner{border:1px solid #f59e0b;background:rgba(245,158,11,.08);border-radius:10px;padding:10px 14px;font-size:12.5px}.lc-note{border:1px solid #38bdf8;border-radius:8px;padding:8px 12px;font-size:12.5px}.lc-warn{border:1px solid #f59e0b;border-radius:8px;padding:8px 12px;font-size:12.5px;display:flex;flex-direction:column;gap:8px}.lc-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:13px}.lc-col{display:flex;flex-direction:column;gap:4px;font-size:13px}.lc-row input,.lc-row select,.lc-col textarea{background:rgba(255,255,255,.04);color:inherit;border:1px solid var(--line);border-radius:6px;padding:6px 8px;font:inherit}.lc-col textarea{width:100%}.lc-list{margin:4px 0;padding-left:18px;font-size:12.5px}.lc-table{width:100%;border-collapse:collapse;font-size:13px}.lc-table th,.lc-table td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}.lc-url{word-break:break-all;font-size:12px}.lc-state{font-size:12px;padding:2px 8px;border-radius:6px;border:1px solid var(--line)}.lc-ok{border-color:#22c55e;color:#22c55e}.lc-bad{border-color:#ef4444;color:#ef4444}.lc-bad-t{color:#ef4444}.lc-warn-s{border-color:#f59e0b}.lc-tabs{display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid var(--line)}.lc-tab{background:none;border:0;border-bottom:2px solid transparent;color:var(--muted);padding:8px 12px;cursor:pointer;font:inherit}.lc-tab.on{color:inherit;border-bottom-color:#6d5dfc}.lc-link{background:none;border:0;color:#8b93f8;cursor:pointer;font:inherit;padding:0}.lc-claim{border:1px solid var(--line);border-radius:8px;padding:8px 10px}.lc-disputed{border-color:#ef4444}.lc-hit{border-left:3px solid #38bdf8;padding:4px 10px;font-size:13px}.lc-set{padding:2px 0}';
    document.head.appendChild(s);
  }
  window.renderLearning = function () { return view().screenHtml(st); };

  function install() {
    if (!window.renderSettings || !window.renderAll || !window.renderRail) { setTimeout(install, 50); return; }
    try { css(); } catch (_) { /* no DOM */ }
    if (!window.renderSettings.__lc) {
      var rs = window.renderSettings;
      window.renderSettings = function () {
        var out = rs.apply(this, arguments);
        if (!api()) return out;
        var at = out.indexOf('Integrations</h3>');
        var cardStart = at >= 0 ? out.lastIndexOf('<div class="card"', at) : -1;
        var card = view().settingsCardHtml(st);
        return cardStart >= 0 ? out.slice(0, cardStart) + card + '\n' + out.slice(cardStart) : out.slice(0, out.lastIndexOf('</div>')) + card + '</div>';
      };
      window.renderSettings.__lc = true;
    }
    if (!window.renderRail.__lc) {
      var rr = window.renderRail;
      window.renderRail = function () {
        var out = rr.apply(this, arguments);
        if (!api() || !st.enabled) return out;
        var active = window.S && S.screen === 'learning';
        var btn = '<button data-screen="learning" title="Learning Center (experimental)" aria-label="Learning Center" class="' + (active ? 'active' : '') + '"><span style="display:inline-flex;width:20px;height:20px;align-items:center;justify-content:center"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 5h7a3 3 0 0 1 3 3v11a2 2 0 0 0-2-2H4z"/><path d="M20 5h-7a3 3 0 0 0-3 3v11a2 2 0 0 1 2-2h8z"/></svg></span></button>';
        var i = out.indexOf('<div style="flex:1"></div>');
        return i >= 0 ? out.slice(0, i) + btn + out.slice(i) : out;
      };
      window.renderRail.__lc = true;
    }
    if (!window.renderAll.__lc) {
      var ra = window.renderAll;
      window.renderAll = function () {
        var r = ra.apply(this, arguments);
        try { if (window.S && S.screen === 'learning') { if (!st.visible) { st.visible = true; refresh().then(repaint); } } else st.visible = false; } catch (_) { /* best effort */ }
        return r;
      };
      window.renderAll.__lc = true;
    }
    refresh().then(function () { if (st.enabled) repaint(); });
  }
  if (window.__MS_TEST) window.__lcTest = { st: st, refresh: refresh };
  install();
})();

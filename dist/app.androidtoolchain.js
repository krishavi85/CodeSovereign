/* =====================================================================
   app.androidtoolchain.js - the "Android toolchain" card in Settings (A3). Talks to the main process through window.desktop.androidToolchain only:
   it sends an item NAME from a closed list and nothing else, and it cannot approve anything (a native window built in the main process does).
   ===================================================================== */
(function () {
  'use strict';
  var st = { build: null, plan: null, loaded: false, busy: false, error: '', notice: '', licence: null };

  function api() { return window.desktop && window.desktop.androidToolchain ? window.desktop.androidToolchain : null; }
  function view() { return window.CSAndroidToolchainView; }
  function repaint() { if (window.renderAll) window.renderAll(); }
  function fail(r) { return r && r.error ? (r.code ? r.code + ': ' : '') + String(r.error) : 'Something went wrong.'; }

  function refresh() {
    var a = api(); if (!a) return Promise.resolve();
    return a.plan().then(function (r) { st.loaded = true; if (r && r.ok) { st.plan = r; st.error = ''; } else st.error = fail(r); }, function () { st.loaded = true; st.error = 'The toolchain state could not be read.'; }).then(pollBuild);
  }
  function bapi() { return window.desktop && window.desktop.androidBuild ? window.desktop.androidBuild : null; }
  function pollBuild() { var b = bapi(); if (!b) return Promise.resolve(); return b.status().then(function (r) { if (r && r.ok) { st.build = r; if (r.state === 'finished' && (st.notice === 'Build started.' || st.notice === 'Cache preparation started.')) st.notice = ''; } else if (r) st.error = 'The build status could not be read (' + fail(r) + '). The build itself may have finished: see the saved result in the project.'; }, function () { /* keep */ }); }
  function startBuild(withEmulator, withSandbox, withOffline, prepare) {
    var b = bapi(); if (!b || st.busy || (st.build && st.build.state === 'running')) return;
    st.busy = true; st.error = ''; st.notice = ''; repaint();
    (prepare ? b.prepareCache() : b.start(withEmulator, withSandbox, withOffline)).then(function (r) {
      st.busy = false;
      if (!r || !r.ok) { st.error = fail(r); return; }
      st.notice = r.status === 'started' ? (prepare ? 'Cache preparation started.' : 'Build started.') : view().say(r);
      return pollBuild();
    }).then(repaint, function () { st.busy = false; st.error = prepare ? 'The cache preparation could not be started.' : 'The build could not be started.'; repaint(); });
  }
  // while a build runs the card re-reads its status every 2 seconds (only while Settings is open)
  setInterval(function () {
    try { if (!window.S || S.screen !== 'settings' || !bapi() || !st.build || st.build.state !== 'running' || st.busy) return; } catch (_) { return; }
    pollBuild().then(repaint);
  }, 2000);

  function step(name, fn) {
    var a = api(); if (!a || st.busy) return;
    st.busy = true; st.error = ''; st.notice = ''; repaint();
    fn(a).then(function (r) {
      st.busy = false;
      if (!r || !r.ok) { st.error = fail(r); return; }
      st.notice = view().say(r);
      if (name === 'licence' && r.status === 'prepared') st.licence = { text: r.text, sha256: r.sha256 };
      else if (name !== 'licence') st.licence = null;
      return refresh();
    }).then(repaint, function () { st.busy = false; st.error = 'The step could not be completed.'; repaint(); });
  }

  document.addEventListener('click', function (ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest('[data-atc]') : null; if (!el) return;
    var k = el.getAttribute('data-atc'), id = el.getAttribute('data-id');
    if (k === 'install') step('install', function (a) { return a.install(id); });
    else if (k === 'licence') step('licence', function (a) { return a.licencePrepare(); });
    else if (k === 'emulator') step('emulator', function (a) { return a.packagesInstall('emulator'); });
    else if (k === 'packages') step('packages', function (a) { return a.packagesInstall(); });
    else if (k === 'remove') step('remove', function (a) { return a.remove(); });
    else if (k === 'adopt') step('adopt', function (a) { return a.adopt(); });
    else if (k === 'build') startBuild(false, false);
    else if (k === 'buildrun') startBuild(true, false);
    else if (k === 'sbuild') startBuild(false, true);
    else if (k === 'sbuildrun') startBuild(true, true);
    else if (k === 'obuild') startBuild(false, true, true);
    else if (k === 'obuildrun') startBuild(true, true, true);
    else if (k === 'prepcache') startBuild(false, false, false, true);
    else if (k === 'cancelbuild') { var b0 = bapi(); if (b0) b0.cancel().then(function () { return pollBuild(); }).then(repaint); }
    else if (k === 'refresh') { refresh().then(repaint); }
  });

  function css() {
    if (document.getElementById('atcCss')) return;
    var s = document.createElement('style'); s.id = 'atcCss';
    s.textContent = '.atc-muted{color:var(--muted)}.atc-chip{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--muted)}.atc-chip.ok{color:var(--ok,#2e7d32);border-color:currentColor}.atc-chip.no{color:var(--warn,#b26a00);border-color:currentColor}' +
      '.atc-table{width:100%;border-collapse:collapse;margin:10px 0}.atc-table th,.atc-table td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);font-size:13px}.atc-mono{font-variant-numeric:tabular-nums}' +
      '.atc-box{margin:10px 0;padding:10px 12px;border:1px solid var(--line);border-radius:8px;font-size:13px;line-height:1.5}.atc-lic{max-height:220px;overflow:auto;white-space:pre-wrap;font-size:12px;margin:8px 0 0}' +
      '.atc-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.atc-note{margin-top:10px;font-size:13px}.atc-warn{margin-top:10px;font-size:13px;color:var(--warn,#b26a00)}.atc-stages{padding-left:18px}.atc-st{margin:3px 0}';
    document.head.appendChild(s);
  }

  function install() {
    if (!window.renderSettings || !window.renderAll) { setTimeout(install, 50); return; }
    try { css(); } catch (_) { /* no DOM */ }
    if (!window.renderSettings.__atc) {
      var rs = window.renderSettings;
      window.renderSettings = function () {
        var out = rs.apply(this, arguments);
        if (!api() || !view()) return out;
        var at = out.indexOf('Integrations</h3>');
        var cardStart = at >= 0 ? out.lastIndexOf('<div class="card"', at) : -1;
        var card = view().cardHtml(st);
        return cardStart >= 0 ? out.slice(0, cardStart) + card + '\n' + out.slice(cardStart) : out.slice(0, out.lastIndexOf('</div>')) + card + '</div>';
      };
      window.renderSettings.__atc = true;
    }
    if (!window.renderAll.__atc) {
      var ra = window.renderAll; var seen = false;
      window.renderAll = function () {
        var r = ra.apply(this, arguments);
        try { if (window.S && S.screen === 'settings') { if (!seen) { seen = true; refresh().then(repaint); } } else seen = false; } catch (_) { /* best effort */ }
        return r;
      };
      window.renderAll.__atc = true;
    }
  }
  if (window.__MS_TEST) window.__atcTest = { st: st, refresh: refresh };
  install();
})();

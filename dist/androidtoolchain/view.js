/* =====================================================================
   androidtoolchain/view.js - pure HTML for the "Android toolchain" Settings card (A3). No DOM access, no IPC: plain data in, a string out, unit-tested in Node.
   The card DISPLAYS what the main process reports and lets the person ASK for a step by item name. Every step that downloads, accepts a licence or deletes
   is approved in a NATIVE dialog the main process builds from its pinned list: nothing here can approve, name a URL, a checksum or a folder, and no path is shown.
   ===================================================================== */
(function (root) {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }

  var STAGES = [['toolchain', 'Toolchain check'], ['dependencyResolution', 'Dependencies'], ['build', 'Build'], ['unitTests', 'Unit tests'], ['apkInspection', 'APK check']];
  var LABEL = 'A build here means: built and unit-tested on this computer with your user rights. It is NOT isolated. Running the app in the emulator is a separate step; it only shows that the app installs and starts.';
  var STATE = { present: 'installed', missing: 'not installed' };
  var NOTES = { declined: 'Not approved: nothing was changed.', blocked: 'Blocked.', busy: 'Another toolchain step is running.', installed: 'Installed and checked.', present: 'Already installed.', removed: 'Removed.', adopted: 'Registered.', prepared: 'Licence text read. Nothing is accepted yet.', unsupported_host: 'This computer type is not supported by the pinned downloads.' };

  function mb(n) { return n >= 1048576 ? (Math.round(n / 104857.6) / 10) + ' MB' : Math.round((n || 0) / 1024) + ' KB'; }
  function say(r) { if (!r) return ''; return (NOTES[r.status] || String(r.status || '')) + (r.code ? ' (' + r.code + ')' : '') + (r.outcome && r.status === 'declined' ? ' [' + r.outcome + ']' : ''); }

  function itemRow(it, busy) {
    var have = it.state === 'present';
    return '<tr><td>' + esc(it.label || it.id) + '</td><td class="atc-mono">' + esc(mb(it.bytes)) + '</td><td>' + esc(it.host) + '</td>' +
      '<td><span class="atc-chip ' + (have ? 'ok' : 'no') + '">' + esc(STATE[it.state] || it.state) + '</span></td>' +
      '<td>' + (have ? '' : '<button class="btn sm" data-atc="install" data-id="' + esc(it.id) + '"' + (busy ? ' disabled' : '') + '>Download and install...</button>') + '</td></tr>';
  }

  function cardHtml(st) {
    st = st || {}; var p = st.plan; var busy = !!st.busy;
    var head = '<div class="card" id="atcCard"><h3>Android toolchain <span class="atc-chip">pinned versions</span></h3>' +
      '<p class="atc-muted">JDK 17, Gradle 8.13, the Android command-line tools and three SDK packages, installed into one CodeSovereign folder. Each download, the SDK licence and removal are approved separately in a native window that shows the exact address, size and checksum. Nothing is installed in the background and no system setting is changed.</p>';
    if (!p) return head + '<p class="atc-muted">' + (st.loaded ? 'The toolchain installer is not available here.' : 'Reading the toolchain state...') + '</p>' + (st.error ? '<div class="atc-warn" role="alert">' + esc(st.error) + '</div>' : '') + '</div>';
    if (p.status === 'unsupported_host') return head + '<p class="atc-muted">' + esc(NOTES.unsupported_host) + '</p></div>';
    var rows = (p.items || []).map(function (i) { return itemRow(i, busy); }).join('');
    var lic = p.licence || {}; var pk = p.packages || {};
    var out = head +
      '<table class="atc-table"><thead><tr><th>Item</th><th>Size</th><th>From</th><th>State</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<div class="atc-box"><b>SDK packages</b> <span class="atc-muted">' + esc((pk.ids || []).join(', ')) + (pk.estimateMb ? ' (about ' + esc(pk.estimateMb) + ' MB)' : '') + '</span> ' +
      '<span class="atc-chip ' + (pk.state === 'present' ? 'ok' : 'no') + '">' + esc(STATE[pk.state] || pk.state || '') + '</span> <span class="atc-chip ' + (lic.accepted ? 'ok' : 'no') + '">licence ' + (lic.accepted ? 'accepted' : 'not accepted') + '</span><br>' +
      '<span class="atc-muted">Installing them needs the command-line tools above. You read the licence first; accepting it is your own decision in a second native window. CodeSovereign never accepts it for you.</span><br>' +
      '<button class="btn sm" data-atc="licence"' + (busy ? ' disabled' : '') + '>Read the SDK licence</button> ' +
      (st.licence ? '<button class="btn sm" data-atc="packages"' + (busy ? ' disabled' : '') + '>Install SDK packages...</button>' : '') + '</div>';
    var em = p.emulator;
    if (em && em.ids && em.ids.length) out += '<div class="atc-box"><b>Emulator (to run the app)</b> <span class="atc-muted">the Android emulator and one system image (Android 36, Google APIs, x86_64); a large download, about ' + esc(em.estimateMb) + ' MB</span> <span class="atc-chip ' + (em.state === 'present' ? 'ok' : 'no') + '">' + esc(STATE[em.state] || em.state) + '</span><br>' +
      '<span class="atc-muted">Needs the SDK packages above and the SDK licence already accepted. The first start also needs hardware acceleration; CodeSovereign checks it with the emulator itself and never changes Windows features. Its own approval shows the size before anything downloads.</span><br>' +
      (em.state === 'present' ? '' : '<button class="btn sm" data-atc="emulator"' + (busy || pk.state !== 'present' ? ' disabled' : '') + '>Install emulator and system image...</button>') + '</div>';
    if (st.licence && st.licence.text) out += '<div class="atc-box"><b>Licence text</b> <span class="atc-muted">SHA-256 ' + esc(String(st.licence.sha256 || '').slice(0, 16)) + '... (the approval is tied to exactly this text)</span><pre class="atc-lic">' + esc(st.licence.text) + '</pre></div>';
    out += '<div class="atc-box"><b>Ready for a build:</b> ' + (p.ready ? '<span class="atc-chip ok">yes</span>' : '<span class="atc-chip no">no</span> <span class="atc-muted">' + esc((p.blockers || []).join(', ')) + '</span>') + '<br>' +
      '<span class="atc-muted">A build runs in five stages: ' + STAGES.map(function (s) { return esc(s[1]); }).join(' &rarr; ') + '. The first one stops everything when the toolchain is not complete.</span><br><span class="atc-muted">' + esc(LABEL) + '</span></div>' +
      '<div class="atc-row">' + (p.managed ? '' : '<button class="btn sm" data-atc="adopt"' + (busy ? ' disabled' : '') + '>Use the toolchain already there...</button> ') +
      '<button class="btn sm" data-atc="remove"' + (busy ? ' disabled' : '') + '>Remove toolchain...</button> <button class="btn sm" data-atc="refresh"' + (busy ? ' disabled' : '') + '>Refresh</button>' + (busy ? ' <span class="atc-muted">waiting...</span>' : '') + '</div>';
    if (st.notice) out += '<div class="atc-note" role="status">' + esc(st.notice) + '</div>';
    if (st.error) out += '<div class="atc-warn" role="alert">' + esc(st.error) + '</div>';
    return out + '</div>';
  }

  /* the stage list of a finished or running build (evidence.stages from the main process) */
  function stagesHtml(stages) {
    var by = {}; (stages || []).forEach(function (s) { by[s.id] = s; });
    return '<ol class="atc-stages">' + STAGES.map(function (d) { var s = by[d[0]] || { status: 'pending' };
      return '<li class="atc-st ' + esc(s.status) + '"><b>' + esc(d[1]) + '</b> <span class="atc-chip">' + esc(s.status) + '</span>' + (s.code ? ' <span class="atc-muted">' + esc(s.code) + '</span>' : '') + (s.tests != null ? ' <span class="atc-muted">' + esc(s.tests) + ' tests</span>' : '') + '</li>'; }).join('') + '</ol><p class="atc-muted">' + esc(LABEL) + '</p>';
  }

  var api = { cardHtml: cardHtml, stagesHtml: stagesHtml, say: say, esc: esc, STAGES: STAGES, LABEL: LABEL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CSAndroidToolchainView = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));

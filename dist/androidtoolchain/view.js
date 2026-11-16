/* =====================================================================
   androidtoolchain/view.js - pure HTML for the "Android toolchain" Settings card (A3). No DOM access, no IPC: plain data in, a string out, unit-tested in Node.
   The card DISPLAYS what the main process reports and lets the person ASK for a step by item name. Every step that downloads, accepts a licence or deletes
   is approved in a NATIVE dialog the main process builds from its pinned list: nothing here can approve, name a URL, a checksum or a folder, and no path is shown.
   ===================================================================== */
(function (root) {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }

  var STAGES = [['toolchain', 'Toolchain check'], ['dependencyResolution', 'Dependencies'], ['build', 'Build'], ['unitTests', 'Unit tests'], ['apkInspection', 'APK check']];
  var PREP = [['toolchain', 'Toolchain check'], ['templateBuild', 'Build the app-owned template'], ['cacheValidation', 'Check and keep the cache']];
  var LABEL = 'A local build (the first two buttons) means: built and unit-tested on this computer with your user rights. It is NOT isolated. A Windows Sandbox build says on its own result whether the network was ON or OFF. Running the app in the emulator is a separate step, approved separately; it only shows that the app installs and starts.';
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


  var EMU = [['gate', 'Check'], ['accel', 'Acceleration'], ['avd', 'Create emulator'], ['boot', 'Boot'], ['install', 'Install APK'], ['launch', 'Launch'], ['ui', 'Read the screen and tap once'], ['observe', 'Watch for crash'], ['shutdown', 'Shut down']];
  function listHtml(defs, items, cls) {
    var by = {}; (items || []).forEach(function (s) { by[s.id] = s; });
    return '<ol class="' + cls + '">' + defs.map(function (d) { var s = by[d[0]] || { status: 'pending' };
      return '<li class="atc-st ' + esc(s.status) + '"><b>' + esc(d[1]) + '</b> <span class="atc-chip">' + esc(s.status) + '</span>' + (s.code ? ' <span class="atc-muted">' + esc(s.code) + '</span>' : '') + (s.ms != null ? ' <span class="atc-muted">' + esc(Math.round(s.ms / 1000)) + ' s</span>' : '') + (s.tests != null ? ' <span class="atc-muted">' + esc(s.tests) + ' tests</span>' : '') + '</li>'; }).join('') + '</ol>';
  }
  /* the build of the open project: two buttons (each ends in a native approval), the live stage lists and the sanitized result */
  function buildBoxHtml(st, p, busy) {
    var b = st && st.build; var running = !!(b && b.state === 'running'); var ready = !!(p && p.ready); var emuOk = !!(p && p.emulator && p.emulator.state === 'present');
    var out = '<div class="atc-box"><b>Build the open project</b> <span class="atc-muted">runs the project\'s own Gradle scripts with your user rights; you approve each run in a native window first</span><br>' +
      '<button class="btn sm" data-atc="build"' + (busy || running || !ready ? ' disabled' : '') + '>Build this project...</button> ' +
      '<button class="btn sm" data-atc="buildrun"' + (busy || running || !ready || !emuOk ? ' disabled' : '') + '>Build and run in the emulator...</button> ' +
      (running ? '<button class="btn sm" data-atc="cancelbuild">Cancel</button> ' : '') + (ready ? '' : '<span class="atc-muted">needs the toolchain above to be ready</span>') +
      '<br><span class="atc-muted">Safer: build inside Windows Sandbox, a disposable virtual machine (your files are not visible to it; it can reach the internet and one Windows service of this PC). Needs the Windows feature "Windows Sandbox", which you turn on yourself.</span><br>' +
      '<button class="btn sm" data-atc="sbuild"' + (busy || running || !ready ? ' disabled' : '') + '>Build in Windows Sandbox...</button> ' +
      '<button class="btn sm" data-atc="sbuildrun"' + (busy || running || !ready || !emuOk ? ' disabled' : '') + '>Sandbox build, then run in the emulator...</button> ';
    var oc = (b && b.offlineCache) || {}; var cacheOk = oc.present === true;
    out += '<br><span class="atc-muted">Safest: NO network inside the VM. A one-time step first saves the dependencies (network ON, an app-owned template, not your project); offline builds then use only that saved cache and fail if the project needs anything else. The emulator step after a Sandbox build asks for its own approval.</span><br>' +
      '<span class="atc-muted">Offline cache:</span> <span class="atc-chip ' + (cacheOk ? 'ok' : 'no') + '">' + (cacheOk ? 'prepared' : 'not prepared') + '</span>' + (cacheOk ? ' <span class="atc-muted">' + esc(oc.fileCount) + ' files, ' + esc(mb(oc.bytes)) + (oc.fingerprint ? ', fingerprint ' + esc(oc.fingerprint) + '...' : '') + '</span>' : '') + '<br>' +
      '<button class="btn sm" data-atc="prepcache"' + (busy || running || !ready ? ' disabled' : '') + '>' + (cacheOk ? 'Prepare the offline cache again...' : 'Prepare the offline cache...') + '</button> ' +
      '<button class="btn sm" data-atc="obuild"' + (busy || running || !ready || !cacheOk ? ' disabled' : '') + '>Build in Windows Sandbox, no network...</button> ' +
      '<button class="btn sm" data-atc="obuildrun"' + (busy || running || !ready || !emuOk || !cacheOk ? ' disabled' : '') + '>No-network build, then run in the emulator...</button> ';
    if (b && b.state && b.state !== 'idle') {
      var viaSb = b.isolation === 'windows-sandbox'; var isPrep = b.kind === 'cache-prepare';
      var envText = isPrep ? 'Offline cache preparation - Windows Sandbox, network ON' : viaSb ? 'Windows Sandbox build - network ' + (b.network === 'off' ? 'OFF' : 'ON') : 'Local build - NOT isolated';
      out += '<div class="atc-muted" style="margin-top:8px">' + esc(b.project || '') + ' (' + esc(envText) + ') - ' + (running ? 'running' : 'finished') + (b.previous ? ' (the previous run, kept in the project)' : '') + '</div>' + listHtml(isPrep ? PREP : STAGES, b.stages, 'atc-stages');
      if (running && b.phase) out += '<div class="atc-note" role="status">' + esc(b.phase) + '</div>';
      if (b.emulatorRequested && !(b.summary && b.summary.emulator && b.summary.emulator.status === 'not_approved')) out += listHtml(EMU, b.emulatorSteps, 'atc-stages');
      var r = b.result;
      if (r) out += '<div class="atc-note">' + esc(r.status === 'passed' ? 'Passed.' : r.status === 'blocked' ? 'Blocked.' : 'Did not pass.') + (r.reason ? ' ' + esc(r.reason) : '') + (r.failedStep ? ' (at ' + esc(r.failedStep) + ')' : '') + (r.note ? '<br><span class="atc-muted">' + esc(r.note) + '</span>' : '') + '</div>';
      var s = b.summary || {}; var bits = [];
      if (s.dependencies != null) bits.push(esc(s.dependencies) + ' dependencies resolved' + (s.repositories && s.repositories.length ? ' from ' + esc(s.repositories.join(', ')) : ''));
      if (s.unitTests) bits.push(esc(s.unitTests.tests) + ' unit tests, ' + esc((s.unitTests.failures || 0) + (s.unitTests.errors || 0)) + ' failed');
      if (s.apk) bits.push('APK ' + esc(Math.round(s.apk.bytes / 1024)) + ' KB, SHA-256 ' + esc(String(s.apk.sha256).slice(0, 16)) + '...');
      if (s.emulator) bits.push(s.emulator.status === 'not_approved' ? 'emulator: NOT approved, it did not run' : 'emulator: ' + esc(s.emulator.status) + (s.emulator.processAlive ? ', app alive' : '') + (s.emulator.crashed ? ', CRASHED' : ''));
      if (s.cache) bits.push('offline cache: ' + esc(s.cache.fileCount) + ' files, ' + esc(mb(s.cache.bytes)) + ', fingerprint ' + esc(s.cache.fingerprint) + '...');
      if (bits.length) out += '<div class="atc-muted">' + bits.join(' &middot; ') + '</div>';
      var sb = s.sandbox;
      if (sb) {
        var ho = sb.hostObserved || {}; var ok = ho.ok === true;
        out += '<div class="atc-box"><b>Windows Sandbox: what this app checked itself, outside the VM</b><br>' +
          (ok ? 'toolchain unchanged &middot; read-only input unchanged &middot; canary file unchanged &middot; results folder plain' + (ho.offlineCacheUnchanged === true ? ' &middot; offline cache unchanged' : '') : '<span class="atc-warn">A CHECK FAILED: ' + [ho.toolchainUnchanged === false ? 'toolchain changed' : '', ho.readOnlyInputUnchanged === false ? 'read-only input changed' : '', ho.hostCanaryUnchanged === false ? 'canary changed' : '', ho.outputFolderIsPlain === false ? 'results folder not plain' : '', ho.offlineCacheUnchanged === false ? 'offline cache changed' : ''].filter(Boolean).map(esc).join(', ') + ' (the run is not used)</span>') + '<br>' +
          '<span class="atc-muted">The VM\'s own report of its controls: ' + (sb.controlsPass ? 'passed' : 'FAILED') + ' (it can be forged by the build, so it is not what decides). ' + (sb.networkOff ? 'Network was OFF inside the VM (the VM\'s own probe found no DNS and no TCP; this app cannot observe the VM\'s network from outside).' : 'Network was ON inside the VM.') + (sb.junkBytes ? ' ' + esc(Math.round(sb.junkBytes / 1048576)) + ' MB of unexpected files were removed.' : '') + (sb.linksRemoved ? ' ' + esc(sb.linksRemoved) + ' link(s) were removed.' : '') + '</span>' +
          (sb.ledger && sb.ledger.startedSeq != null ? '<br><span class="atc-muted">Execution record: entries ' + esc(sb.ledger.startedSeq) + ' and ' + esc(sb.ledger.finishedSeq) + (sb.ledger.verified ? ', hash chain valid' : ', hash chain NOT verified') + '.</span>' : '') + '</div>';
      }
      if (s.violations && s.violations.length) out += '<ul class="atc-viol">' + s.violations.map(function (v) { return '<li>' + esc(v.where || '') + ' ' + esc(v.code) + ' <span class="atc-muted">' + esc(v.detail) + '</span></li>'; }).join('') + '</ul>';
      out += '<div class="atc-muted">' + esc(b.label || (viaSb ? (b.network === 'off' ? 'Running inside Windows Sandbox with NO network (a disposable VM; dependencies only from the offline cache). Not "verified". The stage list fills in when the VM is done.' : 'Running inside Windows Sandbox (a disposable VM). Network is ON inside it: the VM can reach the internet and one Windows service of this PC (TCP port 135). Not "verified". The stage list fills in when the VM is done.') : LABEL)) + '</div>';
    }
    return out + '</div>';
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
      buildBoxHtml(st, p, busy) +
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

  var api = { buildBoxHtml: buildBoxHtml, cardHtml: cardHtml, stagesHtml: stagesHtml, say: say, esc: esc, STAGES: STAGES, LABEL: LABEL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CSAndroidToolchainView = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));

/* =====================================================================
   dualbrain/view.js - pure HTML rendering for the (experimental, off-by-default) Dual-Brain workspace.
   No DOM access and no IPC: every function takes plain data and returns a string, so it is unit-tested in Node. Everything that came from the
   main process is escaped. The screen DISPLAYS what the main process reports; it cannot approve a run (a native dialog does), cannot choose a
   verdict (only the independent verifier can), cannot load a model directly, and never shows or sends a file path.
   ===================================================================== */
(function (root) {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }

  var BANNER = 'Dual-Brain: Brain A plans and reviews, Brain B proposes patches, an independent STRUCTURAL checker looks at each patch (it does not run any code or any test). Everything is a PROPOSAL: nothing is written to any project. ' +
    'Models are never downloaded here, and a model is loaded only when a run you approved needs it and the memory check passes. These are application-level controls, not operating-system isolation.';

  /* C4: what the checker is, said once and used everywhere. The app's check is structural; the run state called 'verified' in the database means ONLY this. */
  var STATUS_LABEL = { verified: 'structural check passed' };
  var SCOPE = 'The structural check looks at the shape of the patch: it parses, matches the contract, uses safe file names, stays within size limits, contains no secrets or embedded instructions, and contains the text the goal asked for. It does NOT run the code, build it or run any test.';
  var NOT_RUN = 'Nothing was executed. This proposal has not been run, built or tested: treat it as a draft, apply it only through your project\'s normal review, and run its own tests.';
  // events and details come from the main process in database vocabulary (run.verified, status: verified): shown in the honest vocabulary too
  function lab(x) { return String(x == null ? '' : x).replace(/\bverified\b/g, 'structural check passed'); }
  var ACTIVE = ['planning', 'executing', 'repairing', 'verifying', 'running'];
  function isActive(s) { return ACTIVE.indexOf(s) >= 0; }

  function settingsCardHtml(st) {
    return '<div class="card" id="dbSettingsCard"><h3>Dual-Brain <span class="db-chip">experimental</span></h3>' +
      '<p class="db-muted">Two local models working on a goal with an independent checker. Off by default; runs only produce proposals.</p>' +
      '<label class="db-row"><input type="checkbox" data-db="toggle"' + (st && st.enabled ? ' checked' : '') + '> Turn on Dual-Brain</label>' +
      (st && st.enabled ? '<label class="db-row"><input type="checkbox" data-db="htoggle"' + (st.handoffEnabled ? ' checked' : '') + '> Allow handing a checked proposal to the native coding agent <span class="db-chip">experimental, off by default</span></label><p class="db-muted">Dual-Brain never writes to your project or runs anything. A hand-off only lets the native agent show you the exact changes for review, after you approve them.</p>' : '') + '</div>';
  }

  /* what the shared memory lease will ask for: the measured size (+15%) when the model was ever measured, else the registered estimate; plus the floor */
  function need(m, floorMb) {
    var base = m.measured_mb ? Math.max(256, Math.ceil(m.measured_mb * 1.15)) : m.est_memory_mb;
    return { base: base, total: base + floorMb, measured: !!m.measured_mb };
  }
  function admission(m, res, loadedKeys) {
    if (m.runtime === 'mock') return { cls: 'ok', text: 'always available (no model is loaded)' };
    if (!m.installed) return { cls: 'warn', text: 'not installed (never downloaded automatically)' };
    if (loadedKeys.indexOf(m.model_key) >= 0) return { cls: 'ok', text: 'loaded now' };
    var n = need(m, res.floorMb);
    var ok = res.freeMemoryMb >= n.total;
    return { cls: ok ? 'ok' : 'bad', text: (ok ? 'would be admitted' : 'would be refused (BLOCKED_RESOURCE)') + ': needs ' + n.total + ' MB free (' + n.base + ' ' + (n.measured ? 'measured +15%' : 'estimated') + ' + ' + res.floorMb + ' floor), ' + res.freeMemoryMb + ' MB free now' };
  }

  function resourcesHtml(st) {
    var r = st.resources; if (!r) return '<div class="db-box"><div class="db-h">Resources</div><p class="db-muted">Reading this computer…</p></div>';
    var pr = st.probe, loaded = (pr && pr.models ? pr.models.filter(function (x) { return x.loaded; }).map(function (x) { return x.name; }) : []);
    var lease = r.activeLease
      ? '<span class="db-state db-st-running">held</span> ' + esc(r.activeLease.kind) + ' · ' + esc(r.activeLease.model || 'training job') + ' · owner ' + esc(r.activeLease.owner)
      : '<span class="db-state">free</span> nothing is using the shared compute lease';
    var rows = (r.models || []).map(function (m) {
      var a = admission(m, r, loaded);
      return '<tr><td>' + esc(m.display_name) + '<div class="db-muted">' + esc(m.model_key) + '</div></td><td>' + esc(m.role) + '</td><td>' + esc(m.runtime) + '</td>' +
        '<td>' + esc(m.est_memory_mb) + ' MB</td><td>' + (m.measured_mb ? esc(m.measured_mb) + ' MB' : '<span class="db-muted">not measured</span>') + '</td>' +
        '<td><span class="db-state db-adm-' + a.cls + '">' + esc(a.text) + '</span></td></tr>';
    }).join('');
    var server = pr ? (pr.server && pr.server.running ? 'running, version ' + esc(pr.server.version) + (loaded.length ? ', loaded: ' + esc(loaded.join(', ')) : ', no model loaded') : 'not reachable on this computer') : 'not checked yet';
    return '<div class="db-box"><div class="db-h">Resources</div>' +
      '<div class="db-row"><b>' + esc(r.freeMemoryMb) + ' MB</b> free memory · floor ' + esc(r.floorMb) + ' MB kept for the system</div>' +
      '<div class="db-row">Shared compute lease: ' + lease + '</div>' +
      '<div class="db-row">Local model server: ' + server + ' <button class="cs-btn" data-db="probe"' + (st.busy ? ' disabled' : '') + '>Check model server</button></div>' +
      '<table class="db-table"><thead><tr><th>Model</th><th>Role</th><th>Runtime</th><th>Registered</th><th>Measured</th><th>Memory check now</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<p class="db-muted">The check is an estimate shown here; the shared lease makes the real decision when a run starts. A model that does not fit is blocked, not forced.</p></div>';
  }

  function brainsHtml(st) {
    var r = st.resources; if (!r) return '';
    var planners = (r.models || []).filter(function (m) { return m.role === 'planner' && m.installed; });
    var coders = (r.models || []).filter(function (m) { return m.role === 'coder' && m.installed; });
    function opts(list, sel) { return list.map(function (m) { return '<option value="' + esc(m.model_key) + '"' + (m.model_key === sel ? ' selected' : '') + '>' + esc(m.display_name) + (m.runtime === 'mock' ? '' : ' - ' + esc(m.model_key)) + '</option>'; }).join(''); }
    var f = st.form || {};
    var pol = (r.policies || []).map(function (p) { return '<li><b>' + esc(p.agent) + '</b>: ' + esc((p.capabilities || []).join(', ')) + '</li>'; }).join('');
    return '<div class="db-box"><div class="db-h">New run</div>' +
      '<label class="db-row">Title <input id="dbTitle" maxlength="120" value="' + esc(f.title || '') + '" style="min-width:320px"></label>' +
      '<label class="db-col">Goal<textarea id="dbGoal" rows="3" maxlength="4000">' + esc(f.goal || '') + '</textarea></label>' +
      '<div class="db-row"><label>Brain A (plans, reviews) <select id="dbBrainA">' + opts(planners, f.brainA) + '</select></label>' +
      '<label>Brain B (proposes patches) <select id="dbBrainB">' + opts(coders, f.brainB) + '</select></label>' +
      '<label>Repairs allowed <input id="dbRepair" type="number" min="0" max="3" value="' + esc(f.repairLimit == null ? 1 : f.repairLimit) + '" style="width:60px"></label></div>' +
      '<div class="db-row"><button class="cs-btn cs-btn-primary" data-db="create"' + (st.busy || !planners.length || !coders.length ? ' disabled' : '') + '>Create run</button>' +
      '<span class="db-muted">Creating a run loads nothing. Starting needs your approval in a native dialog.</span></div>' +
      '<details><summary class="db-muted">What each agent is allowed to do (fixed, not editable here)</summary><ul class="db-list">' + pol + '</ul></details></div>';
  }

  function chip(status) {
    var cls = status === 'verified' ? 'db-st-info' : status === 'completed' ? 'db-st-ok' : status === 'failed' || status === 'cancelled' ? 'db-st-bad' : status === 'blocked' || status === 'awaiting_approval' ? 'db-st-warn' : isActive(status) ? 'db-st-running' : '';
    return '<span class="db-state ' + cls + '">' + esc(STATUS_LABEL[status] || String(status || '').replace(/_/g, ' ')) + '</span>';
  }

  function runRow(r, sel) {
    return '<tr' + (sel === r.run_id ? ' class="db-sel"' : '') + '><td><button class="db-link" data-db="open" data-id="' + esc(r.run_id) + '">' + esc(r.title) + '</button></td><td>' + chip(r.status) + '</td>' +
      '<td>' + esc(r.brain_a_model) + ' / ' + esc(r.brain_b_model) + '</td><td>' + esc(r.repairs_used) + '/' + esc(r.repair_limit) + '</td><td>' + esc(String(r.created_at || '').slice(0, 16).replace('T', ' ')) + '</td></tr>';
  }

  function summarize(d) {
    if (!d || typeof d !== 'object') return '';
    var parts = [];
    Object.keys(d).slice(0, 6).forEach(function (k) {
      var v = d[k]; if (v == null || typeof v === 'object') return;
      parts.push(k + ': ' + lab(String(v).slice(0, 80)));
    });
    return parts.join(' · ');
  }
  function actorCls(a) { return a === 'brain_a' ? 'db-a' : a === 'brain_b' ? 'db-b' : a === 'verifier' ? 'db-v' : a === 'user' ? 'db-u' : 'db-o'; }
  function actorName(a) { return a === 'brain_a' ? 'Brain A' : a === 'brain_b' ? 'Brain B' : a === 'verifier' ? 'Structural checker' : a === 'user' ? 'You' : 'Orchestrator'; }

  function verifierHtml(run) {
    var vs = run.verifications || [];
    if (!vs.length) return '<p class="db-muted">No structural check yet. A run reaches "structural check passed" only when the independent checker passes the latest patch; that never means the code was run or tested.</p>';
    return vs.map(function (v) {
      var checks = (v.checks || []).map(function (c) { var good = c.ok === true || (c.ok === undefined && c.pass === true); return '<li><span class="db-state ' + (good ? 'db-st-ok' : 'db-st-bad') + '">' + (good ? 'pass' : 'fail') + '</span> ' + esc(c.name || c.check || '') + (c.detail && !good ? ' <span class="db-muted">' + esc(String(c.detail).slice(0, 160)) + '</span>' : '') + '</li>'; }).join('');
      return '<div class="db-vbox"><div class="db-row"><b>' + esc(v.verifier) + '</b> ' + chip(v.verdict === 'pass' ? 'verified' : 'failed') + ' <span class="db-muted">' + esc(String(v.decided_at || '').slice(0, 19).replace('T', ' ')) + '</span></div><ul class="db-list">' + checks + '</ul></div>';
    }).join('');
  }

  /* the workspace-guard preflight of a patch proposal (DB-5.7): names and fixed reasons only */
  function checkHtml(c) {
    if (!c) return '';
    if (!c.workspaceOpen) return '<div class="db-warn" role="status"><b>No project is open.</b> Open a project first; nothing can be checked against the disk without one.</div>';
    var rows = (c.verdicts || []).map(function (f) { return '<tr><td>' + esc(f.target) + '</td><td><span class="db-state ' + (f.status === 'ok' ? 'db-st-ok' : 'db-st-bad') + '">' + (f.status === 'ok' ? 'passes' : 'refused') + '</span></td><td class="db-muted">' + esc(f.reason) + '</td></tr>'; }).join('');
    var bad = (c.verdicts || []).filter(function (f) { return f.status !== 'ok'; }).length;
    return '<div class="db-h">Workspace guard (preflight)</div><div class="db-' + (c.clean ? 'note' : 'warn') + '" role="status">' + (c.clean ? 'All ' + esc((c.verdicts || []).length) + ' file(s) pass the application\'s own workspace guard.' : esc(bad) + ' of ' + esc((c.verdicts || []).length) + ' file(s) are refused; this proposal cannot be applied as it is.') +
      ' A pass is not a permission: the guard checks again at write time, and the structural check above is not a test run.</div><table class="db-table"><tbody>' + rows + '</tbody></table>';
  }
  /* DB-5.9: the controlled hand-off of a checked proposal to the native coding agent. Every sentence about what happened comes from the main process (its
     label and states are shown as received); this page never composes a result. The strongest word appears only when the main process says so. */
  var APP_LABEL = { applied: 'changes applied', partially_applied: 'partially applied', not_applied: 'not applied', changed_since_approval: 'files differ from the approval' };
  var TEST_LABEL = { passed: 'tests passed', failed: 'tests failed', blocked: 'execution blocked', not_tested: 'not tested' };
  function handoffHtml(st) {
    if (!st.handoffEnabled || !st.artifactId) return '';
    var h = st.hand && st.hand.view, a = st.hand && st.hand.assessment, msg = st.hand && st.hand.message;
    var out = '<div class="db-h">Hand off to the native coding agent</div>';
    if (msg) out += '<div class="db-note" role="status">' + esc(msg) + '</div>';
    if (!h) return out + '<div class="db-row"><button class="cs-btn" data-db="hprepare"' + (st.busy ? ' disabled' : '') + '>Prepare a hand-off…</button><span class="db-muted">Nothing is changed. You will see the exact files and test commands first.</span></div>';
    var files = (h.changes || []).map(function (c) { return '<tr><td>' + esc(c.op) + '</td><td>' + esc(c.target) + '</td><td>' + esc(c.bytes) + ' B</td><td><code>' + esc(c.sha256) + '</code></td></tr>'; }).join('');
    var cmds = (h.commands || []).length ? (h.commands || []).map(function (c) { return '<code>' + esc(c.join(' ')) + '</code>'; }).join(' · ') : '<span class="db-muted">none approved</span>';
    var iso = h.isolation || {};
    out += '<div class="db-muted">Proposal ' + esc(h.proposalSha256) + ' · hand-off ' + esc(h.handoffHash) + ' · ' + chip(h.status) + (h.expiresAt ? ' · valid until ' + esc(String(h.expiresAt).slice(11, 16)) : '') + '</div>' +
      '<table class="db-table"><thead><tr><th>Change</th><th>File</th><th>Size</th><th>Hash</th></tr></thead><tbody>' + files + '</tbody></table>' +
      '<div class="db-row">Test commands that would be approved: ' + cmds + '</div>' +
      ((h.execConfigTouched || []).length ? '<div class="db-warn" role="alert">This proposal changes files that decide what tests run (' + esc(h.execConfigTouched.join(', ')) + '): tests will not run from this hand-off.</div>' : '') +
      (iso.verified ? '<div class="db-note">Tests may run only inside the attested isolation "' + esc(iso.kind) + '".</div>' : '<div class="db-warn" role="note"><b>Tests cannot run.</b> ' + esc(iso.reason || 'No verified isolation.') + ' The result will say <b>execution blocked</b> or <b>not tested</b>, never more.</div>');
    var btn = '';
    if (h.status === 'prepared') btn += '<button class="cs-btn cs-btn-primary" data-db="happrove" data-id="' + esc(h.handoffId) + '"' + (st.busy ? ' disabled' : '') + '>Approve these exact changes…</button>';
    if (h.status === 'approved' || h.status === 'handed_off') btn += '<button class="cs-btn cs-btn-primary" data-db="htake" data-id="' + esc(h.handoffId) + '"' + (st.busy ? ' disabled' : '') + '>Send to the native agent for review</button><button class="cs-btn" data-db="hassess" data-id="' + esc(h.handoffId) + '"' + (st.busy ? ' disabled' : '') + '>Check what was applied</button>';
    if (['prepared', 'approved', 'handed_off'].indexOf(h.status) >= 0) btn += '<button class="cs-btn" data-db="hcancel" data-id="' + esc(h.handoffId) + '">Cancel hand-off</button>';
    out += '<div class="db-row">' + btn + '</div>';
    if (a) {
      var rows = (a.changes || []).map(function (c) { return '<tr><td>' + esc(c.target) + '</td><td><span class="db-state ' + (c.state === 'applied' ? 'db-st-info' : c.state === 'differs' ? 'db-st-bad' : '') + '">' + esc(c.state.replace(/_/g, ' ')) + '</span></td></tr>'; }).join('');
      out += '<div class="db-h">What the disk shows</div><div class="db-' + (a.verified ? 'note' : 'warn') + '" role="status"><b>' + esc(a.label) + '</b></div>' +
        '<div class="db-row"><span class="db-state ' + (a.application === 'applied' ? 'db-st-info' : 'db-st-bad') + '">' + esc(APP_LABEL[a.application] || a.application) + '</span><span class="db-state ' + (a.tests && a.tests.state === 'passed' ? 'db-st-ok' : a.tests && a.tests.state === 'failed' ? 'db-st-bad' : 'db-st-warn') + '">' + esc(TEST_LABEL[a.tests && a.tests.state] || (a.tests && a.tests.state)) + '</span></div>' +
        (a.tests && a.tests.reason ? '<div class="db-muted">' + esc(a.tests.reason) + '</div>' : '') + '<table class="db-table"><tbody>' + rows + '</tbody></table>';
    }
    return out;
  }
  function detailHtml(st) {
    var d = st.detail; if (!d) return '<div class="db-box"><div class="db-h">Run</div><p class="db-muted">Select a run to see its conversation, patch and verification.</p></div>';
    var ev = st.events || [];
    var live = isActive(d.status);
    var chat = '<div class="db-chat" id="dbChat"><div class="db-msg db-u"><div class="db-who">You</div>' + esc(d.goal) + '</div>' +
      ev.map(function (e) {
        var s = summarize(e.detail);
        return '<div class="db-msg ' + actorCls(e.actor) + '"><div class="db-who">' + esc(actorName(e.actor)) + ' <span class="db-muted">' + esc(lab(e.kind)) + ' · ' + esc(String(e.ts || '').slice(11, 19)) + '</span></div>' + (s ? '<div class="db-muted">' + esc(s) + '</div>' : '') + '</div>';
      }).join('') + '</div>';
    var arts = (d.artifacts || []).map(function (a) { return '<tr><td>' + esc(a.kind) + '</td><td>' + esc(a.producer) + '</td><td>' + esc(a.bytes) + ' B</td><td><code>' + esc(String(a.sha256 || '').slice(0, 12)) + '</code></td><td><button class="cs-btn" data-db="artifact" data-id="' + esc(a.artifact_id) + '">View</button></td></tr>'; }).join('');
    var tasks = (d.tasks || []).map(function (t) { return '<li>' + esc(t.owner) + ' · ' + esc(t.kind) + ' ' + chip(t.status) + '</li>'; }).join('');
    var recovery = d.failure_code ? '<div class="db-warn" role="alert"><b>' + esc(d.failure_code) + '</b> ' + esc(d.failure_detail || '') + '<br>' + (d.status === 'blocked' ? 'Blocked, not failed: nothing was forced. Free memory or wait for the other job, then start the run again.' : 'Repairs used ' + esc(d.repairs_used) + ' of ' + esc(d.repair_limit) + '.') + '</div>' : '';
    var buttons = '';
    if (d.status === 'awaiting_approval') buttons += '<button class="cs-btn cs-btn-primary" data-db="approve" data-id="' + esc(d.run_id) + '">Review and approve…</button>';
    if (d.status === 'approved' || d.status === 'blocked') buttons += '<button class="cs-btn cs-btn-primary" data-db="start" data-id="' + esc(d.run_id) + '">Start</button>';
    if (live || d.status === 'awaiting_approval' || d.status === 'approved' || d.status === 'blocked') buttons += '<button class="cs-btn" data-db="cancel" data-id="' + esc(d.run_id) + '">Cancel</button>';
    var isPatch = st.artifact && typeof st.artifact === 'object' && Array.isArray(st.artifact.changes);
    var art = st.artifact ? '<div class="db-box"><div class="db-h">Proposal (display only)</div><pre class="db-pre">' + esc(typeof st.artifact === 'string' ? st.artifact : JSON.stringify(st.artifact, null, 2)).slice(0, 6000) + '</pre>' +
      (isPatch && st.artifactId ? '<div class="db-row"><button class="cs-btn" data-db="check" data-id="' + esc(st.artifactId) + '"' + (st.busy ? ' disabled' : '') + '>Check against the open project</button><span class="db-muted">Read-only: nothing is written to the project.</span></div>' : '') +
      checkHtml(st.check) + handoffHtml(st) + '</div>' : '';
    return '<div class="db-box" id="dbDetail"><div class="db-row"><div class="db-h">' + esc(d.title) + '</div>' + chip(d.status) + '<span class="db-muted">Brain A ' + esc(d.brain_a_model) + ' · Brain B ' + esc(d.brain_b_model) + '</span></div>' +
      recovery + (d.status === 'verified' ? '<div class="db-warn" role="note">' + esc(NOT_RUN) + '</div>' : '') + '<div class="db-row">' + buttons + '</div>' +
      '<div class="db-cols"><div><div class="db-h">Conversation and events</div>' + chat + '</div>' +
      '<div><div class="db-h">Independent structural check</div><p class="db-muted">' + esc(SCOPE) + '</p>' + verifierHtml(d) +
      '<div class="db-h">Tasks</div><ul class="db-list">' + (tasks || '<li class="db-muted">none yet</li>') + '</ul>' +
      '<div class="db-h">Artifacts</div>' + (arts ? '<table class="db-table"><tbody>' + arts + '</tbody></table>' : '<p class="db-muted">none yet</p>') + '</div></div>' + art + '</div>';
  }

  function screenHtml(st) {
    st = st || {};
    if (!st.enabled) return '<div class="db-wrap"><h2>Dual-Brain</h2><p class="db-muted">Dual-Brain is turned off. Turn it on in Settings.</p></div>';
    var runs = st.runs || [];
    var table = runs.length ? '<table class="db-table"><thead><tr><th>Run</th><th>State</th><th>Brain A / Brain B</th><th>Repairs</th><th>Created</th></tr></thead><tbody>' + runs.map(function (r) { return runRow(r, st.detail && st.detail.run_id); }).join('') + '</tbody></table>' : '<p class="db-muted">No runs yet.</p>';
    return '<div class="db-wrap"><div class="db-head"><h2>Dual-Brain workspace</h2><span class="db-chip">experimental</span><span class="db-muted">' + esc(st.phase || '') + '</span></div>' +
      '<div class="db-banner" role="note">' + esc(BANNER) + '</div>' +
      (st.notice ? '<div class="db-note" role="status">' + esc(st.notice) + '</div>' : '') +
      (st.error ? '<div class="db-warn" role="alert">' + esc(st.error) + '</div>' : '') +
      resourcesHtml(st) + brainsHtml(st) +
      '<div class="db-box"><div class="db-h">Runs (history)</div>' + table + '</div>' + detailHtml(st) + '</div>';
  }

  var api = { handoffHtml: handoffHtml, lab: lab, STATUS_LABEL: STATUS_LABEL, SCOPE: SCOPE, NOT_RUN: NOT_RUN, checkHtml: checkHtml, esc: esc, BANNER: BANNER, need: need, admission: admission, chip: chip, isActive: isActive, summarize: summarize, resourcesHtml: resourcesHtml, detailHtml: detailHtml, verifierHtml: verifierHtml, settingsCardHtml: settingsCardHtml, screenHtml: screenHtml };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CSDualBrainView = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));

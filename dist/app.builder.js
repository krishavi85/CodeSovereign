/* Builder integration (experimental, off by default): slice S1, the planner brief.
   Settings: a card with one switch ("Planner brief"). The flag is held by the main process; turning it on shows a native confirmation there, so this page cannot flip it alone.
   Welcome: when the flag is on, a "Planner brief" button asks SovereignMind (through the main process, with a read-only scoped channel) for questions, risks and an outline.
   The reply is shown as "Planner notes (model-generated)". It is advice only: it changes nothing unless the person clicks "Keep notes", which saves them as a plain file
   (.sovereign/planner-notes.md) in the project. The contract and the checks that decide "verified" are not touched.
   Slice S2 (flag "Plan proposal"): a "Propose a plan" button asks SovereignMind for a task list. The main process AND this page validate it against dist/builder-plan.js (only the builder's own
   specialists, a fixed format, bounded; everything else is shown as discarded with a reason). Nothing runs until the person clicks "Run this plan"; the run is the builder's normal
   Engine.Orchestrator, and the result shown is what its own checks report. */
(function () {
  'use strict';
  var st = { loaded: false, flags: { mindBrief: false, mindPlan: false, mindMemory: false, clawEvents: false }, mem: null, memBusy: false, memResult: null, notes: [], approved: [], noteBusy: '', noteMsg: '', req: [], reminders: [], reqBusy: false, reqMsg: '', agentsEnabled: false, busy: '', brief: null, error: '', kept: false, t0: 0, tick: null, audit: null,
    plan: null, planBusy: false, planError: '', planT0: 0, planTick: null, planRun: null, planRunning: false, planRequest: '' };

  function api() { return window.desktop && window.desktop.builder ? window.desktop.builder : null; }
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }

  function refresh() {
    var a = api(); if (!a) return Promise.resolve();
    return a.flags().then(function (r) { if (r && r.ok) { st.flags = r.flags || st.flags; st.agentsEnabled = r.agentsEnabled === true; } st.loaded = true; }, function () { st.loaded = true; }).then(loadNotes).then(loadClaw).then(function () { paintBadge(); });
  }
  function lbl(verb, text) { return ' aria-label="' + esc(verb + ': ' + String(text == null ? '' : text).slice(0, 60)) + '"'; }
  function loadNotes() {
    var a = api(); if (!a || !a.notes) return Promise.resolve();
    return a.notes().then(function (r) { st.notes = r && r.ok && Array.isArray(r.notes) ? r.notes.slice(0, 30) : []; st.approved = r && r.ok && Array.isArray(r.approved) ? r.approved.slice(0, 30) : []; }, function () { st.notes = []; st.approved = []; });
  }
  // Approve or delete (the main process shows a native confirmation with the exact text) or reject one of the builder's notes.
  function decideNote(id, decision) {
    var a = api(); if (!a || !a.decideNote || st.noteBusy) return;
    st.noteBusy = id; st.noteMsg = ''; paintSettings();
    a.decideNote(id, decision).then(function (r) {
      st.noteBusy = '';
      if (r && r.ok) {
        st.notes = Array.isArray(r.notes) ? r.notes.slice(0, 30) : st.notes; st.approved = Array.isArray(r.approved) ? r.approved.slice(0, 30) : st.approved;
        st.noteMsg = r.cancelled ? (decision === 'delete' ? 'Not deleted.' : 'Not approved.') : (decision === 'approve' ? 'Approved. SovereignMind can now recall that note.' : (decision === 'delete' ? 'Deleted. SovereignMind will no longer recall it.' : 'Rejected.'));
      }
      else st.noteMsg = (r && r.error) || 'The note was not changed.';
      paintSettings();
    }, function () { st.noteBusy = ''; st.noteMsg = 'The note was not changed.'; paintSettings(); });
  }
  function notesListHtml() {
    if (!st.notes.length && !st.approved.length && !st.noteMsg) return '';
    var dis = st.noteBusy ? ' disabled' : '';
    return '<div class="bld-sec"><div class="bld-sec-h">Notes waiting for your approval</div>' + (st.notes.length ? '<div class="bld-desc">Written by the app from its check results. Nothing here is used by SovereignMind until you approve it.</div><ul>' + st.notes.map(function (n) {
      return '<li>' + esc(n.text) + ' <button type="button" class="bld-btn" data-note="' + esc(n.id) + '" data-decision="approve"' + dis + lbl('Approve note', n.text) + '>Approve</button> <button type="button" class="bld-btn" data-note="' + esc(n.id) + '" data-decision="reject"' + dis + lbl('Reject note', n.text) + '>Reject</button></li>';
    }).join('') + '</ul>' : '<div class="bld-desc">None waiting.</div>') +
      (st.approved.length ? '<div class="bld-sec-h">Approved builder notes (SovereignMind can recall these)</div><ul>' + st.approved.map(function (n) {
        return '<li>' + esc(n.text) + ' <button type="button" class="bld-btn" data-note="' + esc(n.id) + '" data-decision="delete"' + dis + lbl('Delete note', n.text) + '>Delete</button></li>';
      }).join('') + '</ul>' : '') +
      (st.noteMsg ? '<div class="bld-desc" role="status">' + esc(st.noteMsg) + '</div>' : '') + '</div>';
  }

  /* ---------------- project summary (the main process redacts and caps it again before anything is sent) ---------------- */
  function summary() {
    var files = [], deps = [], readme = '';
    try {
      var all = (window.Engine && Engine.FS && Engine.FS._list) ? Engine.FS._list() : {};
      Object.keys(all).forEach(function (p) { if (all[p] && all[p].type === 'file') files.push(p.replace(/^\/+/, '')); });
      files.sort();
      var pj = Engine.FS.read('/package.json');
      if (pj) { var j = JSON.parse(pj); deps = Object.keys(j.dependencies || {}).concat(Object.keys(j.devDependencies || {})); }
      readme = Engine.FS.read('/README.md') || '';
    } catch (_) { /* a project may have none of these */ }
    var name = 'Project';
    try { var p = Engine.Proj && Engine.Proj.current && Engine.Proj.current(); if (p && p.name) name = String(p.name); } catch (_) { /* default */ }
    return { project: name, files: files.slice(0, 400), deps: deps.slice(0, 200), readme: readme.slice(0, 20000) };
  }

  /* ---------------- Settings card ---------------- */
  function settingsHtml() {
    if (!api()) return '';
    var on = st.flags.mindBrief === true, onPlan = st.flags.mindPlan === true, onMem = st.flags.mindMemory === true;
    var why = !st.agentsEnabled ? '<div class="bld-desc">Turn on the Sovereign agents above first.</div>' : '';
    return '<div id="bldHost"><div class="card bld-card"><h3 class="cs-h3">Builder integration (experimental)</h3>' +
      '<div class="bld-desc">Optional helpers that let SovereignMind advise the app builder. Everything here is off by default. The helpers give advice only: whether a build is verified is still decided by the checks, never by what an agent says.</div>' +
      '<label class="bld-toggle"><input type="checkbox" id="bldBrief"' + (on ? ' checked' : '') + (st.busy === 'flag' || (!st.agentsEnabled && !on) ? ' disabled' : '') + '> <span><b>Planner brief</b> &mdash; before you generate an app, SovereignMind suggests questions, risks and an outline.</span></label>' + why +
      '<label class="bld-toggle"><input type="checkbox" id="bldPlanSw"' + (onPlan ? ' checked' : '') + (st.busy === 'flag' || (!st.agentsEnabled && !onPlan) ? ' disabled' : '') + '> <span><b>Plan proposal</b> &mdash; SovereignMind proposes a list of build steps. Only steps for the builder\'s own specialists are kept, and nothing runs until you click Run.</span></label>' +
      '<label class="bld-toggle"><input type="checkbox" id="bldMemSw"' + (onMem ? ' checked' : '') + (st.busy === 'flag' || (!st.agentsEnabled && !onMem) ? ' disabled' : '') + '> <span><b>Memory write-back</b> &mdash; after a verified build you can offer SovereignMind a few notes written by the app from its check results. They wait for your approval in SovereignMind; nothing is used before that.</span></label>' +
      (st.mem && onMem ? memHtml() : '') + notesListHtml() +
      '<label class="bld-toggle"><input type="checkbox" id="bldClawSw"' + (st.flags.clawEvents === true ? ' checked' : '') + (st.busy === 'flag' || (!st.agentsEnabled && st.flags.clawEvents !== true) ? ' disabled' : '') + '> <span><b>Claw events</b> &mdash; the app records build results in SovereignClaw, and SovereignClaw can remind you to re-verify a project. A reminder only shows a request; nothing runs until you click.</span></label>' +
      reqListHtml() + clawSettingsHtml() +
      '<div class="bld-desc">What is sent: your request, project file names, dependency names and the README, with secrets and key files left out. It goes only to SovereignMind on this computer, over a separate read-only channel that cannot write files, run commands or approve anything. Each request is logged (time, sizes, a fingerprint; never the text).</div>' +
      (st.error ? '<div class="bld-err">' + esc(st.error) + '</div>' : '') +
      '</div></div>';
  }
  function paintSettings() {
    var h = $('bldHost'); if (!h) return;
    var sec = h.getAttribute('data-set-sec'), disp = h.style.display;
    h.outerHTML = settingsHtml();
    var n = $('bldHost'); if (n) { n.__b = true; if (sec) { n.setAttribute('data-set-sec', sec); n.style.display = disp; } }
    bindSettings();
  }
  function bindFlag(id, flag) {
    var cb = $(id); if (!cb) return;
    cb.onchange = function () {
      var want = cb.checked; st.busy = 'flag'; st.error = ''; paintSettings();
      api().setFlag(flag, want).then(function (r) {
        st.busy = '';
        if (r && r.ok) { st.flags = r.flags || st.flags; } else st.error = (r && r.error) || 'The setting was not changed.';
        paintSettings();
        if (flag === 'clawEvents') loadClaw().then(paintSettings);
      }, function () { st.busy = ''; st.error = 'The setting was not changed.'; paintSettings(); });
    };
  }
  function bindSettings() {
    bindFlag('bldBrief', 'mindBrief'); bindFlag('bldPlanSw', 'mindPlan'); bindFlag('bldMemSw', 'mindMemory'); bindFlag('bldClawSw', 'clawEvents');
    var h = $('bldHost'); if (!h || !h.querySelectorAll) return;
    bindClaw(h);
    var ms = $('bldMemSend'); if (ms) ms.onclick = sendMem;
    Array.prototype.forEach.call(h.querySelectorAll('button[data-note]'), function (b) { b.onclick = function () { decideNote(b.getAttribute('data-note'), b.getAttribute('data-decision')); }; });
  }

  /* ---------------- Welcome: planner notes ---------------- */
  function listHtml(title, items) {
    if (!items || !items.length) return '';
    return '<div class="bld-sec"><div class="bld-sec-h">' + esc(title) + '</div><ul>' + items.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></div>';
  }
  function notesHtml() {
    if (!api() || st.flags.mindBrief !== true) return '';
    var body = '';
    if (st.busy === 'brief') {
      var secs = Math.max(0, Math.round((Date.now() - st.t0) / 1000));
      body = '<div class="bld-desc" role="status">Asking SovereignMind&hellip; ' + secs + ' s. A local model can take a minute. You can skip this and generate now.</div><button type="button" class="bld-btn" id="bldSkip">Skip</button>';
    } else if (st.error) {
      body = '<div class="bld-err">' + esc(st.error) + ' Generating works as usual.</div>';
    } else if (st.brief) {
      var a = st.brief;
      body = '<div class="bld-head">Planner notes (model-generated)</div><div class="bld-desc">Advice from a local model. It may be wrong, and it does not change the plan or the checks.</div>' +
        (a.structured ? listHtml('Questions to consider', a.questions) + listHtml('Risks', a.risks) + listHtml('Remembered decisions', a.remembered) + listHtml('Outline', a.outline) : '<div class="bld-sec"><div class="bld-text">' + esc(a.text) + '</div></div>') +
        '<div class="bld-actions">' + (st.kept ? '<span class="bld-desc">Saved to .sovereign/planner-notes.md</span>' : '<button type="button" class="bld-btn" id="bldKeep">Keep notes in the project</button>') + '<button type="button" class="bld-btn" id="bldDismiss">Dismiss</button></div>';
    }
    return '<div id="bldNotes" class="bld-panel" aria-live="polite">' + body + '</div>';
  }
  function buttonHtml() {
    if (!api()) return '';
    var plan = st.flags.mindPlan === true ? '<button type="button" id="bldPlanBtn" class="bld-btn"' + (st.planBusy ? ' disabled' : '') + ' title="Ask SovereignMind to propose build steps. Nothing runs until you click Run this plan">Propose a plan</button>' : '';
    if (st.flags.mindBrief !== true) return plan;
    return plan + '<button type="button" id="bldBriefBtn" class="bld-btn"' + (st.busy === 'brief' ? ' disabled' : '') + ' title="Ask SovereignMind for questions, risks and an outline before you generate">Planner brief</button>';
  }
  function paintNotes() {
    var n = $('bldNotes'), html = notesHtml();
    if (n) { if (html) n.outerHTML = html; else n.parentNode && n.parentNode.removeChild(n); }
    bindWelcome();
  }
  function bindWelcome() {
    bindPlan(); bindClaw(document);
    var b = $('bldBriefBtn'); if (b) b.onclick = run;
    var sk = $('bldSkip'); if (sk) sk.onclick = function () { st.busy = ''; st.brief = null; st.error = ''; clearTick(); paintBtn(); paintNotes(); };
    var dm = $('bldDismiss'); if (dm) dm.onclick = function () { st.brief = null; st.kept = false; paintNotes(); };
    var kp = $('bldKeep'); if (kp) kp.onclick = keep;
  }
  function paintBtn() { var b = $('bldBriefBtn'); if (b) b.disabled = st.busy === 'brief'; }
  function clearTick() { if (st.tick) { clearInterval(st.tick); st.tick = null; } }
  function run() {
    var ta = $('welcomePrompt'); var request = ta ? String(ta.value || '').trim() : '';
    if (!request) { st.error = 'Describe the app first, then ask for a brief.'; st.brief = null; paintNotes(); return; }
    var token = ++run.n; st.busy = 'brief'; st.error = ''; st.brief = null; st.kept = false; st.t0 = Date.now();
    var s = summary();
    paintBtn(); paintNotes();
    clearTick(); st.tick = setInterval(function () { if (st.busy === 'brief') paintNotes(); else clearTick(); }, 1000);
    api().brief({ project: s.project, request: request, context: { files: s.files, deps: s.deps, readme: s.readme } }).then(function (r) {
      if (token !== run.n || st.busy !== 'brief') return;     // skipped, or a newer request replaced this one
      st.busy = ''; clearTick();
      if (r && r.ok && r.advice) st.brief = r.advice; else st.error = (r && r.error) || 'The planner is not available.';
      paintBtn(); paintNotes();
    }, function () { if (token !== run.n) return; st.busy = ''; clearTick(); st.error = 'The planner is not available.'; paintBtn(); paintNotes(); });
  }
  run.n = 0;
  function keep() {
    var a = st.brief; if (!a) return;
    var L = ['# Planner notes (model-generated)', '', 'Advice from a local model, saved by you. It is not part of the plan and does not affect the checks.', ''];
    [['Questions to consider', a.questions], ['Risks', a.risks], ['Remembered decisions', a.remembered], ['Outline', a.outline]].forEach(function (p) { if (p[1] && p[1].length) { L.push('## ' + p[0], ''); p[1].forEach(function (x) { L.push('- ' + x); }); L.push(''); } });
    if (!a.structured && a.text) L.push(a.text, '');
    try { Engine.FS.write('/.sovereign/planner-notes.md', L.join('\n')); st.kept = true; } catch (_) { st.error = 'The notes could not be saved.'; }
    paintNotes();
  }

  /* ---------------- Welcome: plan proposal (S2) ---------------- */
  function validator() { return window.BuilderPlan || null; }
  function planHtml() {
    if (!api() || st.flags.mindPlan !== true) return '';
    var body = '';
    if (st.planBusy) {
      var secs = Math.max(0, Math.round((Date.now() - st.planT0) / 1000));
      body = '<div class="bld-desc" role="status">Asking SovereignMind for a plan&hellip; ' + secs + ' s. You can skip this and generate now.</div><button type="button" class="bld-btn" id="bldPlanSkip">Skip</button>';
    } else if (st.planError) {
      body = '<div class="bld-err">' + esc(st.planError) + ' Generating works as usual.</div>';
    } else if (st.plan) {
      var p = st.plan, L = (validator() && validator().LABEL) || {};
      body = '<div class="bld-head">Proposed plan (model-generated)</div><div class="bld-desc">Suggestions from a local model. Only steps for the builder\'s own specialists were kept. Nothing runs until you click Run this plan; running uses the normal builder and its checks, and these steps can write files in the current project.</div>' +
        '<ol class="bld-steps">' + p.tasks.map(function (t) { return '<li><b>' + esc(t.name) + '</b> <span class="bld-desc">(' + esc(L[t.agent] || t.agent) + (t.dependsOn.length ? '; after ' + esc(t.dependsOn.join(', ')) : '') + ')</span></li>'; }).join('') + '</ol>' +
        (p.dropped && p.dropped.length ? '<div class="bld-desc">' + p.dropped.length + ' proposed step' + (p.dropped.length === 1 ? ' was' : 's were') + ' discarded: ' + esc(p.dropped.slice(0, 5).map(function (d) { return (d.id ? d.id + ': ' : '') + d.reason; }).join('; ')) + (p.dropped.length > 5 ? '; &hellip;' : '') + '</div>' : '') +
        (p.ignored && p.ignored.length ? '<div class="bld-desc">Ignored extra fields: ' + esc(p.ignored.join(', ')) + '</div>' : '');
      if (st.planRunning) body += '<div class="bld-desc" role="status">Running the plan&hellip;</div>';
      else if (st.planRun) body += runHtml(st.planRun) + memHtml();
      body += '<div class="bld-actions">' + (st.planRun || st.planRunning ? '' : '<button type="button" class="bld-btn" id="bldPlanRun">Run this plan</button>') + '<button type="button" class="bld-btn" id="bldPlanDismiss"' + (st.planRunning ? ' disabled' : '') + '>Dismiss</button></div>';
    }
    return '<div id="bldPlan" class="bld-panel" aria-live="polite">' + body + '</div>';
  }
  function runHtml(r) {
    if (r.error) return '<div class="bld-err">The run stopped: ' + esc(r.error) + '</div>';
    return '<div class="bld-sec">' + (r.contract ? '<div class="bld-desc">Contract derived from your request: ' + (r.contract.entities.length ? esc(r.contract.entities.join(', ')) : 'no entities') + '; ' + r.contract.requirements + ' requirements. The checks below measure this contract.</div>' : '') + '<div class="bld-sec-h">Result, as reported by the builder\'s own checks</div><ul>' + r.tasks.map(function (t) { return '<li>' + esc(t.name) + ': <b>' + esc(t.status) + '</b></li>'; }).join('') + '</ul>' +
      (r.dod ? '<div class="bld-desc">Definition-of-Done: ' + esc(r.dod) + '</div>' : '') + '</div>';
  }
  /* ---------------- S3: offer notes from a verified run ---------------- */
  // Evidence is read from the builder's OWN records of this run (Definition-of-Done and the release certificate, both written after t0). No model text is used.
  function memEvidence(t0, snap) {
    try {
      var d = Engine.DoD && Engine.DoD.load();
      if (!d || levelOf(d) !== 'verified' || d.partial === true || !(d.generatedAt >= t0)) return null;
      var cert = (Engine.Sovereign && Engine.Sovereign.read('release-certificate.md')) || '';
      if (!/\*\*SOVEREIGN VERIFIED\*\*/.test(cert)) return null;
      var gen = /_Generated ([^_]+)_/.exec(cert);
      if (!gen || !(Date.parse(gen[1]) >= t0 - 1000)) return null;                  // a certificate left by an earlier run does not count
      if (!snap) return null;
      var ks = Object.keys(d.criteria || {});
      return { verified: true, project: summary().project, entities: snap.entities, stack: snap.stack,
        criteriaMet: ks.filter(function (k) { return d.criteria[k] === true; }).length, criteriaTotal: ks.length,
        assertions: d.detail && typeof d.detail.assertions === 'number' ? d.detail.assertions : 0 };
    } catch (_) { return null; }
  }
  function memHtml() {
    if (!api() || st.flags.mindMemory !== true) return '';
    var M = window.BuilderMemory, b = st.mem && M ? M.build(st.mem) : null;
    if (!b || !b.ok) return '<div id="bldMem" class="bld-sec"><div class="bld-desc">Memory write-back: this run is not SOVEREIGN VERIFIED, so there is nothing to offer SovereignMind.</div></div>';
    var res = st.memResult, body;
    if (st.memBusy) body = '<div class="bld-desc" role="status">Sending&hellip;</div>';
    else if (res && res.ok) body = '<div class="bld-desc" role="status">' + res.proposed + ' note' + (res.proposed === 1 ? '' : 's') + ' offered' + (res.duplicates ? ' (' + res.duplicates + ' already existed)' : '') + '. They are pending: approve or reject them under Settings, Builder integration. Nothing is used before you approve.</div>';
    else body = (res && res.error ? '<div class="bld-err">' + esc(res.error) + '</div>' : '') + '<div class="bld-actions"><button type="button" class="bld-btn" id="bldMemSend">Offer these to SovereignMind</button></div>';
    return '<div id="bldMem" class="bld-sec"><div class="bld-sec-h">Notes from this verified run</div><div class="bld-desc">Written by the app from its check results (not by a model). They stay pending in SovereignMind until you approve them there.</div><ul>' +
      b.items.map(function (i) { return '<li>' + esc(i.text) + '</li>'; }).join('') + '</ul>' + body + '</div>';
  }
  function sendMem() {
    if (st.memBusy || !st.mem || !api() || !api().remember || (st.memResult && st.memResult.ok)) return;
    st.memBusy = true; st.memResult = null; paintPlan(); paintSettings();
    api().remember({ evidence: st.mem }).then(function (r) { st.memBusy = false; st.memResult = r && r.ok ? r : { ok: false, error: (r && r.error) || 'The notes were not sent.' }; paintPlan(); loadNotes().then(function () { paintSettings(); }); },
      function () { st.memBusy = false; st.memResult = { ok: false, error: 'The notes were not sent.' }; paintPlan(); paintSettings(); });
  }
  function paintPlan() {
    var n = $('bldPlan'), html = planHtml();
    if (n) { if (html) n.outerHTML = html; else n.parentNode && n.parentNode.removeChild(n); }
    var b = $('bldPlanBtn'); if (b) b.disabled = st.planBusy;
    bindPlan();
  }
  function bindPlan() {
    var b = $('bldPlanBtn'); if (b) b.onclick = proposePlan;
    var sk = $('bldPlanSkip'); if (sk) sk.onclick = function () { st.planBusy = false; st.plan = null; st.planError = ''; clearPlanTick(); paintPlan(); };
    var dm = $('bldPlanDismiss'); if (dm) dm.onclick = function () { st.plan = null; st.planRun = null; st.planError = ''; paintPlan(); };
    var rn = $('bldPlanRun'); if (rn) rn.onclick = runPlan;
    var ms = $('bldMemSend'); if (ms) ms.onclick = sendMem;
  }
  function clearPlanTick() { if (st.planTick) { clearInterval(st.planTick); st.planTick = null; } }
  function proposePlan() {
    var ta = $('welcomePrompt'); var request = ta ? String(ta.value || '').trim() : '';
    if (!request) { st.planError = 'Describe the app first, then ask for a plan.'; st.plan = null; paintPlan(); return; }
    var token = ++proposePlan.n; st.planBusy = true; st.planError = ''; st.plan = null; st.planRun = null; st.planRequest = request; st.planT0 = Date.now();
    var s = summary();
    paintPlan();
    clearPlanTick(); st.planTick = setInterval(function () { if (st.planBusy) paintPlan(); else clearPlanTick(); }, 1000);
    api().plan({ project: s.project, request: request, context: { files: s.files, deps: s.deps, readme: s.readme } }).then(function (r) {
      if (token !== proposePlan.n || !st.planBusy) return;
      st.planBusy = false; clearPlanTick();
      if (r && r.ok && r.plan) {
        // validated in the main process already; validated again here, so what is shown and what can run is exactly what this page checked itself
        var v = validator() ? validator().validate(r.plan.tasks) : { tasks: [], dropped: [], ignored: [] };
        if (v.tasks.length) st.plan = { tasks: v.tasks, dropped: (r.plan.dropped || []).concat(v.dropped), ignored: (r.plan.ignored || []).concat(v.ignored) };
        else st.planError = 'The planner did not return a usable plan.';
      } else {
        st.planError = (r && r.error) || 'The planner is not available.';
        if (r && r.dropped && r.dropped.length) st.planError += ' (' + r.dropped.length + ' proposed step' + (r.dropped.length === 1 ? '' : 's') + ' discarded: ' + r.dropped.slice(0, 3).map(function (d) { return (d.id ? d.id + ': ' : '') + d.reason; }).join('; ') + ')';
      }
      paintPlan();
    }, function () { if (token !== proposePlan.n) return; st.planBusy = false; clearPlanTick(); st.planError = 'The planner is not available.'; paintPlan(); });
  }
  proposePlan.n = 0;
  // The only place a proposal can start work, and only from the click on "Run this plan". It re-validates, passes ONLY {id, name, agent, dependsOn}, and reports what the builder's checks say.
  function runPlan() {
    if (st.planRunning || st.planRun || !st.plan || !validator()) return;   // one run per proposal
    var v = validator().validate(st.plan.tasks);
    if (!v.tasks.length) { st.planError = 'There is nothing valid to run.'; st.plan = null; paintPlan(); return; }
    if (!(window.Engine && Engine.Orchestrator && Engine.Orchestrator.run)) { st.planRun = { error: 'The builder is not available on this page.' }; paintPlan(); return; }
    st.planRunning = true; st.planRun = null; paintPlan();
    var tasks = v.tasks.map(function (t) { return { id: t.id, name: t.name, agent: t.agent, dependsOn: t.dependsOn.slice() }; });
    st.mem = null; st.memResult = null;
    // the observer on Orchestrator.run (below) has already read the builder's records for this run by the time this runs
    var done = function (res) { st.planRunning = false; st.planRun = res; paintPlan(); };
    // The checks must measure the app that was ASKED for. Derive the Product Contract from the typed request first (the same deterministic step the normal Generate path starts with);
    // it is stored, so the builder's gates read it, and its scaffold spec is handed to the specialists. If the request cannot be turned into a buildable contract, nothing runs:
    // running anyway would build the builder's default app and report its checks as if they were about this request.
    var C = window.Engine && Engine.Contract, SC = window.Engine && Engine.Scaffold;
    if (!(C && C.deriveFromPrompt && SC && SC.specFromContract)) { done({ error: 'The builder cannot turn the request into a contract on this page, so nothing was run.' }); return; }
    var contract, spec;
    try {
      Promise.resolve(C.deriveFromPrompt(st.planRequest, { useLLM: false })).then(function (c) {
        var ents = (c && c.entities) || [];
        if (!c || c.verdict !== 'buildable' || (c.target || 'web') !== 'web' || !ents.length) throw new Error('The builder could not derive a buildable contract from this request' + (c && c.verdict ? ' (verdict: ' + c.verdict + ')' : '') + ', so nothing was run. Describe the app with its main things (for example notes, tags) and try again.');
        contract = c; spec = SC.specFromContract(c);
        return Engine.Orchestrator.run({ tasks: tasks, ctx: { objective: st.planRequest, spec: spec, contract: contract } });
      }).then(function (rec) {
        var out = { contract: { entities: ((contract && contract.entities) || []).map(function (e) { return String(e.name); }).slice(0, 8), requirements: ((contract && contract.requirements) || []).length }, tasks: ((rec && rec.tasks) || []).map(function (t) { return { name: String(t.name || t.id || ''), status: String(t.status || 'UNKNOWN') }; }) };
        try { var d = Engine.DoD && Engine.DoD.load(); if (d && d.criteria) { var ks = Object.keys(d.criteria); var c = counts(); out.dod = c.met + ' of ' + c.total + ' checks met'; } } catch (_) { /* no DoD yet */ }
        done(out);
      }).then(null, function (e) { done({ error: String(e && e.message || e).slice(0, 300) }); });
    } catch (e) { done({ error: String(e && e.message || e).slice(0, 200) }); }
  }

  /* ---------------- S4: SovereignClaw requests and reminders ---------------- */
  // A request is data (a project name and a time). It starts nothing: "Re-verify now" is the click that does, and only for the project that is open.
  function currentProject() { try { var p = Engine.Proj && Engine.Proj.current && Engine.Proj.current(); return p && p.name ? String(p.name) : ''; } catch (_) { return ''; } }
  function loadClaw() {
    var a = api(); if (!a || st.flags.clawEvents !== true || !a.requests) { st.req = []; st.reminders = []; return Promise.resolve(); }
    return Promise.all([a.requests().then(function (r) { st.req = r && r.ok && Array.isArray(r.requests) ? r.requests.slice(0, 20) : []; }, function () { st.req = []; }),
      a.reminders().then(function (r) { st.reminders = r && r.ok && Array.isArray(r.reminders) ? r.reminders.slice(0, 30) : []; }, function () { st.reminders = []; })]);
  }
  function reqListHtml() {
    if (st.flags.clawEvents !== true) return '';
    var cur = currentProject();
    var L = st.req.map(function (r) {
      return '<li>SovereignClaw asks to re-verify <b>' + esc(r.project) + '</b> (scheduled ' + esc(r.scheduledFor || 'recently') + (r.earlier ? '; ' + r.earlier + ' earlier reminder' + (r.earlier === 1 ? '' : 's') + ' folded in' : '') + '). ' +
        (cur === r.project ? '' : '<span class="bld-desc">Open that project first.</span> ') +
        '<button type="button" class="bld-btn" data-req="' + esc(r.id) + '" data-act="run"' + (st.reqBusy || st.planRunning ? ' disabled' : '') + lbl('Re-verify now', r.project) + '>Re-verify now</button> <button type="button" class="bld-btn" data-req="' + esc(r.id) + '" data-act="dismiss"' + (st.reqBusy ? ' disabled' : '') + lbl('Dismiss request', r.project) + '>Dismiss</button></li>';
    }).join('');
    return (L ? '<div class="bld-sec"><div class="bld-sec-h">Requests from SovereignClaw</div><div class="bld-desc">A reminder only asks. Nothing runs until you click Re-verify now. Re-verifying runs the project\'s checks and refreshes its evidence files, the generated README and the delivery folder; it does not change the source code.</div><ul>' + L + '</ul></div>' : '') +
      (st.reqBusy ? '<div class="bld-desc" role="status">Re-verifying&hellip;</div>' : '') + (st.reqMsg ? '<div class="bld-desc" role="status">' + esc(st.reqMsg) + '</div>' : '');
  }
  function clawSettingsHtml() {
    if (st.flags.clawEvents !== true) return '';
    var cur = currentProject();
    var rem = st.reminders.map(function (r) { return '<li>' + esc(r.project) + ': ' + esc(r.every) + (r.enabled ? '' : ' (finished)') + ' <button type="button" class="bld-btn" data-rem="' + esc(r.id) + '"' + lbl('Remove reminder', r.project) + '>Remove</button></li>'; }).join('');
    return '<div class="bld-sec"><div class="bld-sec-h">Re-verify reminders</div>' + (rem ? '<ul>' + rem + '</ul>' : '<div class="bld-desc">No reminders yet.</div>') +
      (cur ? '<div class="bld-actions"><button type="button" class="bld-btn" data-sched="daily">Remind me daily about ' + esc(cur) + '</button><button type="button" class="bld-btn" data-sched="weekly">Weekly</button></div>' : '<div class="bld-desc">Open a project to add a reminder for it.</div>') + '</div>';
  }
  function bindClaw(root) {
    if (!root || !root.querySelectorAll) return;
    Array.prototype.forEach.call(root.querySelectorAll('button[data-req]'), function (b) { b.onclick = function () { actRequest(b.getAttribute('data-req'), b.getAttribute('data-act')); }; });
    Array.prototype.forEach.call(root.querySelectorAll('button[data-rem]'), function (b) { b.onclick = function () { removeReminder(b.getAttribute('data-rem')); }; });
    Array.prototype.forEach.call(root.querySelectorAll('button[data-sched]'), function (b) { b.onclick = function () { addReminder(b.getAttribute('data-sched')); }; });
  }
  function repaintClaw() { paintSettings(); var n = $('bldReq'); if (n) { var h = reqBannerHtml(); if (h) n.outerHTML = h; else n.parentNode && n.parentNode.removeChild(n); } bindClaw(document); paintBadge(); }
  // Outside the Welcome page and Settings (for example the IDE view) a small badge says a request is waiting; it only opens Settings. It never runs anything.
  function badgeText() { var n = st.req.length; return n ? n + ' re-verify request' + (n === 1 ? '' : 's') + ' from SovereignClaw - open Settings to review' : ''; }
  function paintBadge() {
    try {
      var scr = window.S && S.screen, hide = !badgeText() || st.flags.clawEvents !== true || scr === 'settings' || scr === 'welcome' || !scr;
      var b = document.getElementById('bldBadge');
      if (hide) { if (b && b.parentNode) b.parentNode.removeChild(b); return; }
      if (!b) {
        if (!document.body || !document.body.appendChild || !document.createElement) return;
        b = document.createElement('button'); if (!b.setAttribute) return;
        b.id = 'bldBadge'; b.type = 'button'; b.className = 'bld-badge';
        b.onclick = function () { window.S.screen = 'settings'; if (window.renderAll) window.renderAll(); };
        document.body.appendChild(b);
      }
      b.textContent = badgeText(); if (b.setAttribute) b.setAttribute('aria-label', badgeText());
    } catch (_) { /* a badge is a convenience */ }
  }
  function reqBannerHtml() { return st.flags.clawEvents === true && (st.req.length || st.reqMsg || st.reqBusy) ? '<div id="bldReq" class="bld-panel" aria-live="polite">' + reqListHtml() + '</div>' : ''; }
  function addReminder(every) {
    var a = api(), p = currentProject(); if (!a || !a.schedule || !p) return;
    st.reqMsg = ''; a.schedule(p, every).then(function (r) { st.reqMsg = r && r.ok ? 'Reminder added.' : (r && r.cancelled ? 'No reminder added.' : ((r && r.error) || 'The reminder was not added.')); return loadClaw(); }, function () { st.reqMsg = 'The reminder was not added.'; }).then(repaintClaw);
  }
  function removeReminder(id) {
    var a = api(); if (!a || !a.unschedule) return;
    a.unschedule(id).then(function (r) { st.reqMsg = r && r.ok ? 'Reminder removed.' : ((r && r.error) || 'The reminder was not removed.'); return loadClaw(); }, function () { st.reqMsg = 'The reminder was not removed.'; }).then(repaintClaw);
  }
  function actRequest(id, act) {
    var a = api(); if (!a || !a.resolve || st.reqBusy || st.planRunning) return;
    var r = st.req.filter(function (x) { return x.id === id; })[0]; if (!r) return;
    if (act === 'run' && currentProject() !== r.project) { st.reqMsg = 'Open the project "' + r.project + '" first, then click again. Nothing was run.'; repaintClaw(); return; }
    st.reqBusy = act === 'run'; st.reqMsg = ''; repaintClaw();
    a.resolve(id, act === 'run' ? 'run' : 'dismiss').then(function (res) {
      if (!res || !res.ok) { st.reqBusy = false; st.reqMsg = (res && res.error) || 'The request was not changed.'; return loadClaw().then(repaintClaw); }
      if (act !== 'run') { st.reqMsg = 'Dismissed.'; return loadClaw().then(repaintClaw); }
      return reverify(r.project).then(function (text) { st.reqBusy = false; st.reqMsg = text; return loadClaw(); }).then(repaintClaw);
    }, function () { st.reqBusy = false; st.reqMsg = 'The request was not changed.'; repaintClaw(); });
  }
  // The checks are the builder's own: one "verify" step through the normal orchestrator, then its Definition-of-Done and certificate are read back. The page makes no verdict of its own.
  function reverify(project) {
    if (!(window.Engine && Engine.Orchestrator && Engine.Orchestrator.run)) return Promise.resolve('The builder is not available on this page.');
    var t0 = Date.now();
    return Promise.resolve(Engine.Orchestrator.run({ tasks: [{ id: 'reverify', name: 'Re-verify ' + project, agent: 'verify', dependsOn: [] }], ctx: { objective: 'Re-verify ' + project } })).then(function () {
      var c = counts(), v = certVerified(t0);
      var said = v ? 'SOVEREIGN VERIFIED' : (unprovenSince(t0) ? 'CHECKS PASSED — NOT FULLY PROVEN' : 'not verified');
      var text = 'Re-verify finished for ' + project + (c ? ': ' + c.met + ' of ' + c.total + ' checks met' : '') + '. Certificate: ' + said + ' (as reported by the builder\'s own records).';
      return text;
    }, function (e) { return 'The re-verify stopped: ' + String(e && e.message || e).slice(0, 200); });
  }
  function counts() { try { var d = Engine.DoD && Engine.DoD.load(); if (!d || !d.criteria) return null; var ks = Object.keys(d.criteria); var open = d.notChecked || []; return ks.length ? { met: ks.filter(function (k) { return d.criteria[k] === true && open.indexOf(k) < 0; }).length, total: ks.length } : null; } catch (_) { return null; } }
  // only the record's level can make a run count as verified; a page without the gate's helper never says so
  function levelOf(d) { var f = Engine.DoD && Engine.DoD.levelOf; return f ? f(d) : (d && d.PASS === true ? 'unproven' : 'failed'); }
  function unprovenSince(t0) { try { var d = Engine.DoD && Engine.DoD.load(); return !!d && d.generatedAt >= t0 && levelOf(d) === 'unproven'; } catch (_) { return false; } }
  function certVerified(t0) {
    try {
      var d = Engine.DoD && Engine.DoD.load();
      if (!d || levelOf(d) !== 'verified' || d.partial === true || !(d.generatedAt >= t0)) return false;
      var cert = (Engine.Sovereign && Engine.Sovereign.read('release-certificate.md')) || '';
      var gen = /_Generated ([^_]+)_/.exec(cert);
      return /\*\*SOVEREIGN VERIFIED\*\*/.test(cert) && !!gen && Date.parse(gen[1]) >= t0 - 1000;
    } catch (_) { return false; }
  }
  // Every orchestrator run, whoever started it (Run this plan, Re-verify now, or the normal Generate path), is OBSERVED when it ends: the builder's own records are read, and
  // (S3) a verified run can offer notes, (S4) the result is reported. The wrapper starts nothing, changes no argument and returns the original promise untouched.
  // What the run was ASKED to build, read BEFORE it starts: the specialists may rewrite the shared context while they work (a real run showed the entity list change underneath), so the
  // names and the stack in a note are the ones the build was started with, which is also what the generated project's own files show.
  function snapshotRun(opts) {
    try {
      var ctx = (opts && opts.ctx) || {}, contract = ctx.contract || (Engine.Contract && Engine.Contract.load && Engine.Contract.load()) || null;
      var spec = ctx.spec || (contract && Engine.Scaffold && Engine.Scaffold.specFromContract ? Engine.Scaffold.specFromContract(contract) : null);
      if (!spec || !Array.isArray(spec.entities)) return null;
      var stk = (contract && contract.supportedStack) || {};
      return { entities: spec.entities.map(function (e) { return String(e && e.name); }).slice(0, 8),
        stack: { frontend: spec.frontend || stk.frontend || 'vanilla', backend: (spec.backend || stk.backend) === 'python' ? 'python' : 'node',
          storage: spec.stack ? (spec.stack === 'node-pg' ? 'postgres' : 'json') : ((contract && contract.storage && contract.storage.choice) || 'json'),
          auth: typeof spec.auth === 'boolean' ? spec.auth : stk.auth !== false } };
    } catch (_) { return null; }
  }
  function afterRun(t0, opts, snap) {
    try {
      var c = counts(), v = certVerified(t0), tk = (opts && opts.tasks) || [];
      var kind = tk.length === 1 && tk[0] && tk[0].id === 'reverify' ? 'reverify' : (st.planRunning ? 'plan' : 'generate');
      st.memResult = null;
      st.mem = st.flags.mindMemory === true && v ? memEvidence(t0, snap) : null;
      if (c) reportRun(summary().project, kind, v, c);
      if (kind === 'generate') { paintSettings(); }
    } catch (_) { /* observing never breaks a build */ }
  }
  function observeRuns() {
    try {
      var O = window.Engine && Engine.Orchestrator; if (!O || typeof O.run !== 'function' || O.run.__bld) return;
      var orig = O.run;
      O.run = function (opts) {
        var t0 = Date.now(), snap = snapshotRun(opts), p = orig.apply(this, arguments);
        try { Promise.resolve(p).then(function () { afterRun(t0, opts, snap); }, function () { /* the caller handles the failure */ }); } catch (_) { /* observing only */ }
        return p;
      };
      O.run.__bld = true;
    } catch (_) { /* no orchestrator on this page */ }
  }
  // fire and forget: a failed report never changes the result the person sees
  function reportRun(project, kind, verified, c) {
    var a = api(); if (!a || !a.report || st.flags.clawEvents !== true || !c) return;
    try { a.report({ project: project, kind: kind, outcome: verified ? 'verified' : 'not_verified', checksMet: c.met, checksTotal: c.total }).then(null, function () {}); } catch (_) { /* never blocks */ }
  }

  /* ---------------- styles ---------------- */
  function css() {
    if ($('bldStyle')) return;
    var s = document.createElement('style'); s.id = 'bldStyle';
    s.textContent = '.bld-card{padding:20px;margin-bottom:18px}.bld-desc{font-size:12.5px;color:var(--muted,#8b93a7);line-height:1.5;margin:6px 0}.bld-toggle{display:flex;align-items:flex-start;gap:10px;font-size:13px;margin:12px 0;cursor:pointer}.bld-err{font-size:12.5px;color:#fbbf24;margin:8px 0}' +
      '.bld-badge{position:fixed;right:16px;bottom:16px;z-index:9999;max-width:min(92vw,420px);font:600 12.5px Inter,sans-serif;color:#e9e5ff;background:#4c3a8f;border:1px solid #a78bfa;border-radius:10px;padding:9px 13px;cursor:pointer;text-align:left}.bld-badge:focus-visible{outline:2px solid #fff;outline-offset:2px}.bld-btn{font:600 12.5px Inter,sans-serif;color:#c7cddb;border:1px solid rgba(255,255,255,.14);background:transparent;border-radius:8px;padding:7px 12px;cursor:pointer}.bld-btn:focus-visible{outline:2px solid #a78bfa;outline-offset:2px}.bld-btn[disabled]{opacity:.55;cursor:default}' +
      '.bld-panel{border:1px dashed rgba(167,139,250,.45);border-radius:12px;padding:14px 16px;margin:0 0 14px;background:rgba(124,91,214,.05)}.bld-head{font:700 13px Inter,sans-serif;color:#c4b5fd;margin-bottom:4px}.bld-sec-h{font:600 12.5px Inter,sans-serif;color:#c7cddb;margin:10px 0 4px}.bld-panel ul{margin:0;padding-left:18px;font-size:13px;line-height:1.55;color:#c7cddb}.bld-text{font-size:13px;line-height:1.55;color:#c7cddb;white-space:pre-wrap}.bld-actions{display:flex;gap:10px;align-items:center;margin-top:12px}.bld-steps{margin:8px 0;padding-left:20px;font-size:13px;line-height:1.6;color:#c7cddb}';
    document.head.appendChild(s);
  }

  /* ---------------- install ---------------- */
  function install() {
    if (!window.renderSettings || !window.renderAll || typeof window.renderWelcome !== 'function') { setTimeout(install, 50); return; }
    css(); observeRuns();
    if (!window.renderSettings.__bld) {
      var rs = window.renderSettings;
      window.renderSettings = function () {
        var out = rs.apply(this, arguments);
        if (!api()) return out;
        var first = /[\s>]Agents<\/h3>/.exec(out);
        var at = first ? first.index : out.indexOf('Integrations</h3>');
        var cardStart = at >= 0 ? out.lastIndexOf('<div class="card"', at) : -1;
        return cardStart >= 0 ? out.slice(0, cardStart) + settingsHtml() + '\n' + out.slice(cardStart) : out;
      };
      window.renderSettings.__bld = true;
    }
    if (!window.renderWelcome.__bld) {
      var rw = window.renderWelcome;
      window.renderWelcome = function () {
        var out = rw.apply(this, arguments);
        if (!api() || (st.flags.mindBrief !== true && st.flags.mindPlan !== true && !reqBannerHtml())) return out;
        var g = out.indexOf('<div style="flex:1"></div>\n          <button id="genAppBtn"');
        if (g < 0) g = out.indexOf('<button id="genAppBtn"');
        if (g >= 0 && (st.flags.mindBrief === true || st.flags.mindPlan === true)) out = out.slice(0, g) + buttonHtml() + out.slice(g);
        var t = out.indexOf('<div style="display:flex;gap:8px;margin-bottom:24px;flex-wrap:wrap;align-items:center">');
        if (t >= 0) out = out.slice(0, t) + notesHtml() + planHtml() + reqBannerHtml() + out.slice(t);
        return out;
      };
      window.renderWelcome.__bld = true;
    }
    if (!window.renderAll.__bld) {
      var ra = window.renderAll;
      window.renderAll = function () {
        var r = ra.apply(this, arguments);
        paintBadge();
        try {
          if (window.S && S.screen === 'settings') { var h = $('bldHost'); if (h && !h.__b) { h.__b = true; bindSettings(); if (!st.loaded) refresh().then(paintSettings); } }
          if (window.S && (S.screen === 'welcome' || !S.screen)) { if (!st.loaded) refresh().then(function () { if ((st.flags.mindBrief || st.flags.mindPlan) && window.renderAll) window.renderAll(); }); bindWelcome(); }
        } catch (_) { /* best effort */ }
        return r;
      };
      window.renderAll.__bld = true;
    }
    if (api()) refresh();
    // pick up reminders that came due while the app was open
    try { setInterval(function () { if (api() && st.flags.clawEvents === true && !st.reqBusy) loadClaw().then(repaintClaw); }, 60000); } catch (_) { /* no timer in this environment */ }
  }
  install();

  if (window.__SOV_TEST) window.__bldTest = { st: st, summary: summary, notesHtml: notesHtml, planHtml: planHtml, proposePlan: proposePlan, runPlan: runPlan, settingsHtml: settingsHtml, run: run, keep: keep, refresh: refresh, sendMem: sendMem, memHtml: memHtml, decideNote: decideNote, notesListHtml: notesListHtml, loadNotes: loadNotes, loadClaw: loadClaw, reqListHtml: reqListHtml, clawSettingsHtml: clawSettingsHtml, reqBannerHtml: reqBannerHtml, actRequest: actRequest, addReminder: addReminder, removeReminder: removeReminder };
})();

/* Builder integration (experimental, off by default): slice S1, the planner brief.
   Settings: a card with one switch ("Planner brief"). The flag is held by the main process; turning it on shows a native confirmation there, so this page cannot flip it alone.
   Welcome: when the flag is on, a "Planner brief" button asks SovereignMind (through the main process, with a read-only scoped channel) for questions, risks and an outline.
   The reply is shown as "Planner notes (model-generated)". It is advice only: it changes nothing unless the person clicks "Keep notes", which saves them as a plain file
   (.sovereign/planner-notes.md) in the project. The contract and the checks that decide "verified" are not touched. */
(function () {
  'use strict';
  var st = { loaded: false, flags: { mindBrief: false }, agentsEnabled: false, busy: '', brief: null, error: '', kept: false, t0: 0, tick: null, audit: null };

  function api() { return window.desktop && window.desktop.builder ? window.desktop.builder : null; }
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }

  function refresh() {
    var a = api(); if (!a) return Promise.resolve();
    return a.flags().then(function (r) { if (r && r.ok) { st.flags = r.flags || st.flags; st.agentsEnabled = r.agentsEnabled === true; } st.loaded = true; }, function () { st.loaded = true; });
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
    var on = st.flags.mindBrief === true;
    var why = !st.agentsEnabled ? '<div class="bld-desc">Turn on the Sovereign agents above first.</div>' : '';
    return '<div id="bldHost"><div class="card bld-card"><h3 class="cs-h3">Builder integration (experimental)</h3>' +
      '<div class="bld-desc">Optional helpers that let SovereignMind advise the app builder. Everything here is off by default. The helpers give advice only: whether a build is verified is still decided by the checks, never by what an agent says.</div>' +
      '<label class="bld-toggle"><input type="checkbox" id="bldBrief"' + (on ? ' checked' : '') + (st.busy === 'flag' || (!st.agentsEnabled && !on) ? ' disabled' : '') + '> <span><b>Planner brief</b> &mdash; before you generate an app, SovereignMind suggests questions, risks and an outline.</span></label>' + why +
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
  function bindSettings() {
    var cb = $('bldBrief'); if (!cb) return;
    cb.onchange = function () {
      var want = cb.checked; st.busy = 'flag'; st.error = ''; paintSettings();
      api().setFlag('mindBrief', want).then(function (r) {
        st.busy = '';
        if (r && r.ok) { st.flags = r.flags || st.flags; if (r.cancelled) st.error = ''; } else st.error = (r && r.error) || 'The setting was not changed.';
        paintSettings();
      }, function () { st.busy = ''; st.error = 'The setting was not changed.'; paintSettings(); });
    };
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
    if (!api() || st.flags.mindBrief !== true) return '';
    return '<button type="button" id="bldBriefBtn" class="bld-btn"' + (st.busy === 'brief' ? ' disabled' : '') + ' title="Ask SovereignMind for questions, risks and an outline before you generate">Planner brief</button>';
  }
  function paintNotes() {
    var n = $('bldNotes'), html = notesHtml();
    if (n) { if (html) n.outerHTML = html; else n.parentNode && n.parentNode.removeChild(n); }
    bindWelcome();
  }
  function bindWelcome() {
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

  /* ---------------- styles ---------------- */
  function css() {
    if ($('bldStyle')) return;
    var s = document.createElement('style'); s.id = 'bldStyle';
    s.textContent = '.bld-card{padding:20px;margin-bottom:18px}.bld-desc{font-size:12.5px;color:var(--muted,#8b93a7);line-height:1.5;margin:6px 0}.bld-toggle{display:flex;align-items:flex-start;gap:10px;font-size:13px;margin:12px 0;cursor:pointer}.bld-err{font-size:12.5px;color:#fbbf24;margin:8px 0}' +
      '.bld-btn{font:600 12.5px Inter,sans-serif;color:#c7cddb;border:1px solid rgba(255,255,255,.14);background:transparent;border-radius:8px;padding:7px 12px;cursor:pointer}.bld-btn:focus-visible{outline:2px solid #a78bfa;outline-offset:2px}.bld-btn[disabled]{opacity:.55;cursor:default}' +
      '.bld-panel{border:1px dashed rgba(167,139,250,.45);border-radius:12px;padding:14px 16px;margin:0 0 14px;background:rgba(124,91,214,.05)}.bld-head{font:700 13px Inter,sans-serif;color:#c4b5fd;margin-bottom:4px}.bld-sec-h{font:600 12.5px Inter,sans-serif;color:#c7cddb;margin:10px 0 4px}.bld-panel ul{margin:0;padding-left:18px;font-size:13px;line-height:1.55;color:#c7cddb}.bld-text{font-size:13px;line-height:1.55;color:#c7cddb;white-space:pre-wrap}.bld-actions{display:flex;gap:10px;align-items:center;margin-top:12px}';
    document.head.appendChild(s);
  }

  /* ---------------- install ---------------- */
  function install() {
    if (!window.renderSettings || !window.renderAll || typeof window.renderWelcome !== 'function') { setTimeout(install, 50); return; }
    css();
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
        if (!api() || st.flags.mindBrief !== true) return out;
        var g = out.indexOf('<div style="flex:1"></div>\n          <button id="genAppBtn"');
        if (g < 0) g = out.indexOf('<button id="genAppBtn"');
        if (g >= 0) out = out.slice(0, g) + buttonHtml() + out.slice(g);
        var t = out.indexOf('<div style="display:flex;gap:8px;margin-bottom:24px;flex-wrap:wrap;align-items:center">');
        if (t >= 0) out = out.slice(0, t) + notesHtml() + out.slice(t);
        return out;
      };
      window.renderWelcome.__bld = true;
    }
    if (!window.renderAll.__bld) {
      var ra = window.renderAll;
      window.renderAll = function () {
        var r = ra.apply(this, arguments);
        try {
          if (window.S && S.screen === 'settings') { var h = $('bldHost'); if (h && !h.__b) { h.__b = true; bindSettings(); if (!st.loaded) refresh().then(paintSettings); } }
          if (window.S && (S.screen === 'welcome' || !S.screen)) { if (!st.loaded) refresh().then(function () { if (st.flags.mindBrief && window.renderAll) window.renderAll(); }); bindWelcome(); }
        } catch (_) { /* best effort */ }
        return r;
      };
      window.renderAll.__bld = true;
    }
    if (api()) refresh();
  }
  install();

  if (window.__SOV_TEST) window.__bldTest = { st: st, summary: summary, notesHtml: notesHtml, settingsHtml: settingsHtml, run: run, keep: keep, refresh: refresh };
})();

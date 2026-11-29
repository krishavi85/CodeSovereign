/* =====================================================================
   engine.androidspec.review.js  —  A16 milestone 3: the plain-language REVIEW of a spec  (extends Engine.AndroidSpec)

   reviewSpec(spec)      -> { title, message, detail, counts, sections:[{heading, lines[]}] }
   canonicalJson(value)  -> a deterministic JSON string (sorted keys) used to bind an approval to the exact spec

   The review answers one question first: WHAT WILL NOT BE BUILT. Order: not built, partly built, open questions, what would be built, the planned design (screens, data, rules,
   storage, dependencies, assumptions), and a footer saying that approving accepts the PLAN only. Every line is cut from fixed templates plus the (validated) spec fields; every spec
   string is passed through safe() (control characters removed, length capped) so even an unvalidated spec cannot smuggle layout tricks into a dialog. The host builds the real approval
   dialog from a spec it validated itself; text written by the page is never shown.
   Pure functions: no model, no network, no file access.
   ===================================================================== */
(function () {
  'use strict';
  var root = (typeof window !== 'undefined') ? window : globalThis;
  var Engine = root.Engine || (root.Engine = {});
  var A = Engine.AndroidSpec;
  if (!A) { if (typeof console !== 'undefined') console.error('[AndroidSpec.review] engine.androidspec.js must load first'); return; }

  var MAX_LINES = 12; var MAX_DETAIL = 3800;
  function safe(v, max) { var s = String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim(); max = max || 120; return s.length > max ? s.slice(0, max - 1) + '…' : s; }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function obj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  function capped(lines, more) { return lines.length > MAX_LINES ? lines.slice(0, MAX_LINES).concat(['... and ' + (lines.length - MAX_LINES) + ' more']) : lines; }

  function canonicalJson(value) {
    return JSON.stringify(value, function (k, v) { if (v !== null && typeof v === 'object' && !Array.isArray(v)) { var o = {}; Object.keys(v).sort().forEach(function (key) { o[key] = v[key]; }); return o; } return v; });
  }

  function reviewSpec(spec) {
    var s = obj(spec); var app = obj(s.app); var name = safe(app.name || 'App', 40);
    var caps = arr(s.capabilities); var reqs = arr(s.requirements); var uns = arr(s.unsupported);
    var label = function (id) { var c = A.byId && A.byId[id]; return c ? c.label : safe(id, 40); };
    var notBuilt = caps.filter(function (c) { return obj(c).status === 'unsupported'; }); var partial = caps.filter(function (c) { return obj(c).status === 'partial'; });
    var built = reqs.filter(function (r) { return obj(r).status === 'implemented'; });
    var questions = arr(s.blockingQuestions);
    var counts = { requested: caps.length, notBuilt: notBuilt.length, partial: partial.length, implemented: built.length, screens: arr(s.screens).length, entities: arr(s.entities).length, rules: arr(s.rules).length, questions: questions.length, dependencies: arr(s.dependencies).length };
    var sections = [];

    var l1 = notBuilt.map(function (c) { var u = uns.filter(function (x) { return obj(x).capability === obj(c).id; })[0]; return '- ' + label(obj(c).id) + ': ' + safe(obj(c).reason || obj(u).reason || 'not built yet', 200) + (A.byId && A.byId[obj(c).id] && A.byId[obj(c).id].phase ? ' (planned: ' + A.byId[obj(c).id].phase + ')' : ''); });
    sections.push({ heading: 'NOT BUILT (' + notBuilt.length + ')', lines: l1.length ? capped(l1) : ['Nothing that was requested is left out.'] });
    if (partial.length) sections.push({ heading: 'ONLY PARTLY BUILT (' + partial.length + ')', lines: capped(partial.map(function (c) { return '- ' + label(obj(c).id) + ': ' + safe(obj(c).reason || 'only part of it', 200); })) });
    if (questions.length) sections.push({ heading: 'OPEN QUESTIONS (' + questions.length + ') - must be answered before anything is built', lines: capped(questions.map(function (q) { return '- ' + safe(obj(q).question, 240); })) });

    var l4 = built.map(function (r) { var f = arr(obj(r).implementationFiles).length; return '- ' + safe(obj(r).statement, 160) + ' (' + f + ' source file' + (f === 1 ? '' : 's') + ', ' + arr(obj(r).acceptance).length + ' check' + (arr(obj(r).acceptance).length === 1 ? '' : 's') + ')'; });
    if (!l4.length) { l4.push('None of the requested capabilities would be built today.'); if (A.byId && A.byId['item-list'] && A.byId['item-list'].generatorSupport === 'supported') l4.push('The generator can still produce its basic skeleton: ' + A.byId['item-list'].label + ' (items are kept in memory only).'); }
    sections.push({ heading: 'WHAT WOULD BE BUILT', lines: capped(l4) });

    var design = [];
    var screens = arr(s.screens); if (screens.length) design.push('Screens (' + screens.length + '): ' + screens.slice(0, 8).map(function (x) { return safe(obj(x).name, 30); }).join(', ') + (screens.length > 8 ? ', ...' : '') + '. Start: ' + safe(obj(s.navigation).start || 'none', 30) + '.');
    arr(s.entities).slice(0, 6).forEach(function (e) { var fs = arr(obj(e).fields); design.push('Data "' + safe(obj(e).name, 40) + '": ' + fs.slice(0, 10).map(function (f) { return safe(obj(f).name, 30) + ' (' + safe(obj(f).type, 12) + ')'; }).join(', ') + (fs.length > 10 ? ', ...' : '')); });
    if (arr(s.rules).length) design.push('Rules: ' + arr(s.rules).length + ' business rules are planned.');
    design.push('Storage: ' + safe(obj(s.storage).kind || 'none', 24) + (obj(s.storage).kind === 'framework-sqlite' ? ' (schema version ' + safe(obj(s.storage).schemaVersion, 6) + ')' : '') + '. Theme: ' + arr(obj(s.theme).modes).map(function (m) { return safe(m, 10); }).join(' / ') + '.');
    design.push('Libraries: ' + arr(s.dependencies).length + ', all from the offline allow-list.');
    arr(s.assumptions).slice(0, 6).forEach(function (a) { design.push('Assumption (' + safe(obj(a).about, 30) + '): ' + safe(obj(a).decision, 200)); });
    sections.push({ heading: 'PLANNED DESIGN (for your review; this is what was asked for, not what is built)', lines: capped(design) });
    sections.push({ heading: 'WHAT YOUR APPROVAL MEANS', lines: ['It accepts this plan and the list above only. Nothing is generated, built, installed or run by it.', 'Building and the emulator each ask for their own approval, and the plan above can only change by asking again.'] });

    var title = 'Review the plan for ' + name + ' (native Android)';
    var message = counts.notBuilt + ' of ' + counts.requested + ' requested capabilities would NOT be built' + (counts.questions ? '; ' + counts.questions + ' open question' + (counts.questions === 1 ? '' : 's') : '') + '.';
    var detail = sections.map(function (sec) { return sec.heading + '\n' + sec.lines.join('\n'); }).join('\n\n');
    if (detail.length > MAX_DETAIL) detail = detail.slice(0, MAX_DETAIL - 60) + '\n... (shortened to fit this window)';
    return { title: title, message: message, detail: detail, counts: counts, sections: sections };
  }

  A.reviewSpec = reviewSpec; A.canonicalJson = canonicalJson;
  if (typeof console !== 'undefined' && console.info) console.info('[AndroidSpec] spec review ready');
})();

/* =====================================================================
   engine.androidspec.build.js  —  A16 milestone 2: the RULE-BASED platform classifier and spec builder  (extends Engine.AndroidSpec)

   classifyPlatform(prompt)  -> { platform, confidence, evidence[], negated[], questions[], supported }
        platform: 'android' | 'ios' | 'web' | 'desktop' | 'cross-platform' | 'ambiguous' | 'ambiguous-mobile' | 'unknown'
        Explicit evidence only; negations ("not a web app", "not for iOS") are honoured; conflicting evidence and no evidence become BLOCKING QUESTIONS, never a silent default.
   buildSpec(prompt, opts)   -> { ok, platform, spec, validation, report }
        Turns a request into a typed spec (Engine.AndroidSpec.validateSpec is the judge). The spec describes the app that was ASKED for; every capability carries the honest status the
        catalogue gives it TODAY (unsupported capabilities are listed with a reason and are never replaced by a generic screen). Nothing in the spec is copied from the prompt except a
        sanitised app name: statements, labels, reasons and rules come from the catalogue, so text in a request cannot inject content into a spec.
        opts.generatedFiles: the file paths the generator really emitted; only then is the baseline "list screen" capability listed as implemented, with those files as evidence.

   No model, no network, no file writes, no build. Deterministic.
   ===================================================================== */
(function () {
  'use strict';
  var root = (typeof window !== 'undefined') ? window : globalThis;
  var Engine = root.Engine || (root.Engine = {});
  var A = Engine.AndroidSpec;
  if (!A) { if (typeof console !== 'undefined') console.error('[AndroidSpec.build] engine.androidspec.js must load first'); return; }

  /* ---------------------------------- platform classifier ---------------------------------- */
  // [platform, pattern, weight]. Weight 3 = explicit, 1 = a bare mention.
  var PLATFORM_RULES = [
    ['android', /\b(native android|android (app|application|phone|tablet|device)s?|for android|\bapk\b|kotlin android|android kotlin|jetpack compose|android studio|google play|play ?store)\b/gi, 3],
    ['android', /\bandroid\b/gi, 1],
    ['ios', /\b(ios app|iphone|ipad|swift ?ui|swiftui|xcode|app ?store|for ios)\b/gi, 3],
    ['ios', /(?:^|\s)\.ipa\b/gi, 3],
    ['ios', /\bios\b/gi, 1],
    ['web', /\b(web ?(app|application|site|page|portal|dashboard|interface|frontend|front-end|ui)s?|website|in the browser|html|css|react|vue|angular|next\.?js|svelte|saas)\b/gi, 3],
    ['desktop', /\b(desktop (app|application)s?|electron|tauri|windows (app|application)s?|macos app|menu ?bar app)\b/gi, 3],
    ['cross-platform', /\b(flutter|react native|expo|xamarin|maui|kotlin multiplatform|cross-?platform)\b/gi, 3],
    ['mobile', /\b(mobile app(lication)?s?|smartphone app|phone app|mobile-first)\b/gi, 1]
  ];
  var NEGATION = /\b(not|no|never|without|instead of|rather than|don'?t|do not|isn'?t|aren'?t|excluding|except|skip)\b[^.;\n]{0,25}$/i;
  function classifyPlatform(prompt) {
    var p = String(prompt || '').slice(0, 5000); var found = {}; var negated = []; var evidence = [];
    PLATFORM_RULES.forEach(function (r) {
      var re = new RegExp(r[1].source, 'gi'); var m;
      while ((m = re.exec(p)) !== null) {
        if (m[0].length === 0) { re.lastIndex++; continue; }
        var before = p.slice(Math.max(0, m.index - 40), m.index);
        if (NEGATION.test(before)) { negated.push(r[0]); continue; }
        found[r[0]] = Math.max(found[r[0]] || 0, r[2]); evidence.push(r[0] + ':' + String(m[0]).toLowerCase().slice(0, 30));
      }
    });
    var present = Object.keys(found); var questions = [];
    var res = function (platform, confidence, extra) { return Object.assign({ platform: platform, confidence: confidence, evidence: evidence.slice(0, 10), negated: negated.filter(function (x, i, a) { return a.indexOf(x) === i; }), questions: questions, supported: platform === 'android' }, extra || {}); };
    if (found['cross-platform']) return res('cross-platform', 'high', { reason: 'a cross-platform framework is named; the Android generator builds native Android only' });
    var oses = present.filter(function (x) { return ['android', 'ios', 'web', 'desktop'].indexOf(x) >= 0; });
    if (oses.length > 1) { questions.push({ id: 'Q-PLATFORM', question: 'The request mentions more than one platform (' + oses.join(', ') + '). Which one should be built first? CodeSovereign builds native Android here.' }); return res('ambiguous', 'low', { reason: 'conflicting platforms' }); }
    if (oses.length === 1) { var pf = oses[0]; return res(pf, found[pf] >= 3 ? 'high' : 'medium'); }
    if (found['mobile']) { questions.push({ id: 'Q-PLATFORM', question: 'A mobile app was requested without naming a platform. Android or iOS? CodeSovereign builds native Android here.' }); return res('ambiguous-mobile', 'low', { reason: 'mobile without a platform' }); }
    questions.push({ id: 'Q-PLATFORM', question: 'No platform is named. Should this be a native Android app?' });
    return res('unknown', 'none', { reason: 'no platform evidence' });
  }

  /* ---------------------------------- the app name ---------------------------------- */
  var NAME_STOP = ['personal', 'native', 'android', 'simple', 'modern', 'new', 'small', 'basic', 'mobile', 'an', 'a', 'the', 'my', 'our', 'create', 'build', 'make', 'app', 'application', 'with', 'and'];
  function titleCase(w) { return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(); }
  function appNameFrom(prompt) {
    var p = String(prompt || '').slice(0, 3000); var m = /\b(?:called|named|titled)\s+["'“]?([A-Z][A-Za-z0-9]*(?: [A-Z][A-Za-z0-9]*){0,3})["'”]?/.exec(p);
    var name = m ? m[1] : null;
    if (!name) { var n = /\b([a-z]+(?: [a-z]+)?) (tracker|manager|planner|calculator|organi[sz]er|log|journal|diary|notebook|reader|player|scanner|timer|counter|converter|notes)\b/i.exec(p);
      if (n) { var words = (n[1] + ' ' + n[2]).toLowerCase().split(' ').filter(function (w) { return NAME_STOP.indexOf(w) < 0; }); name = words.map(titleCase).join(' '); } }
    name = String(name || 'App').replace(/[^A-Za-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim(); if (!/^[A-Za-z]/.test(name)) name = 'App ' + name;
    return name.slice(0, 40).trim() || 'App';
  }

  /* ---------------------------------- spec pieces, all from fixed templates ---------------------------------- */
  var ENTITY_TEMPLATES = {
    'amounts-and-dates': { name: 'Transaction', fields: [{ name: 'title', type: 'string', required: true }, { name: 'amount', type: 'decimal', required: true, min: 0.01, max: 1000000000 }, { name: 'kind', type: 'enum', required: true, values: ['INCOME', 'EXPENSE'] }, { name: 'date', type: 'date', required: true }] },
    'categories': { name: 'Category', fields: [{ name: 'name', type: 'string', required: true }] },
    'authentication': { name: 'User', fields: [{ name: 'username', type: 'string', required: true }] }
  };
  var SCREEN_TEMPLATES = {
    main: { name: 'List', purpose: 'list the records the app manages' },
    dashboard: { name: 'Dashboard', purpose: 'an overview of the most important numbers' },
    edit_record: { name: 'Edit record', purpose: 'add a new record or change an existing one' },
    categories: { name: 'Categories', purpose: 'see and manage the categories' },
    summary: { name: 'Summary', purpose: 'summaries and charts built from the records' },
    sign_in: { name: 'Sign in', purpose: 'identify the user before the app opens' }
  };
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  var BASELINE = ['androidx.core:core-ktx', 'androidx.appcompat:appcompat', 'com.google.android.material:material', 'androidx.constraintlayout:constraintlayout', 'junit:junit'];

  function buildSpec(prompt, opts) {
    opts = opts || {}; var text = String(prompt || '').slice(0, 5000);
    var cls = classifyPlatform(text); var report = { platform: cls.platform, confidence: cls.confidence, platformEvidence: cls.evidence, negated: cls.negated, questions: cls.questions.slice(), buckets: null, completeness: null, totals: null };
    if (cls.platform !== 'android') { report.completeness = 'not-android'; report.reason = cls.reason || 'not an Android request'; return { ok: false, platform: cls.platform, spec: null, validation: null, report: report }; }

    var spec = A.emptySpec(appNameFrom(text)); spec.platform = 'android';
    var ids = A.detect(text); var byId = A.byId; var has = function (id) { return ids.indexOf(id) >= 0; };
    var buckets = A.bucketsFor(ids);

    // entities (only what a detected capability needs)
    var entities = [];
    ids.forEach(function (id) { if (ENTITY_TEMPLATES[id] && !entities.some(function (e) { return e.name === ENTITY_TEMPLATES[id].name; })) entities.push(clone(ENTITY_TEMPLATES[id])); });
    var tx = entities.filter(function (e) { return e.name === 'Transaction'; })[0];
    if (tx && has('categories')) tx.fields.push({ name: 'category', type: 'string', required: true });
    spec.entities = entities;
    var hasField = function (en, fn) { return entities.some(function (e) { return e.name === en && e.fields.some(function (f) { return f.name === fn; }); }); };

    // screens and navigation (hub and spoke around the home screen, so every screen is reachable)
    var screenIds = ['main'];
    if (has('dashboard')) screenIds.push('dashboard'); if (has('amounts-and-dates') || has('edit-delete')) screenIds.push('edit_record');
    if (has('categories')) screenIds.push('categories'); if (has('summaries') || has('charts')) screenIds.push('summary'); if (has('authentication')) screenIds.push('sign_in');
    var home = has('dashboard') ? 'dashboard' : 'main';
    var shows = function (sid) { var s = []; if (tx && (sid === 'main' || sid === 'edit_record' || sid === 'dashboard' || sid === 'summary')) s.push('Transaction'); if (sid === 'categories' && entities.some(function (e) { return e.name === 'Category'; })) s.push('Category'); return s; };
    spec.screens = screenIds.map(function (sid) {
      var t = SCREEN_TEMPLATES[sid]; var name = (sid === 'main' && tx) ? 'Transactions' : t.name; var s = { id: sid, name: name, purpose: t.purpose, shows: shows(sid), actions: [] };
      if (sid === 'main') {
        s.actions.push(screenIds.indexOf('edit_record') >= 0 ? { id: 'add', label: 'Add', kind: 'navigate', target: 'edit_record' } : { id: 'add', label: 'Add', kind: 'create' });
        if (has('edit-delete')) { s.actions.push({ id: 'edit', label: 'Edit', kind: 'edit' }); s.actions.push({ id: 'delete', label: 'Delete', kind: 'delete' }); }
        if (has('search')) s.actions.push({ id: 'search', label: 'Search', kind: 'search' }); if (has('filtering')) s.actions.push({ id: 'filter', label: 'Filter', kind: 'filter' });
        if (has('theme-dark-light')) s.actions.push({ id: 'theme', label: 'Switch theme', kind: 'toggle' });
      }
      if (sid === 'dashboard') { s.actions.push({ id: 'open_list', label: 'Open the list', kind: 'navigate', target: 'main' }); if (screenIds.indexOf('summary') >= 0) s.actions.push({ id: 'open_summary', label: 'Open the summary', kind: 'navigate', target: 'summary' }); }
      if (sid === 'edit_record') s.actions.push({ id: 'save', label: 'Save', kind: 'create' });
      if (sid === 'sign_in') s.actions.push({ id: 'sign_in', label: 'Sign in', kind: 'navigate', target: home });
      return s; });
    var start = has('authentication') ? 'sign_in' : home; var edges = [];
    if (start === 'sign_in') edges.push({ from: 'sign_in', to: home });
    screenIds.forEach(function (sid) { if (sid !== home && sid !== 'sign_in') { edges.push({ from: home, to: sid }); edges.push({ from: sid, to: home }); } });
    spec.navigation = { start: start, edges: edges };

    // rules (text from the catalogue; inputs only where the field exists)
    var inputsFor = function (rule) { var r = []; if (/amount/i.test(rule) && hasField('Transaction', 'amount')) r.push('Transaction.amount'); if (/\bdate\b/i.test(rule) && hasField('Transaction', 'date')) r.push('Transaction.date'); if (/income or expense|income minus expense/i.test(rule) && hasField('Transaction', 'kind')) r.push('Transaction.kind'); if (/category/i.test(rule) && hasField('Transaction', 'category')) r.push('Transaction.category'); return r; };
    var rules = []; ids.forEach(function (id) { byId[id].needs.rules.forEach(function (rt) { if (rules.length >= 50) return; var n = String(rules.length + 1); while (n.length < 3) n = '0' + n; rules.push({ id: 'RULE-' + n, description: rt, inputs: inputsFor(rt) }); }); });
    spec.rules = rules;

    // storage, dependencies, theme
    spec.storage = has('persistent-storage') ? { kind: 'framework-sqlite', schemaVersion: 1 } : { kind: 'none' };
    spec.dependencies = BASELINE.map(function (c) { return { coordinate: c, version: A.ALLOWED_DEPENDENCIES[c].version, reason: 'baseline of the offline template' }; });
    spec.theme = { modes: has('theme-dark-light') ? ['light', 'dark'] : ['system'] };

    // capabilities, requirements, unsupported: statuses come from the catalogue, never from the prompt
    var caps = [], reqs = [], uns = []; var n = 0; var nid = function () { n++; var s = String(n); while (s.length < 3) s = '0' + s; return 'REQ-AND-' + s; };
    var gf = Array.isArray(opts.generatedFiles) ? opts.generatedFiles.filter(function (f) { return typeof f === 'string'; }) : null;
    if (gf) { var base = byId['item-list']; var evid = gf.filter(function (f) { return base.evidenceFiles.some(function (re) { return new RegExp(re).test(f); }); }).map(function (f) { return f.replace(/^[\\/]+/, '').replace(/\\/g, '/'); }).filter(function (f) { return /^[A-Za-z0-9_][A-Za-z0-9_.\/-]{0,199}$/.test(f) && f.indexOf('..') < 0; }).slice(0, 40);
      if (evid.length) { caps.push({ id: 'item-list', status: 'implemented' }); reqs.push({ id: nid(), statement: 'The Android app shows a list of items with an add button.', capability: 'item-list', priority: 'mandatory', acceptance: clone(base.acceptance), implementationFiles: evid, status: 'implemented' }); } }
    ids.forEach(function (id) { var c = byId[id]; var sup = c.generatorSupport;
      if (sup === 'supported') { caps.push({ id: id, status: 'implemented' }); reqs.push({ id: nid(), statement: 'The Android app provides ' + c.label + '.', capability: id, priority: 'mandatory', acceptance: clone(c.acceptance), implementationFiles: [], status: 'planned' }); }
      else { caps.push({ id: id, status: sup === 'partial' ? 'partial' : 'unsupported', reason: c.unsupportedReason }); reqs.push({ id: nid(), statement: 'The Android app provides ' + c.label + '.', capability: id, priority: 'mandatory', acceptance: clone(c.acceptance), implementationFiles: [], status: sup === 'partial' ? 'planned' : 'unsupported' });
        if (sup !== 'partial') uns.push({ id: 'UNS-' + id, capability: id, request: c.label, reason: c.unsupportedReason }); } });
    spec.capabilities = caps; spec.requirements = reqs; spec.unsupported = uns;

    // assumptions and questions (fixed wording)
    spec.assumptions = [{ id: 'ASM-001', about: 'platform', decision: 'native Android (Kotlin, View-based XML layouts), built as a debug APK offline in the Windows Sandbox' }, { id: 'ASM-002', about: 'dependencies', decision: 'only the five libraries of the offline allow-list are used' }];
    if (has('amounts-and-dates')) spec.assumptions.push({ id: 'ASM-003', about: 'currency', decision: 'no currency was specified: amounts are plain decimals without a currency symbol' });
    if (has('persistent-storage')) spec.assumptions.push({ id: 'ASM-004', about: 'storage', decision: 'data is kept on the device with the framework SQLite API; no cloud storage' });
    if (!has('theme-dark-light')) spec.assumptions.push({ id: 'ASM-005', about: 'theme', decision: 'no theme was requested: the app follows the system setting' });
    var questions = cls.questions.slice();
    if (ids.length === 0) questions.push({ id: 'Q-FEATURES', question: 'No features were recognised in the request. Which screens and features should the app have?' });
    spec.blockingQuestions = questions.slice(0, 20);

    var validation = A.validateSpec(spec);
    var b2 = buckets; report.buckets = b2; report.questions = questions;
    report.totals = { requested: ids.length, implemented: b2.implemented.length, partial: b2.partial.length, unsupported: b2.unsupported.length };
    report.completeness = ids.length === 0 ? 'no-capabilities-detected' : (b2.unsupported.length === 0 && b2.partial.length === 0 ? 'complete' : (b2.implemented.length || b2.partial.length ? 'partial' : 'generic-skeleton-only'));
    return { ok: validation.ok, platform: 'android', spec: spec, validation: validation, report: report };
  }

  A.classifyPlatform = classifyPlatform; A.appNameFrom = appNameFrom; A.buildSpec = buildSpec;
  if (typeof console !== 'undefined' && console.info) console.info('[AndroidSpec] rule-based platform classifier + spec builder ready');
})();

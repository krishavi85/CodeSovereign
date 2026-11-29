/* =====================================================================
   engine.androidspec.js  —  Engine.AndroidSpec   (A16, milestone 1: DATA AND CHECKS ONLY)

   1. CATALOGUE   every Android capability CodeSovereign knows about: how a request mentions it, what it needs (screens, entities, rules, storage, dependencies),
                  whether the generator really builds it TODAY (supported / partial / unsupported), the generated files that prove it, why it is unsupported and in which
                  phase it is planned, and the acceptance checks it would get.
   2. SPEC SCHEMA the typed application spec that later A16 milestones will produce and the generator will consume: app, entities, screens, navigation, rules, storage,
                  dependencies, theme, capabilities, requirements, assumptions, blocking questions, unsupported.
   3. validateSpec a strict validator. It enforces the honesty rules: nothing is "implemented" without source files and acceptance items; every unsupported capability is
                  REPORTED; dependencies must be on the offline allow-list; references must resolve; the navigation graph must make sense; unknown keys, prototype keys,
                  oversized or path-like values are refused.

   Nothing here calls a model, writes a file, starts a build or touches the network. `generatorSupport` is a CLAIM about Engine.Mobile that a test checks against the real
   generator output: never mark a capability supported before the generator emits its source.

   window.Engine.AndroidSpec
     CATALOGUE, SPEC_SCHEMA_VERSION, ALLOWED_DEPENDENCIES
     detect(prompt)        -> [capability id]       (user-detectable capabilities only, catalogue order)
     featureList()         -> [[id, label, RegExp]] (what Engine.Contract uses)
     generatorCaps()       -> { id: true }          (capabilities the generator builds today)
     bucketsFor(ids)       -> { implemented:[], partial:[], unsupported:[] } with reasons
     emptySpec(name)       -> a minimal valid spec skeleton
     validateSpec(spec)    -> { ok, errors:[{code,path,message}], warnings:[...] }
   ===================================================================== */
(function () {
  'use strict';
  var root = (typeof window !== 'undefined') ? window : globalThis;
  var Engine = root.Engine || (root.Engine = {});
  var SPEC_SCHEMA_VERSION = 1;

  /* ---------------------------------- 1. the catalogue ---------------------------------- */
  // generatorSupport: 'supported' | 'partial' | 'unsupported'. evidenceFiles: regex SOURCES that must match generated file paths when supported or partial.
  // acceptance kinds: 'jvm-test' (pure Kotlin test), 'ui-flow' (emulator step, needs its own approval), 'static-source' (the verifier reads the source), 'manual'.
  function cap(o) { return o; }
  var CATALOGUE = [
    cap({ id: 'item-list', internal: true, label: 'a single list screen with an add button', generatorSupport: 'supported', evidenceFiles: ['MainActivity\\.kt$', 'Items\\.kt$', 'activity_main\\.xml$'], phase: null,
      needs: { screens: ['main'], entities: [], rules: ['trim an entered item; blank is not an item'], storage: 'none', dependencies: ['androidx.appcompat:appcompat'] },
      acceptance: [{ kind: 'jvm-test', text: 'normalizeItem trims whitespace and rejects blank input' }, { kind: 'ui-flow', text: 'type a value, tap Add, the value appears in the list' }] }),
    cap({ id: 'unit-tests', internal: true, label: 'JVM unit tests of pure Kotlin logic', generatorSupport: 'supported', evidenceFiles: ['ItemsTest\\.kt$'], phase: null,
      needs: { screens: [], entities: [], rules: [], storage: 'none', dependencies: ['junit:junit'] }, acceptance: [{ kind: 'static-source', text: 'a test file exists and runs in the unit-test stage' }] }),

    cap({ id: 'dashboard', label: 'a dashboard / overview screen', detect: /\b(dashboard|overview|home screen|summary screen)\b/i, generatorSupport: 'unsupported', phase: 'A17',
      unsupportedReason: 'the Android generator emits one list screen only; no dashboard cards or aggregates are generated',
      needs: { screens: ['dashboard'], entities: [], rules: ['totals computed from the stored records'], storage: 'framework-sqlite', dependencies: ['com.google.android.material:material'] },
      acceptance: [{ kind: 'jvm-test', text: 'totals shown on the dashboard equal the totals computed from the records' }, { kind: 'ui-flow', text: 'the dashboard is the start screen and shows the totals' }] }),
    cap({ id: 'amounts-and-dates', label: 'amounts, dates and typed records (income / expense)', detect: /\b(income|expense|expenses|transaction|transactions|deposit|payment|amount|balance|budget)\b/i, generatorSupport: 'unsupported', phase: 'A17',
      unsupportedReason: 'the generator stores text items only; there is no amount, date or income/expense type',
      needs: { screens: ['edit_record'], entities: ['Transaction'], rules: ['amount is a positive decimal with at most two places', 'type is income or expense', 'date is a valid calendar date'], storage: 'framework-sqlite', dependencies: [] },
      acceptance: [{ kind: 'jvm-test', text: 'validation accepts good amounts and dates and rejects bad ones' }, { kind: 'ui-flow', text: 'add an income and an expense with amount and date; both appear' }] }),
    cap({ id: 'categories', label: 'categories', detect: /\b(categor(y|ies)|tags?|labels?)\b/i, generatorSupport: 'unsupported', phase: 'A17',
      unsupportedReason: 'no category entity, list or picker is generated',
      needs: { screens: ['categories'], entities: ['Category'], rules: ['a record has exactly one category', 'a category in use cannot be deleted without reassigning'], storage: 'framework-sqlite', dependencies: [] },
      acceptance: [{ kind: 'jvm-test', text: 'category rules hold (one per record, in-use deletion refused)' }, { kind: 'ui-flow', text: 'choose a category when adding a record' }] }),
    cap({ id: 'edit-delete', label: 'editing and deleting records', detect: /\b(edit|editing|delet(e|ing|ion)|remov(e|ing)|update|modify)\b/i, generatorSupport: 'unsupported', phase: 'A17',
      unsupportedReason: 'the list can only add items; there is no edit or delete action',
      needs: { screens: ['edit_record'], entities: [], rules: ['deleting asks for confirmation', 'an edit keeps the record id'], storage: 'framework-sqlite', dependencies: [] },
      acceptance: [{ kind: 'jvm-test', text: 'update and delete change exactly one record' }, { kind: 'ui-flow', text: 'edit a record, then delete it, the list reflects both' }] }),
    cap({ id: 'persistent-storage', label: 'persistent local storage', detect: /\b(persist(ent|ence)?|local storage|database|sqlite|offline|saved? (locally|on the device)|stored? (locally|on the device))\b/i, generatorSupport: 'unsupported', phase: 'A19',
      unsupportedReason: 'items live in an in-memory list and are lost when the app closes; no SQLiteOpenHelper or SharedPreferences code is generated',
      needs: { screens: [], entities: [], rules: ['records survive a restart', 'a schema version and a migration path exist'], storage: 'framework-sqlite', dependencies: [] },
      acceptance: [{ kind: 'static-source', text: 'a repository over SQLiteOpenHelper exists and is the only data access' }, { kind: 'ui-flow', text: 'add a record, restart the app, the record is still there' }] }),
    cap({ id: 'summaries', label: 'summaries / reports (for example monthly)', detect: /\b(summar(y|ies)|monthly|weekly|yearly|report|reports|statistics|totals?|insights?)\b/i, generatorSupport: 'unsupported', phase: 'A17',
      unsupportedReason: 'no grouping or aggregation logic exists',
      needs: { screens: ['summary'], entities: [], rules: ['group records by calendar month', 'income minus expense per month'], storage: 'framework-sqlite', dependencies: [] },
      acceptance: [{ kind: 'jvm-test', text: 'monthly grouping and totals are correct for a fixed data set, including month boundaries' }, { kind: 'ui-flow', text: 'open the summary and see the month totals' }] }),
    cap({ id: 'search', label: 'search', detect: /\bsearch(ing)?\b/i, generatorSupport: 'unsupported', phase: 'A17',
      unsupportedReason: 'no search field or query logic is generated',
      needs: { screens: [], entities: [], rules: ['search matches title and category, ignoring case'], storage: 'none', dependencies: [] },
      acceptance: [{ kind: 'jvm-test', text: 'the search predicate matches and ignores as specified' }, { kind: 'ui-flow', text: 'type in the search box, the list narrows' }] }),
    cap({ id: 'filtering', label: 'filtering', detect: /\b(filter|filters|filtering|sort|sorting)\b/i, generatorSupport: 'unsupported', phase: 'A17',
      unsupportedReason: 'no filter or sort controls or logic are generated',
      needs: { screens: [], entities: [], rules: ['filter by type, category and month', 'sort by date, newest first'], storage: 'none', dependencies: ['com.google.android.material:material'] },
      acceptance: [{ kind: 'jvm-test', text: 'each filter returns exactly the matching records' }, { kind: 'ui-flow', text: 'select a filter chip, the list narrows' }] }),
    cap({ id: 'theme-dark-light', label: 'a dark / light theme', detect: /\b(dark|light)\b.{0,12}\b(theme|mode)\b|\bdark\b.{0,6}\blight\b|\btheming?\b/i, generatorSupport: 'unsupported', phase: 'A17',
      unsupportedReason: 'no theme or values-night resources are generated',
      needs: { screens: [], entities: [], rules: ['follow the system setting by default', 'colours defined for both modes'], storage: 'none', dependencies: ['com.google.android.material:material'] },
      acceptance: [{ kind: 'static-source', text: 'values and values-night both define every colour the layouts use' }, { kind: 'ui-flow', text: 'switch the system theme, the app follows' }] }),
    cap({ id: 'navigation', label: 'several screens with navigation', detect: /\b(navigation|navigate|multiple screens|several screens|tabs?|bottom (bar|nav(igation)?)|drawer)\b/i, generatorSupport: 'unsupported', phase: 'A17',
      unsupportedReason: 'one screen is generated; there is no navigation graph',
      needs: { screens: ['several'], entities: [], rules: ['one start screen', 'every screen reachable, back works'], storage: 'none', dependencies: [] },
      acceptance: [{ kind: 'static-source', text: 'the manifest and layouts match the spec navigation graph' }, { kind: 'ui-flow', text: 'move between screens and back' }] }),
    cap({ id: 'authentication', label: 'sign-in / authentication', detect: /\b(log ?in|sign ?in|sign ?up|authenticat(e|ion)|passwords?|pin code|biometric|fingerprint|accounts?)\b/i, generatorSupport: 'unsupported', phase: 'A19',
      unsupportedReason: 'no sign-in, local lock or account handling is generated, and no credential storage design exists',
      needs: { screens: ['sign_in'], entities: ['User'], rules: ['no secret is stored in plain text', 'failed attempts are limited'], storage: 'framework-sqlite', dependencies: [] },
      acceptance: [{ kind: 'jvm-test', text: 'credential checks and attempt limiting behave as specified' }, { kind: 'static-source', text: 'no password or key appears in source or resources' }] }),
    cap({ id: 'backend-api', label: 'a backend / network API or sync', detect: /\b(api|rest|backend|server|cloud|sync(hroni[sz]ation)?|online|web ?service)\b/i, generatorSupport: 'unsupported', phase: 'A19',
      unsupportedReason: 'the build is offline; no network client, permission or backend contract is generated, and the offline cache has no networking library',
      needs: { screens: [], entities: [], rules: ['network use only after an explicit approval', 'offline operation still works'], storage: 'framework-sqlite', dependencies: [] },
      acceptance: [{ kind: 'static-source', text: 'the INTERNET permission is declared only when a backend capability is approved' }, { kind: 'manual', text: 'a backend contract is reviewed by the user' }] }),
    cap({ id: 'notifications', label: 'notifications / reminders', detect: /\b(notifications?|reminders?|alarms?|push)\b/i, generatorSupport: 'unsupported', phase: 'A19',
      unsupportedReason: 'no notification channel, permission or scheduling code is generated',
      needs: { screens: [], entities: [], rules: ['a notification needs the runtime permission on current Android versions'], storage: 'none', dependencies: [] },
      acceptance: [{ kind: 'static-source', text: 'the manifest and runtime permission request match the spec' }, { kind: 'ui-flow', text: 'a reminder is delivered' }] }),
    cap({ id: 'charts', label: 'charts / graphs', detect: /\b(charts?|graphs?|plots?|visuali[sz]ations?)\b/i, generatorSupport: 'unsupported', phase: 'A17',
      unsupportedReason: 'no chart drawing code exists and no charting library is in the offline cache',
      needs: { screens: ['summary'], entities: [], rules: ['a chart is drawn from the same aggregates as the numbers'], storage: 'none', dependencies: [] },
      acceptance: [{ kind: 'jvm-test', text: 'chart input data equals the summary aggregates' }, { kind: 'ui-flow', text: 'the chart is visible and matches the numbers' }] }),
    cap({ id: 'export-import', label: 'export / import (CSV, PDF, backup)', detect: /\b(export|import|csv|pdf|backup|share)\b/i, generatorSupport: 'unsupported', phase: 'A19',
      unsupportedReason: 'no file or share-intent code is generated',
      needs: { screens: [], entities: [], rules: ['an export round-trips through import'], storage: 'framework-sqlite', dependencies: [] },
      acceptance: [{ kind: 'jvm-test', text: 'export then import reproduces the same records' }] }),
    cap({ id: 'media-device', label: 'camera, photos, maps or location', detect: /\b(camera|photo|photos|scan(ner)?|barcode|maps?|location|gps)\b/i, generatorSupport: 'unsupported', phase: null,
      unsupportedReason: 'device sensors and media need runtime permissions and libraries that are not part of the offline allow-list',
      needs: { screens: [], entities: [], rules: ['every sensor use has a runtime permission and a stated purpose'], storage: 'none', dependencies: [] },
      acceptance: [{ kind: 'manual', text: 'permission purpose and data handling are reviewed by the user' }] })
  ];

  // the offline dependency allow-list (the Gradle cache holds exactly these direct dependencies); A18 widens it with pinned hashes
  var ALLOWED_DEPENDENCIES = {
    'androidx.core:core-ktx': { version: '1.12.0', scope: 'implementation' },
    'androidx.appcompat:appcompat': { version: '1.6.1', scope: 'implementation' },
    'com.google.android.material:material': { version: '1.11.0', scope: 'implementation' },
    'androidx.constraintlayout:constraintlayout': { version: '2.1.4', scope: 'implementation' },
    'junit:junit': { version: '4.13.2', scope: 'test' }
  };

  var byId = {}; CATALOGUE.forEach(function (c) { byId[c.id] = c; });
  function userCaps() { return CATALOGUE.filter(function (c) { return !c.internal && c.detect; }); }
  function detect(prompt) { var p = String(prompt || ''); return userCaps().filter(function (c) { return c.detect.test(p); }).map(function (c) { return c.id; }); }
  function featureList() { return userCaps().map(function (c) { return [c.id, c.label, c.detect]; }); }
  function generatorCaps() { var o = {}; CATALOGUE.forEach(function (c) { if (c.generatorSupport === 'supported') o[c.id] = true; }); return o; }
  function bucketsFor(ids) {
    var out = { implemented: [], partial: [], unsupported: [] };
    (ids || []).forEach(function (id) { var c = byId[id]; if (!c) return;
      if (c.generatorSupport === 'supported') out.implemented.push({ id: id, label: c.label });
      else if (c.generatorSupport === 'partial') out.partial.push({ id: id, label: c.label, reason: c.unsupportedReason || 'only part of this is built' });
      else out.unsupported.push({ id: id, label: c.label, reason: c.unsupportedReason, phase: c.phase }); });
    return out;
  }

  /* ---------------------------------- 2. the spec skeleton ---------------------------------- */
  function emptySpec(name) {
    var n = String(name || 'App').replace(/[^A-Za-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim() || 'App';
    return { schemaVersion: SPEC_SCHEMA_VERSION, platform: 'android', app: { name: n.slice(0, 40), id: 'com.codesovereign.' + (n.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^[0-9]+/, '') || 'app').slice(0, 30), minSdk: 24, targetSdk: 36 },
      entities: [], screens: [], navigation: { start: null, edges: [] }, rules: [], storage: { kind: 'none' }, dependencies: [], theme: { modes: ['system'] },
      capabilities: [], requirements: [], assumptions: [], blockingQuestions: [], unsupported: [] };
  }

  /* ---------------------------------- 3. the validator ---------------------------------- */
  var TOP = ['schemaVersion', 'platform', 'app', 'entities', 'screens', 'navigation', 'rules', 'storage', 'dependencies', 'theme', 'capabilities', 'requirements', 'assumptions', 'blockingQuestions', 'unsupported'];
  var FIELD_TYPES = ['string', 'int', 'long', 'decimal', 'boolean', 'date', 'enum'];
  var ACTION_KINDS = ['create', 'edit', 'delete', 'navigate', 'filter', 'search', 'toggle', 'custom'];
  var ACCEPT_KINDS = ['jvm-test', 'ui-flow', 'static-source', 'manual'];
  var REQ_STATUS = ['planned', 'implemented', 'partial', 'unsupported', 'untestable'];
  var CAP_STATUS = ['implemented', 'partial', 'unsupported'];
  var STORAGE_KINDS = ['none', 'framework-sqlite', 'shared-preferences'];
  var THEME_MODES = ['light', 'dark', 'system'];
  var IDENT = /^[A-Za-z][A-Za-z0-9_]{0,39}$/, SCREEN_ID = /^[a-z][a-z0-9_]{0,39}$/, RULE_ID = /^RULE-[0-9]{3}$/, REQ_ID = /^REQ-[A-Z0-9-]{1,20}$/, UNS_ID = /^UNS-[A-Za-z0-9-]{1,30}$/, ASM_ID = /^ASM-[A-Za-z0-9-]{1,20}$/, Q_ID = /^Q-[A-Za-z0-9-]{1,20}$/;
  var PKG = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*){2,5}$/, APPNAME = /^[A-Za-z][A-Za-z0-9 ]{0,39}$/, SAFE_PATH = /^[A-Za-z0-9_][A-Za-z0-9_.\/-]{0,199}$/, COORD = /^[a-z0-9.\-]+:[a-z0-9.\-]+$/;
  var BAD_KEYS = ['__proto__', 'constructor', 'prototype'];
  var MAX_JSON = 256 * 1024;

  function validateSpec(spec) {
    var errors = [], warnings = [];
    function err(code, path, message) { errors.push({ code: code, path: path, message: message }); }
    function warn(code, path, message) { warnings.push({ code: code, path: path, message: message }); }
    var isObj = function (x) { return x !== null && typeof x === 'object' && !Array.isArray(x); };
    var text = function (v, max) { return typeof v === 'string' && v.length >= 1 && v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v); };
    var int = function (v) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v; };
    var arr = function (v, max, path) { if (!Array.isArray(v)) { err('NOT_AN_ARRAY', path, 'must be a list'); return []; } if (v.length > max) { err('TOO_MANY', path, 'at most ' + max + ' entries'); return v.slice(0, max); } return v; };

    if (!isObj(spec)) return { ok: false, errors: [{ code: 'NOT_AN_OBJECT', path: '', message: 'the spec must be an object' }], warnings: [] };
    // hostile keys anywhere, and total size
    (function walk(o, path, depth) {
      if (depth > 12) { err('TOO_DEEP', path, 'nesting is too deep'); return; }
      if (Array.isArray(o)) { o.forEach(function (x, i) { if (x !== null && typeof x === 'object') walk(x, path + '[' + i + ']', depth + 1); }); return; }
      if (!isObj(o)) return;
      BAD_KEYS.forEach(function (k) { if (Object.prototype.hasOwnProperty.call(o, k)) err('FORBIDDEN_KEY', path + '.' + k, 'this key is not allowed'); });
      Object.keys(o).forEach(function (k) { var v = o[k]; if (v !== null && typeof v === 'object') walk(v, path + '.' + k, depth + 1); });
    })(spec, '$', 0);
    var size = 0; try { size = JSON.stringify(spec).length; } catch (e) { err('NOT_SERIALIZABLE', '$', 'the spec cannot be serialised'); }
    if (size > MAX_JSON) err('TOO_LARGE', '$', 'the spec is larger than ' + MAX_JSON + ' characters');
    Object.keys(spec).forEach(function (k) { if (TOP.indexOf(k) < 0) err('UNKNOWN_KEY', '$.' + k, 'unknown top-level key'); });
    if (spec.schemaVersion !== SPEC_SCHEMA_VERSION) err('BAD_SCHEMA_VERSION', '$.schemaVersion', 'must be ' + SPEC_SCHEMA_VERSION);
    if (spec.platform !== 'android') err('WRONG_PLATFORM', '$.platform', 'this schema is for platform "android"');

    // app
    var app = spec.app;
    if (!isObj(app)) err('MISSING_APP', '$.app', 'app is required');
    else {
      if (typeof app.name !== 'string' || !APPNAME.test(app.name)) err('BAD_APP_NAME', '$.app.name', 'letters, digits and spaces, starting with a letter, at most 40');
      if (typeof app.id !== 'string' || app.id.length > 100 || !PKG.test(app.id)) err('BAD_PACKAGE', '$.app.id', 'a lowercase package name such as com.example.app');
      if (!int(app.minSdk) || app.minSdk < 21 || app.minSdk > 36) err('BAD_MIN_SDK', '$.app.minSdk', 'an integer from 21 to 36');
      if (!int(app.targetSdk) || app.targetSdk > 36 || (int(app.minSdk) && app.targetSdk < app.minSdk)) err('BAD_TARGET_SDK', '$.app.targetSdk', 'an integer from minSdk to 36');
    }

    // entities
    var entityNames = {}; var fieldOf = {};
    arr(spec.entities, 30, '$.entities').forEach(function (e, i) { var p = '$.entities[' + i + ']';
      if (!isObj(e)) { err('BAD_ENTITY', p, 'must be an object'); return; }
      if (typeof e.name !== 'string' || !IDENT.test(e.name)) err('BAD_ENTITY_NAME', p + '.name', 'an identifier'); else if (entityNames[e.name]) err('DUPLICATE_ENTITY', p + '.name', 'duplicate entity name'); else entityNames[e.name] = true;
      fieldOf[e.name] = {};
      var names = {}; arr(e.fields, 40, p + '.fields').forEach(function (f, j) { var q = p + '.fields[' + j + ']';
        if (!isObj(f)) { err('BAD_FIELD', q, 'must be an object'); return; }
        if (typeof f.name !== 'string' || !IDENT.test(f.name)) err('BAD_FIELD_NAME', q + '.name', 'an identifier'); else if (names[f.name]) err('DUPLICATE_FIELD', q + '.name', 'duplicate field name'); else { names[f.name] = true; fieldOf[e.name][f.name] = true; }
        if (FIELD_TYPES.indexOf(f.type) < 0) err('BAD_FIELD_TYPE', q + '.type', 'one of ' + FIELD_TYPES.join(', '));
        if (typeof f.required !== 'boolean') err('BAD_REQUIRED', q + '.required', 'true or false');
        if (f.type === 'enum') { var vs = f.values; if (!Array.isArray(vs) || !vs.length || vs.length > 30 || !vs.every(function (v) { return typeof v === 'string' && IDENT.test(v); })) err('BAD_ENUM_VALUES', q + '.values', 'an enum needs 1 to 30 identifier values'); }
        if (f.min !== undefined || f.max !== undefined) { if ((f.min !== undefined && typeof f.min !== 'number') || (f.max !== undefined && typeof f.max !== 'number') || (typeof f.min === 'number' && typeof f.max === 'number' && f.min > f.max)) err('BAD_RANGE', q, 'min and max must be numbers with min <= max'); }
      });
      Object.keys(e).forEach(function (k) { if (['name', 'fields'].indexOf(k) < 0) err('UNKNOWN_KEY', p + '.' + k, 'unknown entity key'); });
    });

    // screens + navigation
    var screenIds = {};
    arr(spec.screens, 40, '$.screens').forEach(function (s, i) { var p = '$.screens[' + i + ']';
      if (!isObj(s)) { err('BAD_SCREEN', p, 'must be an object'); return; }
      if (typeof s.id !== 'string' || !SCREEN_ID.test(s.id)) err('BAD_SCREEN_ID', p + '.id', 'lowercase letters, digits and underscores'); else if (screenIds[s.id]) err('DUPLICATE_SCREEN', p + '.id', 'duplicate screen id'); else screenIds[s.id] = true;
      if (!text(s.name, 60)) err('BAD_SCREEN_NAME', p + '.name', 'a short name'); if (!text(s.purpose, 200)) err('BAD_SCREEN_PURPOSE', p + '.purpose', 'a short purpose');
      arr(s.shows || [], 20, p + '.shows').forEach(function (en, j) { if (!entityNames[en]) err('UNKNOWN_ENTITY', p + '.shows[' + j + ']', 'the screen shows an entity that is not defined'); });
      arr(s.actions || [], 30, p + '.actions').forEach(function (a, j) { var q = p + '.actions[' + j + ']';
        if (!isObj(a) || !text(a.label, 60) || ACTION_KINDS.indexOf(a.kind) < 0) { err('BAD_ACTION', q, 'an action needs a label and a kind (' + ACTION_KINDS.join(', ') + ')'); return; }
        if (a.kind === 'navigate' && (typeof a.target !== 'string')) err('MISSING_TARGET', q + '.target', 'a navigate action needs a target screen'); });
    });
    var nav = spec.navigation;
    if (!isObj(nav)) err('MISSING_NAVIGATION', '$.navigation', 'navigation is required');
    else {
      var screens = Object.keys(screenIds);
      if (screens.length) {
        if (typeof nav.start !== 'string' || !screenIds[nav.start]) err('NO_START_SCREEN', '$.navigation.start', 'the start screen must be one of the defined screens');
        var adj = {}; screens.forEach(function (s) { adj[s] = []; });
        arr(nav.edges, 200, '$.navigation.edges').forEach(function (e, i) { var p = '$.navigation.edges[' + i + ']';
          if (!isObj(e) || !screenIds[e.from] || !screenIds[e.to]) { err('BAD_EDGE', p, 'an edge connects two defined screens'); return; } adj[e.from].push(e.to); });
        (spec.screens || []).forEach(function (s, i) { (s.actions || []).forEach(function (a, j) { if (a && a.kind === 'navigate' && typeof a.target === 'string' && !screenIds[a.target]) err('UNKNOWN_SCREEN', '$.screens[' + i + '].actions[' + j + '].target', 'the target screen is not defined'); }); });
        if (screenIds[nav.start]) { var seen = {}; var stack = [nav.start]; while (stack.length) { var c = stack.pop(); if (seen[c]) continue; seen[c] = true; (adj[c] || []).forEach(function (n) { stack.push(n); }); }
          screens.forEach(function (s) { if (!seen[s]) err('SCREEN_UNREACHABLE', '$.screens', 'screen "' + s + '" cannot be reached from the start screen'); }); }
      } else if (nav.start !== null && nav.start !== undefined) err('NO_START_SCREEN', '$.navigation.start', 'there are no screens, so there is no start screen');
    }

    // rules
    var ruleIds = {};
    arr(spec.rules, 50, '$.rules').forEach(function (r, i) { var p = '$.rules[' + i + ']';
      if (!isObj(r)) { err('BAD_RULE', p, 'must be an object'); return; }
      if (typeof r.id !== 'string' || !RULE_ID.test(r.id)) err('BAD_RULE_ID', p + '.id', 'RULE-001 style'); else if (ruleIds[r.id]) err('DUPLICATE_RULE', p + '.id', 'duplicate rule id'); else ruleIds[r.id] = true;
      if (!text(r.description, 300)) err('BAD_RULE_TEXT', p + '.description', 'a short description');
      arr(r.inputs || [], 20, p + '.inputs').forEach(function (inp, j) { var m = /^([A-Za-z][A-Za-z0-9_]*)\.([A-Za-z][A-Za-z0-9_]*)$/.exec(String(inp)); if (!m || !fieldOf[m[1]] || !fieldOf[m[1]][m[2]]) err('UNKNOWN_FIELD', p + '.inputs[' + j + ']', 'an input must be Entity.field of a defined entity field'); });
    });

    // storage
    var st = spec.storage;
    if (!isObj(st) || STORAGE_KINDS.indexOf(st.kind) < 0) err('BAD_STORAGE', '$.storage.kind', 'one of ' + STORAGE_KINDS.join(', '));
    else if (st.kind === 'framework-sqlite' && (!int(st.schemaVersion) || st.schemaVersion < 1)) err('BAD_SCHEMA_VERSION_DB', '$.storage.schemaVersion', 'framework-sqlite needs an integer schemaVersion >= 1');

    // dependencies: the offline allow-list
    var depSeen = {};
    arr(spec.dependencies, 30, '$.dependencies').forEach(function (d, i) { var p = '$.dependencies[' + i + ']';
      if (!isObj(d) || typeof d.coordinate !== 'string' || !COORD.test(d.coordinate) || typeof d.version !== 'string') { err('BAD_DEPENDENCY', p, 'a dependency needs coordinate group:artifact, version and reason'); return; }
      var a = ALLOWED_DEPENDENCIES[d.coordinate];
      if (!a || a.version !== d.version) err('DEPENDENCY_NOT_ALLOWED', p, d.coordinate + ':' + d.version + ' is not on the offline allow-list (it would need the networked build or a wider cache)');
      if (depSeen[d.coordinate]) err('DUPLICATE_DEPENDENCY', p, 'duplicate dependency'); depSeen[d.coordinate] = true;
      if (!text(d.reason, 200)) err('MISSING_REASON', p + '.reason', 'say why the dependency is needed'); });

    // theme
    if (spec.theme !== undefined) { if (!isObj(spec.theme) || !Array.isArray(spec.theme.modes) || !spec.theme.modes.length || !spec.theme.modes.every(function (m) { return THEME_MODES.indexOf(m) >= 0; })) err('BAD_THEME', '$.theme.modes', 'a non-empty list from ' + THEME_MODES.join(', ')); }

    // requirements
    var reqById = {}; var reqsOf = {};
    arr(spec.requirements, 200, '$.requirements').forEach(function (r, i) { var p = '$.requirements[' + i + ']';
      if (!isObj(r)) { err('BAD_REQUIREMENT', p, 'must be an object'); return; }
      if (typeof r.id !== 'string' || !REQ_ID.test(r.id)) err('BAD_REQ_ID', p + '.id', 'REQ-... style'); else if (reqById[r.id]) err('DUPLICATE_REQUIREMENT', p + '.id', 'duplicate requirement id'); else reqById[r.id] = r;
      if (!text(r.statement, 300)) err('BAD_REQ_TEXT', p + '.statement', 'a short statement');
      if (typeof r.capability !== 'string' || !byId[r.capability]) err('UNKNOWN_CAPABILITY', p + '.capability', 'a capability from the catalogue');
      else (reqsOf[r.capability] = reqsOf[r.capability] || []).push(r);
      if (['mandatory', 'optional'].indexOf(r.priority) < 0) err('BAD_PRIORITY', p + '.priority', 'mandatory or optional');
      if (REQ_STATUS.indexOf(r.status) < 0) err('BAD_REQ_STATUS', p + '.status', 'one of ' + REQ_STATUS.join(', '));
      var acc = arr(r.acceptance, 20, p + '.acceptance'); acc.forEach(function (a, j) { if (!isObj(a) || ACCEPT_KINDS.indexOf(a.kind) < 0 || !text(a.text, 200)) err('BAD_ACCEPTANCE', p + '.acceptance[' + j + ']', 'an acceptance item has a kind (' + ACCEPT_KINDS.join(', ') + ') and a short text'); });
      var files = arr(r.implementationFiles, 40, p + '.implementationFiles'); files.forEach(function (f, j) { if (typeof f !== 'string' || !SAFE_PATH.test(f) || f.indexOf('..') >= 0 || f.indexOf('//') >= 0) err('BAD_FILE_PATH', p + '.implementationFiles[' + j + ']', 'a relative path with no .. and only safe characters'); });
      // the honesty rules
      if (r.status === 'implemented' || r.status === 'partial') { if (!files.length) err('NO_SOURCE_EVIDENCE', p, 'a requirement cannot be ' + r.status + ' without implementationFiles'); if (!acc.length) err('NO_ACCEPTANCE', p, 'a requirement cannot be ' + r.status + ' without acceptance items'); }
      if (r.status === 'unsupported' && files.length) err('UNSUPPORTED_WITH_FILES', p, 'an unsupported requirement cannot list implementation files');
      if (r.status === 'untestable' && acc.length) err('UNTESTABLE_WITH_ACCEPTANCE', p, 'an untestable requirement has no acceptance items (say so explicitly)');
      if (r.status === 'planned' && !acc.length) warn('PLANNED_WITHOUT_ACCEPTANCE', p, 'a planned requirement should already have acceptance items');
      Object.keys(r).forEach(function (k) { if (['id', 'statement', 'capability', 'priority', 'acceptance', 'implementationFiles', 'status'].indexOf(k) < 0) err('UNKNOWN_KEY', p + '.' + k, 'unknown requirement key'); });
    });

    // capabilities and the unsupported list (nothing may be dropped silently)
    var capSeen = {}; var capStatus = {};
    arr(spec.capabilities, 40, '$.capabilities').forEach(function (c, i) { var p = '$.capabilities[' + i + ']';
      if (!isObj(c) || typeof c.id !== 'string' || !byId[c.id]) { err('UNKNOWN_CAPABILITY', p + '.id', 'a capability from the catalogue'); return; }
      if (capSeen[c.id]) err('DUPLICATE_CAPABILITY', p + '.id', 'duplicate capability'); capSeen[c.id] = true;
      if (CAP_STATUS.indexOf(c.status) < 0) { err('BAD_CAP_STATUS', p + '.status', 'one of ' + CAP_STATUS.join(', ')); return; }
      capStatus[c.id] = c.status;
      if (c.status !== 'implemented' && !text(c.reason, 300)) err('MISSING_REASON', p + '.reason', 'say why the capability is ' + c.status);
      var rs = reqsOf[c.id] || [];
      if (!rs.length) err('CAPABILITY_WITHOUT_REQUIREMENT', p, 'every capability has at least one requirement');
      if (c.status === 'implemented' && rs.some(function (r) { return r.status !== 'implemented'; })) err('CAPABILITY_OVERSTATED', p, 'a capability is implemented only when ALL its requirements are implemented');
      if (c.status === 'unsupported' && rs.some(function (r) { return r.status === 'implemented'; })) err('CAPABILITY_CONTRADICTION', p, 'an unsupported capability has an implemented requirement');
      if (c.status === 'implemented' && byId[c.id].generatorSupport === 'unsupported') err('CONTRADICTS_CATALOGUE', p, 'the generator does not build ' + c.id + ' today (catalogue); it cannot be marked implemented');
    });
    Object.keys(reqsOf).forEach(function (id) { if (!capSeen[id]) err('REQUIREMENT_CAPABILITY_NOT_LISTED', '$.capabilities', 'requirements exist for capability ' + id + ' but it is not listed under capabilities'); });
    var unsIds = {}; var unsCaps = {};
    arr(spec.unsupported, 60, '$.unsupported').forEach(function (u, i) { var p = '$.unsupported[' + i + ']';
      if (!isObj(u) || typeof u.id !== 'string' || !UNS_ID.test(u.id) || !text(u.request, 200) || !text(u.reason, 300)) { err('BAD_UNSUPPORTED', p, 'needs an id (UNS-...), a request and a reason'); return; }
      if (unsIds[u.id]) err('DUPLICATE_UNSUPPORTED', p + '.id', 'duplicate id'); unsIds[u.id] = true; if (typeof u.capability === 'string') unsCaps[u.capability] = true; });
    Object.keys(capStatus).forEach(function (id) { if (capStatus[id] === 'unsupported' && !unsCaps[id]) err('UNSUPPORTED_NOT_REPORTED', '$.unsupported', 'capability ' + id + ' is unsupported but is not reported in unsupported[] (no silent downgrade)'); });
    // storage must agree with the persistence capability
    if (isObj(st) && st.kind === 'none' && (capStatus['persistent-storage'] === 'implemented' || capStatus['persistent-storage'] === 'partial')) err('STORAGE_CONTRADICTS_CAPABILITY', '$.storage.kind', 'persistent storage is claimed but storage is "none"');
    if (isObj(st) && st.kind === 'none' && (spec.entities || []).length) warn('ENTITIES_WITHOUT_STORAGE', '$.storage', 'entities are defined but nothing stores them');

    // assumptions and questions
    arr(spec.assumptions, 40, '$.assumptions').forEach(function (a, i) { if (!isObj(a) || typeof a.id !== 'string' || !ASM_ID.test(a.id) || !text(a.about, 60) || !text(a.decision, 300)) err('BAD_ASSUMPTION', '$.assumptions[' + i + ']', 'needs an id (ASM-...), about and decision'); });
    arr(spec.blockingQuestions, 20, '$.blockingQuestions').forEach(function (q, i) { if (!isObj(q) || typeof q.id !== 'string' || !Q_ID.test(q.id) || !text(q.question, 300)) err('BAD_QUESTION', '$.blockingQuestions[' + i + ']', 'needs an id (Q-...) and a question'); });
    if ((spec.blockingQuestions || []).length) warn('OPEN_QUESTIONS', '$.blockingQuestions', 'open questions must be answered before generation');
    return { ok: errors.length === 0, errors: errors, warnings: warnings };
  }

  Engine.AndroidSpec = { CATALOGUE: CATALOGUE, SPEC_SCHEMA_VERSION: SPEC_SCHEMA_VERSION, ALLOWED_DEPENDENCIES: ALLOWED_DEPENDENCIES, detect: detect, featureList: featureList, generatorCaps: generatorCaps, bucketsFor: bucketsFor, emptySpec: emptySpec, validateSpec: validateSpec, byId: byId };
  if (typeof console !== 'undefined' && console.info) console.info('[AndroidSpec] capability catalogue + spec schema ready — Engine.AndroidSpec');
})();

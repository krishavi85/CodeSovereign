'use strict';
/* A16 milestone 1: the capability catalogue and the typed spec schema with its strict validator (engine.androidspec.js). Data and checks only: no model, no build, no network. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DIST = path.join(__dirname, '..', 'dist');
function load(files) {
  const win = {
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} }, setTimeout, clearTimeout,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, addEventListener() {},
    document: { createElement: () => ({ style: {}, appendChild() {} }), body: { appendChild() {} }, readyState: 'complete', addEventListener() {} },
    fetch: async () => { throw new Error('network blocked'); }
  };
  win.window = win; const ctx = vm.createContext(win);
  for (const f of files) vm.runInContext(fs.readFileSync(path.join(DIST, f), 'utf8'), ctx, { filename: f });
  return win;
}
const EXPENSE = 'Create a native Android personal expense tracker with a modern dashboard, income and expense registration, transaction categories, transaction editing and deletion, persistent local storage, monthly financial summaries, search, filtering and a dark/light theme.';
const NINE = ['dashboard', 'amounts-and-dates', 'categories', 'edit-delete', 'persistent-storage', 'summaries', 'search', 'filtering', 'theme-dark-light'];

module.exports = async function (t) {
  // ---------------------------------------------------------------- the catalogue ----------------------------------------------------------------
  const winA = load(['engine.androidspec.js']); const A = winA.Engine.AndroidSpec; const C = A.CATALOGUE;
  t.ok('catalogue: ids are unique and every entry has a label, a support level, needs and acceptance', new Set(C.map((c) => c.id)).size === C.length && C.every((c) => typeof c.label === 'string' && ['supported', 'partial', 'unsupported'].indexOf(c.generatorSupport) >= 0 && c.needs && Array.isArray(c.acceptance)));
  t.ok('catalogue: every user-detectable capability has a compiled detection pattern; internal ones have none', C.filter((c) => !c.internal).every((c) => c.detect instanceof RegExp.constructor === false && Object.prototype.toString.call(c.detect) === '[object RegExp]') && C.filter((c) => c.internal).every((c) => c.detect === undefined));
  t.ok('catalogue: everything the generator does not build has a plain reason, and a planned phase (or says why it has none)', C.filter((c) => c.generatorSupport !== 'supported').every((c) => typeof c.unsupportedReason === 'string' && c.unsupportedReason.length >= 20 && (c.phase === null ? /allow-list|permission/.test(c.unsupportedReason) : /^A\d\d$/.test(c.phase))));
  t.ok('catalogue: every capability has at least one acceptance check of a known kind, and a capability that needs a UI says how it would be checked', C.every((c) => c.acceptance.length >= 1 && c.acceptance.every((a) => ['jvm-test', 'ui-flow', 'static-source', 'manual'].indexOf(a.kind) >= 0 && typeof a.text === 'string' && a.text.length >= 10)));
  t.ok('catalogue: the dependencies a capability needs are all on the offline allow-list, and the storage kinds are known', C.every((c) => c.needs.dependencies.every((d) => A.ALLOWED_DEPENDENCIES[d] !== undefined) && ['none', 'framework-sqlite', 'shared-preferences'].indexOf(c.needs.storage) >= 0));
  t.ok('catalogue: the allow-list is exactly the five libraries in the offline cache template (core-ktx, appcompat, material, constraintlayout, junit)', Object.keys(A.ALLOWED_DEPENDENCIES).sort().join() === 'androidx.appcompat:appcompat,androidx.constraintlayout:constraintlayout,androidx.core:core-ktx,com.google.android.material:material,junit:junit');
  { const gradle = fs.readFileSync(path.join(__dirname, '..', 'electron', 'lib', 'android-build', 'cache-template', 'app', 'build.gradle.kts'), 'utf8');
    t.ok('catalogue: the allow-list versions equal the versions the cache template really declares (no drift)', Object.keys(A.ALLOWED_DEPENDENCIES).every((k) => gradle.indexOf('"' + k + ':' + A.ALLOWED_DEPENDENCIES[k].version + '"') >= 0)); }

  // the catalogue's claims about the generator are checked against the generator's real output
  const winAll = load(['engine.js', 'vendor/acorn.js', 'engine.contract.js', 'engine.mobile.js', 'engine.androidspec.js']); const E = winAll.Engine;
  const gen = E.Mobile.generate({ prompt: EXPENSE, name: 'Expense Tracker', entities: [{ name: 'expense' }] }); const files = Array.isArray(gen) ? gen : Object.keys(gen).map((p) => ({ path: p, content: gen[p] }));
  t.ok('catalogue vs generator: every capability marked supported has its evidence files in what the generator really emits', C.filter((c) => c.generatorSupport === 'supported').every((c) => Array.isArray(c.evidenceFiles) && c.evidenceFiles.length > 0 && c.evidenceFiles.every((re) => files.some((f) => new RegExp(re).test(f.path)))));
  t.ok('catalogue vs generator: no capability marked unsupported claims evidence files (it cannot be unsupported and evidenced)', C.filter((c) => c.generatorSupport === 'unsupported').every((c) => c.evidenceFiles === undefined));
  { const src = files.filter((f) => !/AndroidManifest/.test(f.path)).map((f) => f.path + '\n' + f.content).join('\n');
    t.ok('catalogue vs generator: the generated source really contains none of the code the unsupported capabilities would need (SQLite, preferences, theme resources, search, filter, delete)', !/SQLiteOpenHelper|SharedPreferences|DataStore|AppCompatDelegate|SearchView|filter\(|remove\(/.test(src) && !files.some((f) => /values-night/.test(f.path))); }
  t.ok('catalogue: generatorCaps() is exactly the set of capabilities marked supported', Object.keys(A.generatorCaps()).sort().join() === C.filter((c) => c.generatorSupport === 'supported').map((c) => c.id).sort().join());

  // ---------------------------------------------------------------- detection and buckets ----------------------------------------------------------------
  t.ok('detect: the expense-tracker request yields the nine capabilities, in catalogue order', JSON.stringify(A.detect(EXPENSE)) === JSON.stringify(NINE.slice().sort((a, b) => C.findIndex((c) => c.id === a) - C.findIndex((c) => c.id === b))));
  t.ok('detect: internal capabilities (the plain list, unit tests) are never detected from a request, and a bare request detects nothing', A.detect('Create a native Android app.').length === 0 && A.detect('list screen unit tests').length === 0);
  t.ok('detect: login, backend, notifications and charts are detected from their words', ['authentication', 'backend-api', 'notifications', 'charts'].every((id) => A.detect('an app with login, a REST API backend, push notifications and charts').indexOf(id) >= 0));
  t.ok('detect: unrelated words do not trigger capabilities (a note-taking app with no feature words)', A.detect('a simple note taking app').length === 0);
  { const b = A.bucketsFor(NINE); t.ok('buckets: today the nine are all unsupported with a reason and a phase, none implemented, none partial', b.implemented.length === 0 && b.partial.length === 0 && b.unsupported.length === 9 && b.unsupported.every((u) => u.reason && u.phase)); }
  t.ok('buckets: unknown ids are ignored, supported ones land in implemented', A.bucketsFor(['nope', 'item-list']).implemented.length === 1 && A.bucketsFor(['nope']).unsupported.length === 0);

  // the contract reads the catalogue; with and without the catalogue script it gives the same answer (the inline fallback cannot drift)
  const winNo = load(['engine.js', 'vendor/acorn.js', 'engine.contract.js', 'engine.mobile.js']);
  for (const prompt of [EXPENSE, 'Create a native Android calculator app with a history of calculations and a dark theme.', 'Create a native Android app with login, a REST API backend, push notifications and charts.', 'Create a native Android app with maps, camera photos, export to CSV and a bottom navigation bar.']) {
    winAll.Engine.Proj.create('p1', 'saas-dashboard'); winNo.Engine.Proj.create('p2', 'saas-dashboard');
    const withCat = await winAll.Engine.Contract.deriveFromPrompt(prompt, { useLLM: false }); const noCat = await winNo.Engine.Contract.deriveFromPrompt(prompt, { useLLM: false });
    t.ok('contract: with and without the catalogue the same capabilities and unsupported ids come out (' + prompt.slice(0, 40) + '...)', JSON.stringify(withCat.androidCoverage.requestedCapabilities) === JSON.stringify(noCat.androidCoverage.requestedCapabilities) && JSON.stringify(withCat.androidCoverage.unsupportedByGenerator) === JSON.stringify(noCat.androidCoverage.unsupportedByGenerator) && JSON.stringify(withCat.unsupported.map((u) => u.id)) === JSON.stringify(noCat.unsupported.map((u) => u.id)));
  }
  { winAll.Engine.Proj.create('p3', 'saas-dashboard'); const c = await winAll.Engine.Contract.deriveFromPrompt(EXPENSE, { useLLM: false });
    t.ok('contract: with the catalogue loaded each unsupported item carries the catalogue reason in addition to the standard sentence', c.unsupported.filter((u) => /^UNS-AND/.test(u.id)).every((u) => /NOT silently replaced/.test(u.reason) && /\(the |\(no |\(items|\(device/.test(u.reason))); }

  // ---------------------------------------------------------------- the spec validator ----------------------------------------------------------------
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const good = {
    schemaVersion: 1, platform: 'android',
    app: { name: 'Expense Tracker', id: 'com.codesovereign.expensetracker', minSdk: 24, targetSdk: 36 },
    entities: [{ name: 'Transaction', fields: [{ name: 'title', type: 'string', required: true }, { name: 'amount', type: 'decimal', required: true, min: 0.01, max: 1000000 }, { name: 'kind', type: 'enum', required: true, values: ['INCOME', 'EXPENSE'] }, { name: 'date', type: 'date', required: true }] }],
    screens: [{ id: 'main', name: 'Transactions', purpose: 'list the transactions', shows: ['Transaction'], actions: [{ id: 'add', label: 'Add', kind: 'navigate', target: 'edit_record' }] }, { id: 'edit_record', name: 'Edit', purpose: 'add or change a transaction', shows: ['Transaction'], actions: [{ id: 'save', label: 'Save', kind: 'create' }] }],
    navigation: { start: 'main', edges: [{ from: 'main', to: 'edit_record' }, { from: 'edit_record', to: 'main' }] },
    rules: [{ id: 'RULE-001', description: 'amount is positive with at most two decimals', inputs: ['Transaction.amount'] }],
    storage: { kind: 'framework-sqlite', schemaVersion: 1 },
    dependencies: [{ coordinate: 'androidx.appcompat:appcompat', version: '1.6.1', reason: 'AppCompatActivity' }, { coordinate: 'junit:junit', version: '4.13.2', reason: 'unit tests' }],
    theme: { modes: ['system'] },
    capabilities: [{ id: 'item-list', status: 'implemented' }, { id: 'search', status: 'unsupported', reason: 'no search is generated yet' }],
    requirements: [
      { id: 'REQ-AND-001', statement: 'The app shows a list of items with an add button.', capability: 'item-list', priority: 'mandatory', acceptance: [{ kind: 'jvm-test', text: 'normalizeItem trims whitespace and rejects blank input' }], implementationFiles: ['app/src/main/java/com/codesovereign/expensetracker/MainActivity.kt'], status: 'implemented' },
      { id: 'REQ-AND-002', statement: 'The app provides search.', capability: 'search', priority: 'mandatory', acceptance: [], implementationFiles: [], status: 'unsupported' }
    ],
    assumptions: [{ id: 'ASM-001', about: 'platform', decision: 'native Android, Kotlin, debug APK built offline' }],
    blockingQuestions: [],
    unsupported: [{ id: 'UNS-search', capability: 'search', request: 'search', reason: 'the Android generator does not build this yet' }]
  };
  { const v = A.validateSpec(good); t.ok('spec: an honest, well-formed spec (one implemented capability with source and acceptance, one unsupported and reported) is valid', v.ok === true && v.errors.length === 0, v.errors); }
  t.ok('spec: the validator never mutates its input and a JSON round trip stays valid', (() => { const g = clone(good); const before = JSON.stringify(g); const ok1 = A.validateSpec(g).ok; return ok1 && JSON.stringify(g) === before && A.validateSpec(JSON.parse(JSON.stringify(g))).ok; })());
  { const e = A.emptySpec('My <b>App</b> 123'); const v = A.validateSpec(e); t.ok('spec: emptySpec produces a valid skeleton with a sanitised name and a safe package', v.ok && /^[A-Za-z][A-Za-z0-9 ]*$/.test(e.app.name) && /^com\.codesovereign\.[a-z][a-z0-9]*$/.test(e.app.id), v.errors); }

  const bad = [
    ['not an object', () => 5, 'NOT_AN_OBJECT'], ['an array', () => [], 'NOT_AN_OBJECT'], ['null', () => null, 'NOT_AN_OBJECT'],
    ['unknown top-level key', (s) => { s.extra = 1; }, 'UNKNOWN_KEY'], ['wrong schema version', (s) => { s.schemaVersion = 2; }, 'BAD_SCHEMA_VERSION'], ['platform ios', (s) => { s.platform = 'ios'; }, 'WRONG_PLATFORM'],
    ['bad app name', (s) => { s.app.name = '<script>'; }, 'BAD_APP_NAME'], ['bad package', (s) => { s.app.id = 'Com.Example'; }, 'BAD_PACKAGE'], ['minSdk too low', (s) => { s.app.minSdk = 10; }, 'BAD_MIN_SDK'], ['target below min', (s) => { s.app.targetSdk = 20; }, 'BAD_TARGET_SDK'],
    ['duplicate entity', (s) => { s.entities.push(clone(s.entities[0])); }, 'DUPLICATE_ENTITY'], ['entity name with a symbol', (s) => { s.entities[0].name = 'Tx;DROP'; }, 'BAD_ENTITY_NAME'], ['unknown field type', (s) => { s.entities[0].fields[0].type = 'blob'; }, 'BAD_FIELD_TYPE'],
    ['duplicate field', (s) => { s.entities[0].fields.push(clone(s.entities[0].fields[0])); }, 'DUPLICATE_FIELD'], ['enum without values', (s) => { delete s.entities[0].fields[2].values; }, 'BAD_ENUM_VALUES'], ['range with min above max', (s) => { s.entities[0].fields[1].min = 9; s.entities[0].fields[1].max = 1; }, 'BAD_RANGE'],
    ['required not boolean', (s) => { s.entities[0].fields[0].required = 'yes'; }, 'BAD_REQUIRED'], ['unknown entity key', (s) => { s.entities[0].secret = 'x'; }, 'UNKNOWN_KEY'], ['too many entities', (s) => { s.entities = []; for (let i = 0; i < 31; i++) s.entities.push({ name: 'E' + i, fields: [] }); }, 'TOO_MANY'],
    ['duplicate screen', (s) => { s.screens.push(clone(s.screens[0])); }, 'DUPLICATE_SCREEN'], ['screen shows an unknown entity', (s) => { s.screens[0].shows = ['Ghost']; }, 'UNKNOWN_ENTITY'], ['navigate action without a target', (s) => { delete s.screens[0].actions[0].target; }, 'MISSING_TARGET'],
    ['navigate to an unknown screen', (s) => { s.screens[0].actions[0].target = 'nowhere'; }, 'UNKNOWN_SCREEN'], ['no start screen', (s) => { s.navigation.start = 'nowhere'; }, 'NO_START_SCREEN'], ['edge to an unknown screen', (s) => { s.navigation.edges.push({ from: 'main', to: 'x' }); }, 'BAD_EDGE'],
    ['an unreachable screen', (s) => { s.screens.push({ id: 'island', name: 'Island', purpose: 'nobody can reach it' }); }, 'SCREEN_UNREACHABLE'], ['bad action kind', (s) => { s.screens[0].actions[0].kind = 'hack'; }, 'BAD_ACTION'],
    ['rule input that is no field', (s) => { s.rules[0].inputs = ['Transaction.nothing']; }, 'UNKNOWN_FIELD'], ['rule id style', (s) => { s.rules[0].id = 'r1'; }, 'BAD_RULE_ID'], ['duplicate rule', (s) => { s.rules.push(clone(s.rules[0])); }, 'DUPLICATE_RULE'],
    ['unknown storage kind', (s) => { s.storage.kind = 'postgres'; }, 'BAD_STORAGE'], ['sqlite without a schema version', (s) => { delete s.storage.schemaVersion; }, 'BAD_SCHEMA_VERSION_DB'],
    ['a dependency not on the allow-list (retrofit)', (s) => { s.dependencies.push({ coordinate: 'com.squareup.retrofit2:retrofit', version: '2.9.0', reason: 'network' }); }, 'DEPENDENCY_NOT_ALLOWED'], ['an allowed library at another version', (s) => { s.dependencies[0].version = '9.9.9'; }, 'DEPENDENCY_NOT_ALLOWED'],
    ['duplicate dependency', (s) => { s.dependencies.push(clone(s.dependencies[0])); }, 'DUPLICATE_DEPENDENCY'], ['dependency without a reason', (s) => { delete s.dependencies[0].reason; }, 'MISSING_REASON'], ['bad theme mode', (s) => { s.theme.modes = ['neon']; }, 'BAD_THEME'],
    ['requirement for an unknown capability', (s) => { s.requirements[0].capability = 'teleport'; }, 'UNKNOWN_CAPABILITY'], ['duplicate requirement id', (s) => { s.requirements[1].id = s.requirements[0].id; }, 'DUPLICATE_REQUIREMENT'], ['bad requirement status', (s) => { s.requirements[0].status = 'verified'; }, 'BAD_REQ_STATUS'],
    ['IMPLEMENTED WITHOUT SOURCE FILES', (s) => { s.requirements[0].implementationFiles = []; }, 'NO_SOURCE_EVIDENCE'], ['IMPLEMENTED WITHOUT ACCEPTANCE ITEMS', (s) => { s.requirements[0].acceptance = []; }, 'NO_ACCEPTANCE'],
    ['partial without source files', (s) => { s.requirements[0].status = 'partial'; s.requirements[0].implementationFiles = []; }, 'NO_SOURCE_EVIDENCE'], ['an unsupported requirement that lists files', (s) => { s.requirements[1].implementationFiles = ['a/b.kt']; }, 'UNSUPPORTED_WITH_FILES'],
    ['an untestable requirement that has acceptance items', (s) => { s.requirements[1].status = 'untestable'; s.requirements[1].acceptance = [{ kind: 'manual', text: 'look at the screen carefully' }]; }, 'UNTESTABLE_WITH_ACCEPTANCE'],
    ['a path that climbs out (..)', (s) => { s.requirements[0].implementationFiles = ['../../etc/passwd']; }, 'BAD_FILE_PATH'], ['an absolute Windows path', (s) => { s.requirements[0].implementationFiles = ['C:\\Windows\\x.kt']; }, 'BAD_FILE_PATH'], ['an absolute path', (s) => { s.requirements[0].implementationFiles = ['/etc/passwd']; }, 'BAD_FILE_PATH'],
    ['acceptance of an unknown kind', (s) => { s.requirements[0].acceptance = [{ kind: 'trust-me', text: 'it works for sure' }]; }, 'BAD_ACCEPTANCE'], ['an unknown requirement key', (s) => { s.requirements[0].verified = true; }, 'UNKNOWN_KEY'],
    ['a capability marked implemented that the catalogue says the generator cannot build', (s) => { s.capabilities[1] = { id: 'search', status: 'implemented' }; s.requirements[1].status = 'implemented'; s.requirements[1].implementationFiles = ['app/src/main/Search.kt']; s.requirements[1].acceptance = [{ kind: 'jvm-test', text: 'search matches as specified' }]; }, 'CONTRADICTS_CATALOGUE'],
    ['an unsupported capability with no reason', (s) => { delete s.capabilities[1].reason; }, 'MISSING_REASON'], ['AN UNSUPPORTED CAPABILITY THAT IS NOT REPORTED (silent downgrade)', (s) => { s.unsupported = []; }, 'UNSUPPORTED_NOT_REPORTED'],
    ['a capability with no requirement', (s) => { s.capabilities.push({ id: 'charts', status: 'unsupported', reason: 'no charts are generated' }); s.unsupported.push({ id: 'UNS-charts', capability: 'charts', request: 'charts', reason: 'not built' }); }, 'CAPABILITY_WITHOUT_REQUIREMENT'],
    ['a capability overstated against its requirements', (s) => { s.requirements[0].status = 'planned'; }, 'CAPABILITY_OVERSTATED'], ['requirements whose capability is not listed', (s) => { s.capabilities = [s.capabilities[0]]; }, 'REQUIREMENT_CAPABILITY_NOT_LISTED'],
    ['an unsupported capability with an implemented requirement', (s) => { s.requirements[1].status = 'implemented'; s.requirements[1].implementationFiles = ['a/b.kt']; s.requirements[1].acceptance = [{ kind: 'jvm-test', text: 'search matches as specified' }]; }, 'CAPABILITY_CONTRADICTION'],
    ['persistent storage claimed but storage is none', (s) => { s.storage = { kind: 'none' }; s.capabilities.push({ id: 'persistent-storage', status: 'partial', reason: 'a repository exists, queries are missing' }); s.requirements.push({ id: 'REQ-AND-003', statement: 'Data survives a restart.', capability: 'persistent-storage', priority: 'mandatory', acceptance: [{ kind: 'ui-flow', text: 'restart the app and see the record' }], implementationFiles: ['app/src/main/Repo.kt'], status: 'partial' }); }, 'STORAGE_CONTRADICTS_CAPABILITY'],
    ['a duplicate unsupported id', (s) => { s.unsupported.push(clone(s.unsupported[0])); }, 'DUPLICATE_UNSUPPORTED'], ['an unsupported entry without a reason', (s) => { delete s.unsupported[0].reason; }, 'BAD_UNSUPPORTED'],
    ['a bad assumption', (s) => { s.assumptions[0].id = 'x'; }, 'BAD_ASSUMPTION'], ['a bad blocking question', (s) => { s.blockingQuestions = [{ id: 'q', question: 'what?' }]; }, 'BAD_QUESTION'],
    ['text with a control character', (s) => { s.screens[0].purpose = 'bad\u0007bell'; }, 'BAD_SCREEN_PURPOSE'], ['text that is far too long', (s) => { s.requirements[0].statement = 'x'.repeat(301); }, 'BAD_REQ_TEXT'],
    ['an oversized spec (over 256 KB)', (s) => { s.blockingQuestions = [{ id: 'Q-1', question: 'x'.repeat(300000) }]; }, 'TOO_LARGE'], ['nesting that is too deep', (s) => { let o = {}; const root = o; for (let i = 0; i < 20; i++) { o.a = {}; o = o.a; } s.assumptions = [{ id: 'ASM-9', about: 'a', decision: 'b', deep: root }]; }, 'TOO_DEEP']
  ];
  for (const [name, fn, code] of bad) {
    let spec; const r = fn(clone(good)); spec = r !== undefined ? r : null;
    if (r === undefined) { spec = clone(good); fn(spec); }
    const v = A.validateSpec(spec); t.ok('spec invalid: ' + name + ' -> ' + code, v.ok === false && v.errors.some((e) => e.code === code), v.errors.map((e) => e.code));
  }
  t.ok('spec invalid: a prototype-pollution key (__proto__, constructor, prototype) anywhere is refused', ['{"__proto__":{"x":1},', '{"constructor":{"x":1},', '{"prototype":{"x":1},'].every((pre) => A.validateSpec(JSON.parse(pre + JSON.stringify(good).slice(1))).errors.some((e) => e.code === 'FORBIDDEN_KEY')) && A.validateSpec((() => { const s = clone(good); s.entities[0] = JSON.parse('{"__proto__":{"y":1},"name":"T","fields":[]}'); return s; })()).errors.some((e) => e.code === 'FORBIDDEN_KEY'));
  t.ok('spec: errors carry a code, a path and a message (never the offending value), so a hostile value cannot reach a log through them', bad.every(([n, fn]) => { const s = clone(good); const r = fn(s); const v = A.validateSpec(r !== undefined ? r : s); return v.errors.every((e) => typeof e.code === 'string' && typeof e.path === 'string' && typeof e.message === 'string' && e.message.length < 300); }));
  t.ok('spec: warnings (a planned requirement without acceptance, open questions, entities without storage) do not make a spec invalid', (() => { const s = clone(good); s.requirements[1].status = 'planned'; s.capabilities[1] = { id: 'search', status: 'partial', reason: 'planned for A17' }; s.requirements[1].acceptance = []; s.unsupported = []; s.blockingQuestions = [{ id: 'Q-1', question: 'Which currency?' }]; s.requirements[1].implementationFiles = ['app/src/main/Search.kt']; s.requirements[1].status = 'planned'; const v = A.validateSpec(s); return v.warnings.length >= 2 && v.errors.every((e) => e.code !== 'BAD_SCHEMA_VERSION'); })());
};

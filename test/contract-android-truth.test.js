'use strict';
/* A16 (generator trial defect): an Android request must be typed, stored and judged as an ANDROID app, must not become a web app with Postgres / REST / an invented entity, and must list every
 * requested capability the Android generator cannot build as `unsupported` instead of calling the request fully buildable. Runs the app's own rule-based contract (no model, no network, no build). */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load() {
  const win = {
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    setTimeout, clearTimeout,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {},
    document: { createElement: () => ({ style: {}, appendChild() {} }), body: { appendChild() {} }, readyState: 'complete', addEventListener() {} },
    fetch: async () => { throw new Error('network blocked'); }
  };
  win.window = win;
  const ctx = vm.createContext(win);
  for (const f of ['vendor/acorn.js', 'engine.js', 'engine.contract.js', 'engine.mobile.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'dist', f), 'utf8'), ctx, { filename: f });
  }
  win.Engine.Proj.create('android-truth', 'saas-dashboard');
  return win;
}

const EXPENSE = 'Create a native Android personal expense tracker with a modern dashboard, income and expense registration, transaction categories, transaction editing and deletion, persistent local storage, monthly financial summaries, search, filtering and a dark/light theme.';
const WANT = ['dashboard', 'amounts-and-dates', 'categories', 'edit-delete', 'persistent-storage', 'summaries', 'search', 'filtering', 'theme-dark-light'];

module.exports = async function (t) {
  const win = load(); const E = win.Engine;
  const derive = (p) => E.Contract.deriveFromPrompt(p, { useLLM: false });
  const c = await derive(EXPENSE);

  t.ok('android: the contract target is android and the product is an android_application (not a web_application)', c.target === 'android' && c.product.type === 'android_application' && c.product.platform === 'android');
  t.ok('android: storage is device-local, not Postgres, and the stack says Kotlin / Android views, no backend and no API', c.storage.choice === 'device-local' && c.supportedStack.platform === 'android' && c.supportedStack.language === 'kotlin' && c.supportedStack.backend === 'none' && c.supportedStack.api === null && c.supportedStack.database === 'device-local');
  t.ok('android: the web assumptions (vanilla HTML/CSS/JS, Docker + Compose) are gone', !(c.assumptions || []).some((a) => a.about === 'frontend' || a.about === 'deployment' || /vanilla/i.test(a.decision)) && (c.assumptions || []).some((a) => /android/i.test(a.decision)));
  t.ok('android: no invented entity ("native"), and the real one (expense) is kept', (c.entities || []).every((e) => e.name !== 'native') && (c.entities || []).some((e) => e.name === 'expense'));
  t.ok('android: the web-only requirements (REST API CRUD, database schema with migrations) are removed', !(c.requirements || []).some((r) => /REST API|migrations/i.test(r.statement || '')) && c.androidCoverage.droppedWebRequirements.length >= 2);
  t.ok('android: all nine requested capabilities are detected (dashboard, amounts and dates, categories, edit/delete, persistence, summaries, search, filtering, theme)', WANT.every((id) => c.androidCoverage.requestedCapabilities.indexOf(id) >= 0) && c.androidCoverage.requestedCapabilities.length === 9);
  t.ok('android: the generator builds NONE of them today, so every one is listed as unsupported with a reason (nothing silently replaced), and the completeness says generic skeleton only', WANT.every((id) => (c.unsupported || []).some((u) => u.id === 'UNS-AND-' + id && /not build|NOT silently/i.test(u.reason))) && c.androidCoverage.completeness === 'generic-skeleton-only' && c.androidCoverage.supportedByGenerator.length === 0);
  t.ok('android: each capability has a requirement that says unsupported, with EMPTY implementationFiles (no implemented claim without source evidence), in the same shape as other requirements', WANT.every((id) => { const r = (c.requirements || []).find((x) => x.capability === id); return r && r.status === 'unsupported' && r.generatorSupport === 'unsupported' && Array.isArray(r.implementationFiles) && r.implementationFiles.length === 0 && typeof r.statement === 'string' && r.category === 'functional'; }));
  t.ok('android: totals count the unsupported items and the verdict note says buildable as a skeleton only (the verdict stays "buildable" as the engine defines it for partial scope)', c.totals.unsupported === 9 && c.verdict === 'buildable' && /skeleton only: 9/.test(c.verdictNote) && c.scope.excluded.length >= 9);

  // the contract and the generator agree: what the contract says is built is in the source, what it says is unsupported is not
  const gen = E.Mobile.generate({ prompt: EXPENSE, name: 'Expense Tracker', entities: c.entities }); const files = Array.isArray(gen) ? gen : Object.keys(gen).map((p) => ({ path: p, content: gen[p] })); const src = files.filter((f) => !/AndroidManifest/.test(f.path)).map((f) => f.path + '\n' + f.content).join('\n');
  t.ok('traceability check: the generated source really has none of the capabilities the contract lists as unsupported (no SQLite, SharedPreferences, delete, search, filter, theme, category, summary code or night resources)', !/SQLiteOpenHelper|SharedPreferences|DataStore|setOnItemLongClick|remove\(|filter\(|SearchView|AppCompatDelegate|values-night|summary|categor|Month/i.test(src) && !files.some((f) => /values-night/.test(f.path)));
  t.ok('traceability check: the generated source does contain what the generator DOES build (an in-memory list with an add button and a unit test)', /mutableListOf/.test(src) && /setOnClickListener/.test(src) && files.some((f) => /ItemsTest\.kt/.test(f.path)));

  // other requests
  const calc = await derive('Create a native Android calculator app with a history of calculations and a dark theme.');
  t.ok('android: a different Android prompt gets its own honest list (history is not a known capability here, dark theme is detected and unsupported)', calc.target === 'android' && calc.product.type === 'android_application' && calc.androidCoverage.unsupportedByGenerator.indexOf('theme-dark-light') >= 0 && calc.storage.choice === 'device-local');
  const auth = await derive('Create a native Android app with login, a REST API backend, push notifications and charts.');
  t.ok('android: login, backend/API, notifications and charts are recognised and listed as unsupported, and the stack records that a backend and auth were requested but are not provided', ['authentication', 'backend-api', 'notifications', 'charts'].every((id) => auth.androidCoverage.unsupportedByGenerator.indexOf(id) >= 0) && auth.supportedStack.requestedBackend === true && auth.supportedStack.requestedAuth === true && auth.supportedStack.backend === 'none');
  const none = await derive('Create a native Android app.');
  t.ok('android: a bare request lists no unsupported capability and says so (no-capabilities-detected), still typed as Android', none.target === 'android' && none.product.type === 'android_application' && none.androidCoverage.completeness === 'no-capabilities-detected' && (none.unsupported || []).filter((u) => /^UNS-AND/.test(u.id)).length === 0);

  // web requests are not touched
  const web = await derive('build a todo list app with projects, due dates, and comments');
  t.ok('web: a web request is unchanged by this step (no Android coverage object, web product type, a database choice)', web.androidCoverage === undefined && web.product.type !== 'android_application' && (web.target || 'web') === 'web' && !!web.storage && web.storage.choice !== 'device-local');
};

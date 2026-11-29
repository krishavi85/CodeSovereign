'use strict';
/* A3: the "Android toolchain" Settings card: pure rendering, what a click sends through the bridge, wiring, and "no control can approve, name a URL/checksum/folder or show a path". */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const V = require('../dist/androidtoolchain/view.js');

const ITEMS = [
  { id: 'jdk', label: 'Temurin JDK 17.0.21+9 (Windows x64)', host: 'github.com', bytes: 191117380, sha256: 'a'.repeat(64), url: 'https://github.com/x.zip', state: 'present' },
  { id: 'cmdline-tools', label: 'Android command-line tools 15859902', host: 'dl.google.com', bytes: 155655386, sha256: 'b'.repeat(64), url: 'https://dl.google.com/y.zip', state: 'missing' },
  { id: 'gradle', label: 'Gradle 8.13 (bin)', host: 'services.gradle.org', bytes: 136983045, sha256: 'c'.repeat(64), url: 'https://services.gradle.org/z.zip', state: 'missing' }
];
const PLAN = (o) => Object.assign({ ok: true, status: 'ok', items: ITEMS, licence: { accepted: false, termsUrl: 'https://developer.android.com/studio/terms' }, packages: { ids: ['platform-tools', 'platforms;android-36', 'build-tools;35.0.0'], state: 'missing', host: 'dl.google.com', estimateMb: 250 }, ready: false, blockers: ['GRADLE_UNAVAILABLE'], managed: false }, o || {});

function page(bridge) {
  const calls = []; const listeners = {};
  const win = { S: { screen: 'settings' }, __MS_TEST: true, desktop: { androidToolchain: bridge(calls) }, renderSettings: () => '<div class="card"><h3>Integrations</h3></div></div>', renderAll: () => { calls.push(['renderAll']); } };
  const doc = { addEventListener: (k, f) => { (listeners[k] = listeners[k] || []).push(f); }, getElementById: () => null, createElement: () => ({}), head: { appendChild() { } } };
  const ctx = vm.createContext({ window: win, S: win.S, document: doc, setTimeout, setInterval: () => 0, console }); win.window = win;
  vm.runInContext(read('dist/androidtoolchain/view.js'), ctx); vm.runInContext(read('dist/app.androidtoolchain.js'), ctx);
  const click = (k, id) => { const el = { getAttribute: (a) => (a === 'data-atc' ? k : a === 'data-id' ? id : null) }; (listeners.click || []).forEach((f) => f({ target: { closest: () => el } })); };
  return { win, calls, click, ctx };
}
const settle = () => new Promise((r) => setTimeout(r, 30));
const bridge = (over) => (calls) => Object.assign({
  plan: async () => { calls.push(['plan']); return PLAN(); },
  install: async (item) => { calls.push(['install', item]); return { ok: true, status: 'declined', item, outcome: 'timeout' }; },
  licencePrepare: async () => { calls.push(['licencePrepare']); return { ok: true, status: 'prepared', text: 'License android-sdk-license:\n<b>terms</b>', sha256: 'd'.repeat(64), licences: ['android-sdk-license'] }; },
  packagesInstall: async () => { calls.push(['packagesInstall']); return { ok: true, status: 'declined' }; },
  remove: async () => { calls.push(['remove']); return { ok: true, status: 'declined' }; },
  adopt: async () => { calls.push(['adopt']); return { ok: true, status: 'blocked', code: 'NOTHING_TO_ADOPT' }; }
}, over || {});

module.exports = async (t) => {
  // ---- pure rendering ----
  const h = V.cardHtml({ plan: PLAN(), loaded: true });
  t.ok('card: lists the three items with size and host, and offers a download button only for the ones that are missing', /Temurin JDK/.test(h) && /dl\.google\.com/.test(h) && (h.match(/data-atc="install"/g) || []).length === 2 && !/data-atc="install" data-id="jdk"/.test(h));
  t.ok('card: says what a build is (five stages) and that it is NOT isolated and only shows that the app installs and starts', /Toolchain check[\s\S]*Dependencies[\s\S]*Build[\s\S]*Unit tests[\s\S]*APK check/.test(h) && /NOT isolated/.test(h) && /only shows that the app installs and starts/.test(h));
  t.ok('card: licence not accepted is shown as such and "accepting is your own decision in a second native window"', /licence not accepted/.test(h) && /your own decision in a second native window/.test(h) && /never accepts it for you/.test(h));
  t.ok('card: no approve/accept control, no URL or checksum field, no path: the only controls are the six data-atc actions', !/data-atc="(approve|accept|yes|force)/.test(h) && !/<input|<textarea|<select/i.test(h) && !/https?:\/\//.test(h) && !/[A-Za-z]:\\|\\Users\\|AppData|LOCALAPPDATA/i.test(h) && !/a{64}|b{64}/.test(h)
    && (h.match(/data-atc="([a-z]+)"/g) || []).every((x) => /install|licence|packages|remove|adopt|refresh|emulator|build|buildrun|cancelbuild|prepcache/.test(x)));
  { const pe = PLAN({ emulator: { ids: ['emulator', 'img'], state: 'missing', estimateMb: 1500 }, packages: { ids: ['a'], state: 'present' } }); const he = V.cardHtml({ plan: pe });
    t.ok('card: the emulator box shows the large size and offers "Install emulator and system image..." only when the build packages are there', /about 1500 MB/.test(he) && /data-atc="emulator"(?![^>]*disabled)/.test(he) && /data-atc="emulator"[^>]*disabled/.test(V.cardHtml({ plan: PLAN({ emulator: pe.emulator }) })) && /never changes Windows features/.test(he) && !/data-atc="emulator"/.test(V.cardHtml({ plan: PLAN({ emulator: { ids: ['e'], state: 'present', estimateMb: 1 } }) }))); }
  const busy = V.cardHtml({ plan: PLAN(), busy: true }); t.ok('card: while a step waits for the native window every button is disabled', (busy.match(/<button/g) || []).length > 0 && (busy.match(/<button/g) || []).length === (busy.match(/<button[^>]*disabled/g) || []).length);
  const evil = V.cardHtml({ plan: PLAN({ items: [{ id: 'x"><img src=x onerror=alert(1)>', label: '<script>alert(1)</script>', host: '"><b>', bytes: 1, state: '<i>' }], blockers: ['<b>x</b>'] }), error: '<script>e</script>', notice: '<u>n</u>', licence: { text: '<script>l</script>', sha256: '<i>' } });
  t.ok('card: everything that came from the main process is escaped (labels, hosts, states, blockers, errors, notices, the licence text)', !/<script|<img|<b>|<i>|<u>/.test(evil.replace(/<\/?(h3|p|b|button|span|table|thead|tbody|tr|td|th|div|pre|br)\b[^>]*>/g, '')) && /&lt;script&gt;l/.test(evil));
  t.ok('card: the licence text and the first 16 characters of its SHA-256 are shown after "Read the SDK licence", with the install button appearing only then', !/data-atc="packages"/.test(h) && /data-atc="packages"/.test(V.cardHtml({ plan: PLAN(), licence: { text: 'T', sha256: 'd'.repeat(64) } })) && /SHA-256 d{16}\.\.\./.test(V.cardHtml({ plan: PLAN(), licence: { text: 'T', sha256: 'd'.repeat(64) } })));
  t.ok('card: a computer the pinned downloads do not fit gets a plain sentence and no buttons', !/<button/.test(V.cardHtml({ plan: { ok: true, status: 'unsupported_host' } })) && /not supported/.test(V.cardHtml({ plan: { ok: true, status: 'unsupported_host' } })));
  t.ok('card: without the bridge it says so instead of showing controls', !/<button/.test(V.cardHtml({ plan: null, loaded: true })) && /not available/.test(V.cardHtml({ plan: null, loaded: true })));
  const sh = V.stagesHtml([{ id: 'toolchain', status: 'passed' }, { id: 'dependencyResolution', status: 'failed', code: 'GRADLE_DEPENDENCIES_UNAVAILABLE' }, { id: 'build', status: 'skipped' }]);
  t.ok('stages: five rows in order; a failed stage shows its reason code; missing ones are pending; the "NOT isolated" label is always there', (sh.match(/<li/g) || []).length === 5 && /failed[\s\S]*GRADLE_DEPENDENCIES_UNAVAILABLE/.test(sh) && /APK check[\s\S]*pending/.test(sh) && /NOT isolated/.test(sh) && !/verified/i.test(sh));

  // ---- the page glue ----
  { const p = page(bridge()); await settle(); p.win.renderAll();                       // opening Settings reads the plan once
    await settle(); t.ok('glue: opening Settings reads the plan (one call) and the card is part of the Settings screen before "Integrations"', p.calls.filter((c) => c[0] === 'plan').length === 1 && /id="atcCard"/.test(p.win.renderSettings()) && p.win.renderSettings().indexOf('atcCard') < p.win.renderSettings().indexOf('Integrations'));
    p.click('install', 'gradle'); await settle();
    t.ok('glue: "Download and install" sends ONLY the item name, nothing else', JSON.stringify(p.calls.filter((c) => c[0] === 'install')) === '[["install","gradle"]]');
    t.ok('glue: a declined approval is shown as "Not approved: nothing was changed." with the outcome', /Not approved: nothing was changed\./.test(p.win.renderSettings()) && /\[timeout\]/.test(p.win.renderSettings()));
    p.click('licence'); await settle(); t.ok('glue: reading the licence shows its text (escaped) and then offers the install button', /&lt;b&gt;terms&lt;\/b&gt;/.test(p.win.renderSettings()) && /data-atc="packages"/.test(p.win.renderSettings()));
    p.click('packages'); await settle(); t.ok('glue: "Install SDK packages" sends no arguments (the licence is re-read and approved in the native window)', JSON.stringify(p.calls.filter((c) => c[0] === 'packagesInstall')) === '[["packagesInstall"]]');
    t.ok('glue: after another step the shown licence text is dropped (a stale text can not be mistaken for the one that was approved)', !/terms/.test(p.win.renderSettings()));
    p.click('remove'); await settle(); p.click('adopt'); await settle();
    t.ok('glue: remove and adopt send no arguments', JSON.stringify(p.calls.filter((c) => c[0] === 'remove' || c[0] === 'adopt')) === '[["remove"],["adopt"]]');
    t.ok('glue: a blocked result shows its reason code', /NOTHING_TO_ADOPT/.test(p.win.renderSettings())); }
  { const p = page(bridge({ plan: async () => ({ ok: false, code: 'ERROR', error: 'disk said no' }) })); await settle(); p.win.renderAll(); await settle();
    t.ok('glue: a failing plan shows the error, not an empty card', /ERROR: disk said no/.test(p.win.renderSettings())); }
  { const p = page((calls) => bridge({ install: (item) => { calls.push(['install', item]); return new Promise(() => { }); } })(calls)); await settle(); p.win.renderAll(); await settle(); p.click('install', 'gradle'); await settle(); const n = p.calls.filter((c) => c[0] === 'install').length; p.click('install', 'jdk'); p.click('remove'); await settle();
    t.ok('glue: while one step is waiting a second click is ignored (one step at a time)', n === 1 && p.calls.filter((c) => c[0] === 'install').length === 1 && p.calls.filter((c) => c[0] === 'remove').length === 0); }
  { const win = { S: {}, desktop: {}, renderSettings: () => 'X', renderAll: () => { } }; const ctx = vm.createContext({ window: win, S: win.S, document: { addEventListener() { }, getElementById: () => null, createElement: () => ({}), head: { appendChild() { } } }, setTimeout, setInterval: () => 0, console }); win.window = win;
    vm.runInContext(read('dist/androidtoolchain/view.js'), ctx); vm.runInContext(read('dist/app.androidtoolchain.js'), ctx); t.ok('glue: without the bridge Settings is exactly what it was', win.renderSettings() === 'X'); }

  // ---- wiring and static guards ----
  const idx = read('dist/index.html'); const pos = (s) => idx.indexOf(s);
  t.ok('index.html loads the view before its glue, after app.dualbrain.js', pos('androidtoolchain/view.js') > pos('app.dualbrain.js') && pos('app.androidtoolchain.js') > pos('androidtoolchain/view.js') && pos('app.androidtoolchain.js') > 0);
  const glue = read('dist/app.androidtoolchain.js') + read('dist/androidtoolchain/view.js');
  t.ok('guards: no fetch, XHR, eval, Function, innerHTML or window.open in the card, and it calls only the six bridge methods', !/\bfetch\s*\(|XMLHttpRequest|\beval\s*\(|new Function|innerHTML|window\.open|ipcRenderer|require\(/.test(glue) && (glue.match(/\ba\.(plan|install|licencePrepare|packagesInstall|remove|adopt)\(/g) || []).length === 7);
};

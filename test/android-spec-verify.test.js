'use strict';
/* A16 milestone 4: the project verifier with requirement-to-source traceability (engine.androidspec.verify.js) and its host wrapper (spec-verify.js).
 * It READS text and checks claims; nothing is built, run or installed. Results are never called "verified": evidenced / claim-without-evidence / declared-unsupported / planned. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const APP = path.join(__dirname, '..');
const DIST = path.join(APP, 'dist');
const sv = require(path.join(APP, 'electron', 'lib', 'android-build', 'spec-verify'));

function loadEngine(files) {
  const win = { console: { log() {}, info() {}, warn() {}, error() {}, debug() {} }, setTimeout, clearTimeout, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, addEventListener() {},
    document: { createElement: () => ({ style: {}, appendChild() {} }), body: { appendChild() {} }, readyState: 'complete', addEventListener() {} }, fetch: async () => { throw new Error('network blocked'); } };
  win.window = win; const ctx = vm.createContext(win);
  for (const f of files) vm.runInContext(fs.readFileSync(path.join(DIST, f), 'utf8'), ctx, { filename: f });
  return win.Engine;
}
const EXPENSE = 'Create a native Android personal expense tracker with a modern dashboard, income and expense registration, transaction categories, transaction editing and deletion, persistent local storage, monthly financial summaries, search, filtering and a dark/light theme.';
const plain = (o) => JSON.parse(JSON.stringify(o));

module.exports = async function (t) {
  const E = loadEngine(['engine.js', 'engine.androidspec.js', 'engine.androidspec.build.js', 'engine.androidspec.verify.js', 'engine.mobile.js']); const A = E.AndroidSpec;
  const gen = E.Mobile.generate({ prompt: EXPENSE, name: 'Expense Tracker', entities: [{ name: 'expense' }] });
  const genFiles = (Array.isArray(gen) ? gen : Object.keys(gen).map((p) => ({ path: p, content: gen[p] }))).map((f) => ({ path: f.path, content: String(f.content) }));
  const spec = plain(A.buildSpec(EXPENSE).spec);
  const codes = (r) => r.errors.map((e) => e.code);

  // ---------------------------------------------------------------- today's generator output ----------------------------------------------------------------
  { const r = A.verifyProject(spec, genFiles);
    t.ok('generator output: the rule-based generator\'s own project passes every static check (dependencies, repositories, Gradle structure, manifest, resources, APIs) against a spec that makes no claims', r.ok === true && r.errors.length === 0, r.errors);
    t.ok('generator output: all nine requested capabilities are reported as declared-unsupported, none evidenced', r.summary.declaredUnsupported === 9 && r.summary.evidenced === 0 && r.summary.claimWithoutEvidence === 0 && r.requirements.every((q) => q.result === 'declared-unsupported'));
    t.ok('generator output: nothing in the source contradicts the spec (no code for a capability the spec declares unsupported)', r.summary.undeclaredCapabilities === 0 && r.warnings.length === 0); }
  { const claim = plain(A.buildSpec(EXPENSE, { generatedFiles: genFiles.map((f) => f.path) }).spec); const r = A.verifyProject(claim, genFiles); const base = r.requirements.find((q) => q.capability === 'item-list');
    t.ok('traceability: a spec that CLAIMS the baseline list screen as implemented fails today, because the generated source carries no requirement marker (MARKER_MISSING for each named file)', r.ok === false && base.claimed === 'implemented' && base.result === 'claim-without-evidence' && codes(r).filter((c) => c === 'MARKER_MISSING').length >= 3 && base.evidence.files.length === 0);
    t.ok('traceability: the same claim also fails for its jvm-test acceptance item (no test file carries the marker)', codes(r).indexOf('ACCEPTANCE_TEST_MISSING') >= 0);
    // what the generator would have to emit: markers in the implementing files and in a test
    const marked = genFiles.map((f) => { let c = f.content; if (/MainActivity\.kt$/.test(f.path) || /Items\.kt$/.test(f.path)) c += '\n// REQ-AND-001\n'; if (/activity_main\.xml$/.test(f.path)) c += '\n<!-- REQ-AND-001 -->\n'; if (/ItemsTest\.kt$/.test(f.path)) c += '\n// REQ-AND-001\n'; return { path: f.path, content: c }; });
    const r2 = A.verifyProject(claim, marked); const b2 = r2.requirements.find((q) => q.capability === 'item-list');
    t.ok('traceability: once the implementing files and a test carry the marker, the claim is evidenced and the project passes (what the A17 generator must emit)', r2.ok === true && b2.result === 'evidenced' && b2.evidence.files.length === 3 && b2.evidence.tests.length === 1 && r2.summary.evidenced === 1, r2.errors);
    t.ok('traceability: the marker must be the REQUIREMENT\'S OWN id (a file with another requirement\'s marker is not evidence)', (() => { const wrong = marked.map((f) => ({ path: f.path, content: f.content.split('REQ-AND-001').join('REQ-AND-002') })); const r3 = A.verifyProject(claim, wrong); return r3.ok === false && codes(r3).indexOf('MARKER_MISSING') >= 0; })());
    t.ok('traceability: a named file that is not in the project is FILE_MISSING, and a claim naming no file at all is NO_SOURCE_EVIDENCE', (() => { const c2 = plain(claim); c2.requirements.find((q) => q.capability === 'item-list').implementationFiles = ['app/src/main/Ghost.kt']; const r3 = A.verifyProject(c2, marked); return codes(r3).indexOf('FILE_MISSING') >= 0 && r3.requirements.find((q) => q.capability === 'item-list').result === 'claim-without-evidence'; })()); }
  { const marked = genFiles.map((f) => (/MainActivity\.kt$/.test(f.path) ? { path: f.path, content: f.content + '\n// REQ-AND-002\n' } : f)); const r = A.verifyProject(spec, marked);
    t.ok('traceability: source that carries the marker of a requirement the spec declares UNSUPPORTED is an error (MARKER_FOR_UNSUPPORTED) and flips that requirement to claim-without-evidence', r.ok === false && codes(r).indexOf('MARKER_FOR_UNSUPPORTED') >= 0 && r.requirements.find((q) => q.id === 'REQ-AND-002').result === 'claim-without-evidence'); }
  { const r = A.verifyProject(spec, genFiles.concat([{ path: 'app/src/main/Extra.kt', content: '// REQ-AND-777\nclass Extra\n' }])); t.ok('traceability: a marker for a requirement the spec does not have is a warning (UNKNOWN_MARKER)', r.ok === true && r.warnings.some((w) => w.code === 'UNKNOWN_MARKER')); }

  // ---------------------------------------------------------------- code the spec does not admit to ----------------------------------------------------------------
  { const extra = genFiles.concat([{ path: 'app/src/main/java/com/codesovereign/expensetracker/Db.kt', content: 'import android.database.sqlite.SQLiteOpenHelper\nclass Db : SQLiteOpenHelper(null, "x", null, 1)\n' }]); const r = A.verifyProject(spec, extra);
    t.ok('undeclared capability: SQLite code in a project whose spec says persistence is unsupported is reported (UNDECLARED_CAPABILITY), the spec must not understate the code', r.warnings.some((w) => w.code === 'UNDECLARED_CAPABILITY' && /persistent-storage/.test(w.message)) && r.summary.undeclaredCapabilities >= 1); }
  { const r = A.verifyProject(spec, genFiles.concat([{ path: 'app/src/main/res/values-night/colors.xml', content: '<resources><color name="x">#000</color></resources>' }]));
    t.ok('undeclared capability: night resources are reported for an unsupported dark theme', r.warnings.some((w) => /theme-dark-light/.test(w.message))); }

  // ---------------------------------------------------------------- the real defective model output ----------------------------------------------------------------
  const probeDir = path.join(__dirname, 'fixtures', 'android-model-probe');
  { const r = sv.verifyProjectDir(probeDir, spec); const c = r.report.errors.map((e) => e.code);
    t.ok('model fixture: the truncated qwen3.5 project fails (status failed) and nothing is evidenced', r.status === 'failed' && r.report.ok === false && r.report.summary.evidenced === 0);
    t.ok('model fixture: it finds the defects found by hand in the trial: gradlePluginPortal(), the app plugin applied at the root, no Kotlin plugin, a manifest naming a MainActivity that does not exist', ['REPOSITORY_NOT_ALLOWED', 'ROOT_APPLIES_APP_PLUGIN', 'KOTLIN_PLUGIN_MISSING', 'MANIFEST_CLASS_MISSING'].every((x) => c.indexOf(x) >= 0));
    t.ok('model fixture: it also finds a defect nobody had noticed: a colour used by a layout that is never defined (RESOURCE_COLOR_MISSING)', r.report.errors.some((e) => e.code === 'RESOURCE_COLOR_MISSING' && /background/.test(e.message)));
    t.ok('model fixture: it reports the capabilities the code contains that the spec declares unsupported (persistence, theme, typed amounts)', ['persistent-storage', 'theme-dark-light', 'amounts-and-dates'].every((id) => r.report.warnings.some((w) => w.code === 'UNDECLARED_CAPABILITY' && w.message.indexOf('"' + id + '"') >= 0)));
    t.ok('model fixture: it read 11 text files and skipped nothing it should have read; the README fixture note is text and is read too', r.read.files >= 11 && r.read.skipped.links === 0); }

  // ---------------------------------------------------------------- the individual checks, on a small clean project ----------------------------------------------------------------
  const clean = () => ({
    'settings.gradle.kts': 'pluginManagement { repositories { google(); mavenCentral() } }\ndependencyResolutionManagement { repositories { google(); mavenCentral() } }\nrootProject.name = "X"\ninclude(":app")\n',
    'build.gradle.kts': 'buildscript {\n  repositories { google(); mavenCentral() }\n  dependencies {\n    classpath("com.android.tools.build:gradle:8.13.2")\n    classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.1.21")\n  }\n}\n',
    'app/build.gradle.kts': 'plugins { id("com.android.application")\n id("org.jetbrains.kotlin.android") }\nandroid { compileSdk = 36 }\ndependencies {\n  implementation("androidx.appcompat:appcompat:1.6.1")\n  testImplementation("junit:junit:4.13.2")\n}\n',
    'app/src/main/AndroidManifest.xml': '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application android:name=".App"><activity android:name=".MainActivity"><intent-filter><action android:name="android.intent.action.MAIN"/></intent-filter></activity></application></manifest>',
    'app/src/main/java/com/x/App.kt': 'package com.x\nimport android.app.Application\nclass App : Application()\n',
    'app/src/main/java/com/x/MainActivity.kt': 'package com.x\nimport androidx.appcompat.app.AppCompatActivity\nimport android.os.Bundle\nclass MainActivity : AppCompatActivity() {\n  override fun onCreate(b: Bundle?) { super.onCreate(b); setContentView(R.layout.activity_main); findViewById<android.widget.TextView>(R.id.title) }\n}\n',
    'app/src/main/res/layout/activity_main.xml': '<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"><TextView android:id="@+id/title" android:text="@string/app_name" android:textColor="@color/ink"/></LinearLayout>',
    'app/src/main/res/values/strings.xml': '<resources><string name="app_name">X</string></resources>',
    'app/src/main/res/values/colors.xml': '<resources><color name="ink">#111111</color></resources>'
  });
  const asFiles = (m) => Object.keys(m).map((p) => ({ path: p, content: m[p] }));
  const base = A.verifyProject(spec, asFiles(clean())); t.ok('checks: the small clean project passes (the baseline for the mutations below)', base.ok === true, base.errors);
  const mutate = (name, fn, code, spc) => { const m = clean(); const extra = fn(m) || []; const r = A.verifyProject(spc || spec, asFiles(m).concat(extra)); t.ok('check: ' + name + ' -> ' + code, r.ok === false && codes(r).indexOf(code) >= 0, codes(r)); };
  mutate('a dependency that is not on the allow-list (retrofit)', (m) => { m['app/build.gradle.kts'] += 'dependencies { implementation("com.squareup.retrofit2:retrofit:2.9.0") }\n'; }, 'DEPENDENCY_NOT_ALLOWED');
  mutate('an allowed library at another version', (m) => { m['app/build.gradle.kts'] = m['app/build.gradle.kts'].replace('appcompat:1.6.1', 'appcompat:1.7.0'); }, 'DEPENDENCY_NOT_ALLOWED');
  mutate('a dependency with no version', (m) => { m['app/build.gradle.kts'] += 'dependencies { implementation("androidx.core:core-ktx") }\n'; }, 'DEPENDENCY_NOT_ALLOWED');
  mutate('kapt (annotation processing is not available offline)', (m) => { m['app/build.gradle.kts'] += 'dependencies { kapt("androidx.room:room-compiler:2.6.1") }\n'; }, 'ANNOTATION_PROCESSOR');
  mutate('an unpinned build classpath version', (m) => { m['build.gradle.kts'] = m['build.gradle.kts'].replace('8.13.2', '8.5.0'); }, 'CLASSPATH_NOT_PINNED');
  for (const [nm, snip] of [['mavenLocal()', 'mavenLocal()'], ['jcenter()', 'jcenter()'], ['a custom maven repository', 'maven { url = uri("https://example.org/m") }'], ['jitpack', 'maven("https://jitpack.io")'], ['flatDir', 'flatDir { dirs("libs") }'], ['gradlePluginPortal()', 'gradlePluginPortal()']]) mutate('repository ' + nm, (m) => { m['settings.gradle.kts'] += 'dependencyResolutionManagement { repositories { ' + snip + ' } }\n'; }, 'REPOSITORY_NOT_ALLOWED');
  t.ok('check: a repository only mentioned in a comment is NOT a violation', (() => { const m = clean(); m['settings.gradle.kts'] += '// we do not use jcenter() or mavenLocal()\n/* gradlePluginPortal() is not available offline */\n'; return A.verifyProject(spec, asFiles(m)).ok === true; })());
  mutate('signing configuration inside the project', (m) => { m['app/build.gradle.kts'] += 'android { signingConfigs { create("r") { storeFile = file("x.jks") } } }\n'; }, 'SIGNING_IN_PROJECT');
  mutate('the root build file applies the app plugin', (m) => { m['build.gradle.kts'] = 'plugins { id("com.android.application") }\n'; }, 'ROOT_APPLIES_APP_PLUGIN');
  mutate('an android { } block in the root file', (m) => { m['build.gradle.kts'] += '\nandroid {\n  compileSdk = 36\n}\n'; }, 'ROOT_APPLIES_APP_PLUGIN');
  mutate('Kotlin sources without the Kotlin plugin in the app module', (m) => { m['app/build.gradle.kts'] = m['app/build.gradle.kts'].replace('id("org.jetbrains.kotlin.android")', ''); }, 'KOTLIN_PLUGIN_MISSING');
  mutate('a manifest class that does not exist', (m) => { m['app/src/main/AndroidManifest.xml'] = m['app/src/main/AndroidManifest.xml'].replace('.MainActivity', '.Ghost'); }, 'MANIFEST_CLASS_MISSING');
  mutate('the INTERNET permission with no backend capability in the spec', (m) => { m['app/src/main/AndroidManifest.xml'] = m['app/src/main/AndroidManifest.xml'].replace('<application', '<uses-permission android:name="android.permission.INTERNET"/><application'); }, 'PERMISSION_NOT_IN_SPEC');
  mutate('a permission this builder never allows (READ_CONTACTS)', (m) => { m['app/src/main/AndroidManifest.xml'] = m['app/src/main/AndroidManifest.xml'].replace('<application', '<uses-permission android:name="android.permission.READ_CONTACTS"/><application'); }, 'PERMISSION_NOT_IN_SPEC');
  mutate('R.id used in Kotlin that no layout defines', (m) => { m['app/src/main/java/com/x/MainActivity.kt'] += 'fun f(a: android.app.Activity) { a.findViewById<android.view.View>(R.id.nothing) }\n'; }, 'RESOURCE_ID_MISSING');
  mutate('R.layout used that does not exist', (m) => { m['app/src/main/java/com/x/MainActivity.kt'] += 'fun g(a: android.app.Activity) { a.setContentView(R.layout.missing_screen) }\n'; }, 'RESOURCE_LAYOUT_MISSING');
  mutate('R.string used that is not defined', (m) => { m['app/src/main/java/com/x/MainActivity.kt'] += 'fun h(a: android.app.Activity) = a.getString(R.string.nothing_here)\n'; }, 'RESOURCE_STRING_MISSING');
  mutate('@string in a layout that is not defined', (m) => { m['app/src/main/res/layout/activity_main.xml'] = m['app/src/main/res/layout/activity_main.xml'].replace('@string/app_name', '@string/nope'); }, 'RESOURCE_STRING_MISSING');
  mutate('@color in a layout that is not defined', (m) => { m['app/src/main/res/layout/activity_main.xml'] = m['app/src/main/res/layout/activity_main.xml'].replace('@color/ink', '@color/nope'); }, 'RESOURCE_COLOR_MISSING');
  mutate('@style that is not defined', (m) => { m['app/src/main/res/layout/activity_main.xml'] = m['app/src/main/res/layout/activity_main.xml'].replace('<TextView', '<TextView style="@style/MyMissingStyle"'); }, 'RESOURCE_STYLE_MISSING');
  mutate('Runtime.exec', (m) => { m['app/src/main/java/com/x/App.kt'] += 'fun r() { Runtime.getRuntime().exec("sh") }\n'; }, 'FORBIDDEN_API');
  mutate('ProcessBuilder', (m) => { m['app/src/main/java/com/x/App.kt'] += 'fun r() { ProcessBuilder("sh").start() }\n'; }, 'FORBIDDEN_API');
  mutate('dynamic code loading', (m) => { m['app/src/main/java/com/x/App.kt'] += 'fun r() { Class.forName("x") }\n'; }, 'FORBIDDEN_API');
  mutate('a network API with no backend capability in the spec', (m) => { m['app/src/main/java/com/x/App.kt'] += 'fun r() { java.net.URL("http://x").openConnection() }\n'; }, 'FORBIDDEN_API');
  mutate('a private key header in a resource file', (m) => { m['app/src/main/res/values/keys.xml'] = '<resources><string name="k">-----BEGIN RSA PRIVATE KEY-----</string></resources>'; }, 'SECRET_IN_SOURCE');
  mutate('an access-key pattern in source', (m) => { m['app/src/main/java/com/x/App.kt'] += 'val k = "AKIAABCDEFGHIJKLMNOP"\n'; }, 'SECRET_IN_SOURCE');
  t.ok('check: a forbidden API written only in a comment or a string-free comment block is NOT reported', (() => { const m = clean(); m['app/src/main/java/com/x/App.kt'] += '// Runtime.getRuntime().exec(sh) would be bad\n/* ProcessBuilder too */\n'; return A.verifyProject(spec, asFiles(m)).ok === true; })());
  t.ok('check: the framework\'s android.R.layout and android.R.id are not mistaken for the project\'s resources', (() => { const m = clean(); m['app/src/main/java/com/x/App.kt'] += 'fun q(c: android.content.Context) = android.widget.ArrayAdapter<String>(c, android.R.layout.simple_list_item_1)\nval i = android.R.id.content\n'; return A.verifyProject(spec, asFiles(m)).ok === true; })());

  // a permission is legitimate only when the spec provides the capability it belongs to
  { const camSpec = plain(A.buildSpec('Create a native Android app with camera photos.').spec); const m = clean(); m['app/src/main/AndroidManifest.xml'] = m['app/src/main/AndroidManifest.xml'].replace('<application', '<uses-permission android:name="android.permission.CAMERA"/><application');
    const refused = A.verifyProject(camSpec, asFiles(m)); const provided = plain(camSpec); provided.capabilities.find((c) => c.id === 'media-device').status = 'partial'; provided.unsupported = []; const allowed = A.verifyProject(provided, asFiles(m));
    t.ok('check: CAMERA is refused while the spec says media-device is unsupported, and allowed once the spec lists media-device as partial or implemented', camSpec.capabilities.some((c) => c.id === 'media-device') && codes(refused).indexOf('PERMISSION_NOT_IN_SPEC') >= 0 && codes(allowed).indexOf('PERMISSION_NOT_IN_SPEC') < 0, { refused: codes(refused), allowed: codes(allowed) }); }

  // ---------------------------------------------------------------- bad input ----------------------------------------------------------------
  t.ok('input: an invalid spec is refused (SPEC_INVALID) before any file is looked at', (() => { const r = A.verifyProject({ schemaVersion: 1 }, asFiles(clean())); return r.ok === false && r.errors[0].code === 'SPEC_INVALID' && r.requirements.length === 0; })());
  t.ok('input: files must be a list within the limit, and each needs a path and text content', A.verifyProject(spec, 'x').errors[0].code === 'FILES_INVALID' && A.verifyProject(spec, new Array(601).fill({ path: 'a.kt', content: '' })).errors[0].code === 'FILES_INVALID' && codes(A.verifyProject(spec, [{ path: 5, content: 'x' }, null, { path: 'a.kt' }])).filter((c) => c === 'FILES_INVALID').length === 3);
  t.ok('input: unsafe paths (climbing, drive letters, double slashes, spaces, NUL) are refused and never read; a leading slash (the generator\'s style) is normalised, not refused', ['../x.kt', 'C:/x.kt', 'a//b.kt', 'a b.kt', 'a/../b.kt', 'a/b\u0000.kt'].every((p) => codes(A.verifyProject(spec, [{ path: p, content: 'class X' }])).indexOf('FILE_PATH_UNSAFE') >= 0) && A.verifyProject(spec, [{ path: '.gitignore', content: 'build/' }]).errors.length === 0 && A.verifyProject(spec, [{ path: '/app/notes.md', content: 'x' }]).errors.length === 0);
  t.ok('input: a duplicated path, an oversized file and an oversized project are refused', codes(A.verifyProject(spec, [{ path: 'a.kt', content: 'x' }, { path: 'a.kt', content: 'y' }])).indexOf('DUPLICATE_FILE') >= 0 && codes(A.verifyProject(spec, [{ path: 'a.kt', content: 'x'.repeat(600 * 1024) }])).indexOf('FILE_TOO_LARGE') >= 0 && codes(A.verifyProject(spec, new Array(20).fill(0).map((_, i) => ({ path: 'f' + i + '.kt', content: 'x'.repeat(500 * 1024) })))).indexOf('PROJECT_TOO_LARGE') >= 0);
  t.ok('input: the verifier does not modify its inputs and is deterministic', (() => { const f = asFiles(clean()); const b = JSON.stringify(f) + JSON.stringify(spec); const a1 = JSON.stringify(A.verifyProject(spec, f)); const a2 = JSON.stringify(A.verifyProject(spec, f)); return a1 === a2 && JSON.stringify(f) + JSON.stringify(spec) === b; })());
  t.ok('input: hostile file contents (huge lines, regex-bait, binary-looking text) are handled in bounded time', (() => { const t0 = Date.now(); const bait = 'a'.repeat(200000) + '\n' + '('.repeat(5000) + 'implementation("' + 'x'.repeat(100000); const r = A.verifyProject(spec, asFiles(clean()).concat([{ path: 'app/build.gradle', content: bait }, { path: 'app/src/main/java/B.kt', content: bait }])); return Date.now() - t0 < 4000 && typeof r.ok === 'boolean'; })());
  t.ok('wording: no field or code in a verification result uses the word "verified"', !/verified/i.test(JSON.stringify(A.verifyProject(spec, genFiles))) && !/verified/i.test(JSON.stringify(sv.verifyProjectDir(probeDir, spec).report)));

  // ---------------------------------------------------------------- the host wrapper ----------------------------------------------------------------
  const base2 = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-verify-')); let n = 0; const dir = () => { const d = path.join(base2, 'p' + (++n)); fs.mkdirSync(d, { recursive: true }); return d; };
  const put = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
  try {
    const writeProject = (d) => { const m = clean(); for (const k of Object.keys(m)) put(path.join(d, ...k.split('/')), m[k]); };
    { const d = dir(); writeProject(d); const r = sv.verifyProjectDir(d, spec); t.ok('host: a clean project folder is read and passes (status ok, 9 files)', r.status === 'ok' && r.read.files === 9 && r.report.ok === true, r); }
    { const d = dir(); writeProject(d); put(path.join(d, 'build', 'out.kt'), 'class Hidden'); put(path.join(d, '.git', 'config.xml'), '<x/>'); put(path.join(d, '.gradle', 'a.kt'), 'class G'); put(path.join(d, 'node_modules', 'm', 'a.kt'), 'class N'); fs.writeFileSync(path.join(d, 'app', 'icon.png'), Buffer.from([0x89, 0x50])); fs.writeFileSync(path.join(d, 'app', 'big.kt'), 'x'.repeat(600 * 1024));
      const r = sv.verifyProjectDir(d, spec); t.ok('host: build output, caches, repositories and dependencies folders, binaries and oversized files are skipped and counted, never read', r.read.files === 9 && r.read.skipped.dirs >= 4 && r.read.skipped.binary >= 1 && r.read.skipped.large === 1 && r.status === 'ok'); }
    { const d = dir(); writeProject(d); const outside = dir(); put(path.join(outside, 'Secret.kt'), 'val k = "AKIAABCDEFGHIJKLMNOP"'); let linked = true; try { fs.symlinkSync(outside, path.join(d, 'app', 'linked'), 'junction'); } catch (_) { linked = false; }
      if (linked) { const r = sv.verifyProjectDir(d, spec); t.ok('host: a junction or link inside the project is skipped and counted, never followed (the secret behind it is not read)', r.read.skipped.links === 1 && r.status === 'ok' && !JSON.stringify(r).includes('AKIA')); } else t.ok('host: link creation is not permitted here (skipped)', true); }
    { const d = dir(); writeProject(d); const before = fs.readdirSync(d, { recursive: true }).sort().join('|'); const sizes = fs.readdirSync(d, { recursive: true }).map((x) => { try { return fs.statSync(path.join(d, x)).mtimeMs; } catch (_) { return 0; } }).join(','); sv.verifyProjectDir(d, spec);
      t.ok('host: it only reads (the folder listing and modification times are unchanged afterwards)', fs.readdirSync(d, { recursive: true }).sort().join('|') === before && fs.readdirSync(d, { recursive: true }).map((x) => { try { return fs.statSync(path.join(d, x)).mtimeMs; } catch (_) { return 0; } }).join(',') === sizes); }
    t.ok('host: a missing folder is blocked (NO_PROJECT_FOLDER), a spec that cannot be serialised is blocked, and an unavailable verifier is blocked (never an ok)', (() => { const c = {}; c.self = c; return sv.verifyProjectDir(path.join(base2, 'nope'), spec).code === 'NO_PROJECT_FOLDER' && sv.verifyProjectDir(dir(), c).code === 'SPEC_NOT_SERIALIZABLE' && sv.verifyProjectDir(dir(), spec, { loadVerifier: () => { throw new Error('x'); } }).code === 'VERIFIER_UNAVAILABLE'; })());
    { const d = dir(); writeProject(d); const r = sv.verifyProjectDir(d, spec, { limits: { files: 3 } }); t.ok('host: the file-count limit stops the read and is counted (overLimit), so a huge project cannot exhaust memory', r.read.files === 3 && r.read.skipped.overLimit >= 1); }
    { const d = dir(); writeProject(d); const r = sv.verifyProjectDir(d, spec); t.ok('host: the report is plain data with relative paths only (no absolute path, no drive letter)', !/[A-Za-z]:[\\/]/.test(JSON.stringify(r)) && !JSON.stringify(r).includes(d)); }
    { const d = dir(); writeProject(d); const A2 = sv.loadVerifier(); t.ok('host: the verifier runs in an isolated context (a tampered copy that touches process fails to load)', (() => { const dd = dir(); for (const f of ['engine.androidspec.js', 'engine.androidspec.verify.js']) fs.copyFileSync(path.join(DIST, f), path.join(dd, f)); fs.appendFileSync(path.join(dd, 'engine.androidspec.verify.js'), '\nprocess.exit(1);\n'); try { sv.loadVerifier(dd); return false; } catch (_) { return typeof A2.verifyProject === 'function'; } })()); }
    t.ok('host: the wrapper has no build, process, network or write code', (() => { const s = fs.readFileSync(path.join(APP, 'electron', 'lib', 'android-build', 'spec-verify.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''); return !/child_process|spawn|exec|writeFile|appendFile|unlink|rmSync|mkdirSync|require\('(https?|net|dns)'\)|fetch\s*\(/i.test(s); })());
  } finally { fs.rmSync(base2, { recursive: true, force: true }); }
  t.ok('loading: the verifier script without the catalogue does not throw and defines nothing', (() => { const win = { console: { error() {}, info() {}, log() {} } }; win.window = win; const ctx = vm.createContext(win); vm.runInContext(fs.readFileSync(path.join(DIST, 'engine.androidspec.verify.js'), 'utf8'), ctx); return win.Engine === undefined || win.Engine.AndroidSpec === undefined; })());
};

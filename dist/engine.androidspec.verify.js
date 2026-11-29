/* =====================================================================
   engine.androidspec.verify.js  —  A16 milestone 4: the project VERIFIER with requirement-to-source traceability  (extends Engine.AndroidSpec)

   verifyProject(spec, files, opts) -> { ok, errors[], warnings[], requirements[], summary }
        spec   a spec that passed validateSpec
        files  [{ path, content }]  text files of a generated or edited project (no disk access here; the host reads them)

   It READS source and checks CLAIMS against it. It never builds, runs or installs anything, and it does not use the word "verified" for its results: a claim is `evidenced`
   (the named files exist and carry the requirement marker), `claim-without-evidence`, `declared-unsupported`, or `planned`.

   Traceability convention: a source file that implements a requirement contains the marker  REQ-AND-nnn  (for example in a comment). `implementationFiles` in the spec may only
   name files that exist and carry the marker; a requirement claimed implemented or partial without that is an ERROR. Source that contains code for a capability the spec declares
   unsupported is reported (UNDECLARED_CAPABILITY): the spec must not understate what the code does either.

   Project checks (all static, text only): dependency and repository allow-list, no signing configuration in the project, the pinned Gradle structure, manifest classes and
   permissions, resource references (ids, layouts, strings, styles, colours), forbidden APIs, secrets, and that acceptance tests named by requirements exist.
   ===================================================================== */
(function () {
  'use strict';
  var root = (typeof window !== 'undefined') ? window : globalThis;
  var Engine = root.Engine || (root.Engine = {});
  var A = Engine.AndroidSpec;
  if (!A) { if (typeof console !== 'undefined') console.error('[AndroidSpec.verify] engine.androidspec.js must load first'); return; }

  var MAX_FILES = 600, MAX_BYTES = 512 * 1024, MAX_TOTAL = 8 * 1024 * 1024;
  var MARKER = /REQ-AND-[0-9]{3}/g;
  var SAFE_PATH = /^[A-Za-z0-9_.][A-Za-z0-9_.\/-]{0,239}$/;   // a leading dot is allowed (.gitignore, .maestro/); ".." and "//" are refused separately
  // build-tool classpath entries pinned by the toolchain matrix (AGP 8.13.2, Kotlin 2.1.21)
  var CLASSPATH_ALLOWED = { 'com.android.tools.build:gradle': '8.13.2', 'org.jetbrains.kotlin:kotlin-gradle-plugin': '2.1.21' };
  var REPO_BAD = [[/gradlePluginPortal\s*\(\s*\)/, 'gradlePluginPortal()'], [/mavenLocal\s*\(\s*\)/, 'mavenLocal()'], [/jcenter\s*\(\s*\)/, 'jcenter()'], [/\bflatDir\b/, 'flatDir'], [/jitpack/i, 'jitpack'], [/\bmaven\s*\{/, 'a custom maven { } repository'], [/\bmaven\s*\(\s*(url\s*=\s*)?["']/, 'a custom maven(url) repository'], [/\burl\s*(=|\()\s*(uri\s*\()?["']https?:/, 'a repository url']];
  var SIGNING = /\b(signingConfigs?|storeFile|storePassword|keyAlias|keyPassword)\b/;
  // permission -> the capability that makes it legitimate
  var PERMISSIONS = { 'android.permission.INTERNET': 'backend-api', 'android.permission.ACCESS_NETWORK_STATE': 'backend-api', 'android.permission.POST_NOTIFICATIONS': 'notifications', 'android.permission.VIBRATE': 'notifications', 'android.permission.SCHEDULE_EXACT_ALARM': 'notifications',
    'android.permission.CAMERA': 'media-device', 'android.permission.ACCESS_FINE_LOCATION': 'media-device', 'android.permission.ACCESS_COARSE_LOCATION': 'media-device', 'android.permission.READ_MEDIA_IMAGES': 'media-device' };
  // code that implies a capability (used to catch a spec that understates what the code does)
  var SIGNATURES = { 'persistent-storage': /SQLiteOpenHelper|SharedPreferences|DataStore|getSharedPreferences/, 'theme-dark-light': /AppCompatDelegate\.setDefaultNightMode|DayNight|values-night/, 'search': /SearchView|addTextChangedListener/, 'filtering': /ChipGroup|\.filter\s*\{/,
    'edit-delete': /DELETE FROM|\.delete\(|setOnLongClickListener|ItemTouchHelper/, 'authentication': /BiometricPrompt|KeyStore\.getInstance|setPassword/, 'backend-api': /HttpURLConnection|java\.net\.URL|OkHttp|Retrofit/, 'notifications': /NotificationManager|NotificationChannel/,
    'export-import': /ACTION_SEND|ACTION_CREATE_DOCUMENT|FileProvider/, 'media-device': /CameraX|MediaStore|LocationManager/, 'navigation': /NavController|BottomNavigationView|startActivity\s*\(/, 'amounts-and-dates': /BigDecimal|SimpleDateFormat|LocalDate/ };
  var NET_API = /HttpURLConnection|java\.net\.(URL|Socket|URI)\b|okhttp|retrofit|WebView[^;\n]*loadUrl\s*\(\s*["']https?:/i;
  var PROC_API = /Runtime\.getRuntime\(\)\.exec|ProcessBuilder/;
  var DYN_API = /DexClassLoader|PathClassLoader|System\.load(Library)?\s*\(|Class\.forName\s*\(/;
  var SECRET = /-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}/;

  function uniq(a) { return a.filter(function (x, i) { return a.indexOf(x) === i; }); }
  function isKt(p) { return /\.(kt|java)$/.test(p); }
  function isTest(p) { return /(^|\/)src\/(test|androidTest)\//.test(p); }
  function isGradle(p) { return /(^|\/)(build|settings)\.gradle(\.kts)?$/.test(p); }
  function isXml(p) { return /\.xml$/.test(p); }

  function verifyProject(spec, files, opts) {
    opts = opts || {}; var errors = [], warnings = [];
    function err(code, path, message) { errors.push({ code: code, path: path, message: message }); }
    function warn(code, path, message) { warnings.push({ code: code, path: path, message: message }); }

    // ---- the input: a validated spec and a bounded list of plain text files ----
    var sv = A.validateSpec(spec); if (!sv.ok) return { ok: false, errors: [{ code: 'SPEC_INVALID', path: '$', message: 'the spec does not pass validateSpec' }], warnings: [], requirements: [], summary: null };
    if (!Array.isArray(files) || files.length > MAX_FILES) return { ok: false, errors: [{ code: 'FILES_INVALID', path: '$files', message: 'a list of at most ' + MAX_FILES + ' files is required' }], warnings: [], requirements: [], summary: null };
    var byPath = {}; var total = 0; var list = [];
    for (var i = 0; i < files.length; i++) { var f = files[i];
      if (!f || typeof f.path !== 'string' || typeof f.content !== 'string') { err('FILES_INVALID', '$files[' + i + ']', 'each file needs a path and a text content'); continue; }
      var p = f.path.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!SAFE_PATH.test(p) || p.indexOf('..') >= 0 || p.indexOf('//') >= 0) { err('FILE_PATH_UNSAFE', '$files[' + i + ']', 'a project file path must be relative with safe characters'); continue; }
      if (f.content.length > MAX_BYTES) { err('FILE_TOO_LARGE', p, 'a file is larger than ' + MAX_BYTES + ' characters'); continue; }
      total += f.content.length; if (total > MAX_TOTAL) { err('PROJECT_TOO_LARGE', '$files', 'the project is too large to check'); break; }
      if (byPath[p]) { err('DUPLICATE_FILE', p, 'the same path appears twice'); continue; }
      byPath[p] = f.content; list.push({ path: p, content: f.content }); }
    if (errors.length && errors.some(function (e) { return e.code === 'PROJECT_TOO_LARGE'; })) return { ok: false, errors: errors, warnings: warnings, requirements: [], summary: null };

    var src = list.filter(function (x) { return isKt(x.path) && !isTest(x.path); }); var tests = list.filter(function (x) { return isKt(x.path) && isTest(x.path); });
    var gradle = list.filter(function (x) { return isGradle(x.path); }); var xml = list.filter(function (x) { return isXml(x.path); });
    var capStatus = {}; (spec.capabilities || []).forEach(function (c) { capStatus[c.id] = c.status; });
    var capUsed = function (id) { return capStatus[id] === 'implemented' || capStatus[id] === 'partial'; };

    // ---- 1. requirement-to-source traceability ----
    var reqs = (spec.requirements || []).map(function (r) {
      var row = { id: r.id, capability: r.capability, claimed: r.status, evidence: { files: [], missingFiles: [], filesWithoutMarker: [], tests: [] }, result: null };
      if (r.status === 'implemented' || r.status === 'partial') {
        (r.implementationFiles || []).forEach(function (fp) { var path = fp.replace(/\\/g, '/'); var c = byPath[path];
          if (c === undefined) { row.evidence.missingFiles.push(path); return; }
          var marks = c.match(MARKER) || []; if (marks.indexOf(r.id) >= 0) row.evidence.files.push(path); else row.evidence.filesWithoutMarker.push(path); });
        var jvm = (r.acceptance || []).some(function (a) { return a.kind === 'jvm-test'; });
        if (jvm) row.evidence.tests = tests.filter(function (t) { return (t.content.match(MARKER) || []).indexOf(r.id) >= 0; }).map(function (t) { return t.path; });
        var ok = row.evidence.files.length > 0 && row.evidence.missingFiles.length === 0 && row.evidence.filesWithoutMarker.length === 0;
        row.result = ok ? 'evidenced' : 'claim-without-evidence';
        row.evidence.missingFiles.forEach(function (fp) { err('FILE_MISSING', fp, 'requirement ' + r.id + ' names a file that is not in the project'); });
        row.evidence.filesWithoutMarker.forEach(function (fp) { err('MARKER_MISSING', fp, 'requirement ' + r.id + ' names this file but the file does not contain the marker ' + r.id); });
        if (!(r.implementationFiles || []).length) err('NO_SOURCE_EVIDENCE', r.id, 'a requirement claimed ' + r.status + ' lists no files');
        if (jvm && !row.evidence.tests.length) { err('ACCEPTANCE_TEST_MISSING', r.id, 'requirement ' + r.id + ' has a jvm-test acceptance item but no test file carries its marker'); row.result = 'claim-without-evidence'; }
      } else if (r.status === 'unsupported') {
        row.result = 'declared-unsupported';
        src.concat(tests).forEach(function (x) { if ((x.content.match(MARKER) || []).indexOf(r.id) >= 0) { err('MARKER_FOR_UNSUPPORTED', x.path, 'the file carries the marker of ' + r.id + ', which the spec declares unsupported'); row.result = 'claim-without-evidence'; row.evidence.files.push(x.path); } });
      } else row.result = r.status === 'untestable' ? 'untestable' : 'planned';
      return row; });
    var known = {}; (spec.requirements || []).forEach(function (r) { known[r.id] = true; });
    list.forEach(function (x) { if (isXml(x.path) && /AndroidManifest/.test(x.path)) return; (x.content.match(MARKER) || []).forEach(function (m) { if (!known[m]) warn('UNKNOWN_MARKER', x.path, 'the file carries a marker for a requirement the spec does not have: ' + m); }); });

    // ---- 2. code for a capability the spec declares unsupported ----
    Object.keys(SIGNATURES).forEach(function (id) { if (capStatus[id] === 'unsupported' || capStatus[id] === undefined) {
      var hit = src.concat(xml.filter(function (x) { return !/AndroidManifest/.test(x.path); })).filter(function (x) { return SIGNATURES[id].test(x.path + '\n' + x.content); }).map(function (x) { return x.path; });
      if (hit.length) warn('UNDECLARED_CAPABILITY', hit[0], 'source contains code for "' + id + '" which the spec ' + (capStatus[id] ? 'declares unsupported' : 'does not list') + ' (' + hit.length + ' file' + (hit.length === 1 ? '' : 's') + ')'); } });

    // ---- 3. dependencies, repositories, signing ----
    var DEP = /\b(implementation|api|compileOnly|runtimeOnly|testImplementation|androidTestImplementation|kapt|ksp|annotationProcessor|classpath)\s*\(\s*["']([^"':]+):([^"':]+)(?::([^"']+))?["']\s*\)/g;
    gradle.forEach(function (g) { var m; DEP.lastIndex = 0; var text = g.content.replace(/\/\/.*$/gm, '');
      while ((m = DEP.exec(text)) !== null) { var cfg = m[1], coord = m[2] + ':' + m[3], ver = m[4] || '';
        if (cfg === 'kapt' || cfg === 'ksp' || cfg === 'annotationProcessor') { err('ANNOTATION_PROCESSOR', g.path, cfg + ' is not available offline'); continue; }
        if (cfg === 'classpath') { if (CLASSPATH_ALLOWED[coord] !== ver) err('CLASSPATH_NOT_PINNED', g.path, 'build classpath ' + coord + ':' + ver + ' is not the pinned toolchain version'); continue; }
        var al = A.ALLOWED_DEPENDENCIES[coord]; if (!al || al.version !== ver) err('DEPENDENCY_NOT_ALLOWED', g.path, coord + ':' + (ver || '(no version)') + ' is not on the offline allow-list'); }
      var clean = g.content.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      REPO_BAD.forEach(function (r) { if (r[0].test(clean)) err('REPOSITORY_NOT_ALLOWED', g.path, 'uses ' + r[1] + '; only google() and mavenCentral() are available offline'); });
      if (SIGNING.test(clean)) err('SIGNING_IN_PROJECT', g.path, 'the project must not carry signing configuration'); });

    // ---- 4. the pinned Gradle structure ----
    var rootGradle = list.filter(function (x) { return /^build\.gradle(\.kts)?$/.test(x.path); })[0];
    if (rootGradle) { var rc = rootGradle.content.replace(/\/\/.*$/gm, '');
      var pl = /id\s*\(\s*["']com\.android\.(application|library)["']\s*\)[^\n]*/.exec(rc);
      if ((pl && !/apply\s+false/.test(pl[0])) || /^\s*android\s*\{/m.test(rc)) err('ROOT_APPLIES_APP_PLUGIN', rootGradle.path, 'the root build file applies the Android application plugin or has an android { } block; that belongs to the app module'); }
    var appGradle = list.filter(function (x) { return /(^|\/)app\/build\.gradle(\.kts)?$/.test(x.path); })[0];
    if (src.length && (!appGradle || !/org\.jetbrains\.kotlin\.android/.test(appGradle.content))) err('KOTLIN_PLUGIN_MISSING', appGradle ? appGradle.path : 'app/build.gradle.kts', 'there are Kotlin sources but the app module does not apply the Kotlin Android plugin');
    if (appGradle) { var cs = /compileSdk\s*=?\s*([0-9]+)/.exec(appGradle.content); if (cs && cs[1] !== '36') warn('COMPILE_SDK_NOT_PINNED', appGradle.path, 'compileSdk ' + cs[1] + ' is not the pinned 36'); }

    // ---- 5. manifest: classes and permissions ----
    var manifests = list.filter(function (x) { return /(^|\/)AndroidManifest\.xml$/.test(x.path); });
    manifests.forEach(function (m) {
      var names = []; var re = /<(application|activity|service|receiver|provider)\b[^>]*?android:name\s*=\s*"([^"]+)"/g; var mm; while ((mm = re.exec(m.content)) !== null) names.push(mm[2]);
      names.forEach(function (n) { var short = n.replace(/^.*\./, ''); if (/^(android|androidx|com\.google)\./.test(n)) return; var found = src.some(function (x) { return new RegExp('\\b(class|object)\\s+' + short.replace(/[^A-Za-z0-9_]/g, '') + '\\b').test(x.content); }); if (!found) err('MANIFEST_CLASS_MISSING', m.path, 'the manifest names ' + n + ' but no such class exists in the sources'); });
      if (!/<action\s+android:name\s*=\s*"android\.intent\.action\.MAIN"/.test(m.content)) warn('NO_LAUNCHER_ACTIVITY', m.path, 'no launcher activity is declared');
      var pr = /<uses-permission\b[^>]*android:name\s*=\s*"([^"]+)"/g; var pm; while ((pm = pr.exec(m.content)) !== null) { var cap = PERMISSIONS[pm[1]]; if (!cap) err('PERMISSION_NOT_IN_SPEC', m.path, pm[1] + ' is not a permission this builder allows'); else if (!capUsed(cap)) err('PERMISSION_NOT_IN_SPEC', m.path, pm[1] + ' needs the capability "' + cap + '", which the spec does not provide'); } });

    // ---- 6. resource references ----
    var ids = {}, layouts = {}, strings = {}, colors = {}, styles = {};
    xml.forEach(function (x) { var m; var idr = /@\+id\/([A-Za-z0-9_]+)/g; while ((m = idr.exec(x.content)) !== null) ids[m[1]] = true; var lay = /(^|\/)res\/layout[^\/]*\/([A-Za-z0-9_]+)\.xml$/.exec(x.path); if (lay) layouts[lay[2]] = true;
      var sr = /<string\s+name\s*=\s*"([A-Za-z0-9_.]+)"/g; while ((m = sr.exec(x.content)) !== null) strings[m[1]] = true; var cr = /<color\s+name\s*=\s*"([A-Za-z0-9_.]+)"/g; while ((m = cr.exec(x.content)) !== null) colors[m[1]] = true; var st = /<style\s+name\s*=\s*"([A-Za-z0-9_.]+)"/g; while ((m = st.exec(x.content)) !== null) styles[m[1]] = true; });
    // the project's own R class only: android.R.layout.simple_list_item_1 and similar framework resources are not the project's (negative look-behind)
    src.forEach(function (x) { var m; var rid = /(?<![A-Za-z0-9_.])R\.id\.([A-Za-z0-9_]+)/g; while ((m = rid.exec(x.content)) !== null) if (!ids[m[1]]) err('RESOURCE_ID_MISSING', x.path, 'R.id.' + m[1] + ' is used but no layout defines @+id/' + m[1]);
      var rl = /(?<![A-Za-z0-9_.])R\.layout\.([A-Za-z0-9_]+)/g; while ((m = rl.exec(x.content)) !== null) if (!layouts[m[1]]) err('RESOURCE_LAYOUT_MISSING', x.path, 'R.layout.' + m[1] + ' is used but no such layout file exists');
      var rs = /(?<![A-Za-z0-9_.])R\.string\.([A-Za-z0-9_]+)/g; while ((m = rs.exec(x.content)) !== null) if (!strings[m[1]]) err('RESOURCE_STRING_MISSING', x.path, 'R.string.' + m[1] + ' is used but not defined'); });
    xml.forEach(function (x) { var m; var s = /@string\/([A-Za-z0-9_.]+)/g; while ((m = s.exec(x.content)) !== null) if (!strings[m[1]]) err('RESOURCE_STRING_MISSING', x.path, '@string/' + m[1] + ' is used but not defined');
      var c = /@color\/([A-Za-z0-9_.]+)/g; while ((m = c.exec(x.content)) !== null) if (!colors[m[1]]) err('RESOURCE_COLOR_MISSING', x.path, '@color/' + m[1] + ' is used but not defined');
      var t = /@style\/([A-Za-z0-9_.]+)/g; while ((m = t.exec(x.content)) !== null) if (!styles[m[1]] && !/^(Theme|Widget|TextAppearance|ThemeOverlay|Base|Platform)\./.test(m[1])) err('RESOURCE_STYLE_MISSING', x.path, '@style/' + m[1] + ' is used but not defined'); });

    // ---- 7. forbidden APIs and secrets in code ----
    src.forEach(function (x) { var code = x.content.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      if (PROC_API.test(code)) err('FORBIDDEN_API', x.path, 'starts a process (Runtime.exec / ProcessBuilder)'); if (DYN_API.test(code)) err('FORBIDDEN_API', x.path, 'loads code dynamically (DexClassLoader, System.load, Class.forName)');
      if (NET_API.test(code) && !capUsed('backend-api')) err('FORBIDDEN_API', x.path, 'uses a network API but the spec does not provide the "backend-api" capability'); });
    list.forEach(function (x) { if (SECRET.test(x.content)) err('SECRET_IN_SOURCE', x.path, 'the file contains a private-key header or a cloud access-key pattern'); });

    var summary = { files: list.length, requirements: reqs.length, evidenced: reqs.filter(function (r) { return r.result === 'evidenced'; }).length, claimWithoutEvidence: reqs.filter(function (r) { return r.result === 'claim-without-evidence'; }).length,
      declaredUnsupported: reqs.filter(function (r) { return r.result === 'declared-unsupported'; }).length, planned: reqs.filter(function (r) { return r.result === 'planned' || r.result === 'untestable'; }).length, errors: errors.length, warnings: warnings.length,
      undeclaredCapabilities: warnings.filter(function (w) { return w.code === 'UNDECLARED_CAPABILITY'; }).length };
    return { ok: errors.length === 0, errors: errors, warnings: warnings, requirements: reqs, summary: summary };
  }

  A.verifyProject = verifyProject; A.REQ_MARKER_SOURCE = MARKER.source;
  if (typeof console !== 'undefined' && console.info) console.info('[AndroidSpec] project verifier ready');
})();

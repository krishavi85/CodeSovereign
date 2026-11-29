'use strict';
/* A3 build policy: what a Gradle invocation may look like and which dependency sources a project may use. Pure functions, no I/O except the
 * project scan, which only READS. Default-deny: a task or flag that is not listed here is refused, never passed through.
 * This is an application-level control. A Gradle build script is code, so a static scan cannot prove a project harmless; it refuses the known
 * ways to reach outside the approved sources and says so. It is NOT isolation (see docs/plans/ANDROID_A3_REPORT.md). */
const fs = require('fs');
const path = require('path');

// stage -> the one Gradle command line it may run (the flags are fixed too)
const GRADLE = Object.freeze({
  dependencyResolution: Object.freeze({ tasks: [':app:dependencies'], withValue: { '--configuration': ['debugRuntimeClasspath'] } }),
  build: Object.freeze({ tasks: ['assembleDebug'], withValue: {} }),
  unitTests: Object.freeze({ tasks: ['testDebugUnitTest'], withValue: {} })
});
// flags that carry no value and change nothing about what runs or where it reads from
const SAFE_FLAGS = Object.freeze(['-q', '--quiet', '--console=plain', '--offline', '--no-daemon', '--stacktrace', '--no-build-cache', '--no-configuration-cache']);

function checkGradleArgs(stage, args) {
  const rule = Object.prototype.hasOwnProperty.call(GRADLE, stage) ? GRADLE[stage] : null;
  if (!rule) return { ok: false, code: 'UNKNOWN_STAGE', arg: String(stage) };
  if (!Array.isArray(args)) return { ok: false, code: 'BAD_ARGS' };
  const tasks = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (typeof a !== 'string' || a.length > 80 || /[\0\r\n]/.test(a)) return { ok: false, code: 'BAD_ARG', arg: String(a).slice(0, 40) };
    if (SAFE_FLAGS.indexOf(a) >= 0) continue;
    if (Object.prototype.hasOwnProperty.call(rule.withValue, a)) {
      const v = args[i + 1];
      if (typeof v !== 'string' || rule.withValue[a].indexOf(v) < 0) return { ok: false, code: 'FLAG_VALUE_NOT_ALLOWED', arg: a };
      i++; continue;
    }
    if (a.charAt(0) === '-') return { ok: false, code: 'FLAG_NOT_ALLOWED', arg: a };          // -I, -c, -b, -g, -P, -D, --init-script, --include-build, ...
    if (rule.tasks.indexOf(a) < 0) return { ok: false, code: 'TASK_NOT_ALLOWED', arg: a };
    tasks.push(a);
  }
  if (tasks.length !== 1 || tasks[0] !== rule.tasks[0]) return { ok: false, code: 'TASK_MISSING', arg: rule.tasks[0] };
  return { ok: true };
}

/* ---------------- dependency sources ---------------- */
const ALLOWED_REPOS = Object.freeze(['google()', 'mavenCentral()', 'gradlePluginPortal()']);
const MAX_FILES = 60, MAX_BYTES = 256 * 1024;

function stripComments(s) { return String(s).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:"'])\/\/[^\n]*/g, '$1'); }

function braceBlock(text, from) { // the text between the "{" at/after `from` and its matching "}"
  const open = text.indexOf('{', from); if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < text.length; i++) { const c = text[i]; if (c === '{') depth++; else if (c === '}' && --depth === 0) return text.slice(open + 1, i); }
  return text.slice(open + 1);
}

// returns violations for ONE build script's text
function scanScript(name, raw) {
  const text = stripComments(raw); const v = []; const repos = []; const add = (code, detail) => v.push({ file: name, code, detail: String(detail).slice(0, 120) });
  const re = /\brepositories\s*\{/g; let m;
  while ((m = re.exec(text))) {
    const body = braceBlock(text, m.index) || '';
    let rest = body;
    for (const ok of ALLOWED_REPOS) { const r = new RegExp('(^|[^\\w.])' + ok.replace(/[()]/g, '\\$&')); while (r.test(rest)) { repos.push(ok); rest = rest.replace(r, '$1 '); } }
    // google { content { ... } } style filters on an allowed repository are fine; anything that names another source is not
    rest = rest.replace(/\b(google|mavenCentral|gradlePluginPortal)\s*\{[\s\S]*?\}\s*\}?/g, ' ');
    if (/\bmaven\b|\bmavenLocal\b|\bflatDir\b|\bjcenter\b|\bivy\b|\bmavenRepo\b|\buri\s*\(|\burl\b|https?:\/\/|file:|\bsetUrl\b/.test(rest)) {
      const hit = /\bmavenLocal\b|\bflatDir\b|\bjcenter\b|\bivy\b|\bmaven\b|\burl\b|https?:\/\/[^\s"')]+|file:[^\s"')]*/.exec(rest);
      add('REPOSITORY_NOT_ALLOWED', hit ? hit[0] : 'unlisted repository');
    }
  }
  if (/\bincludeBuild\s*\(/.test(text)) add('INCLUDED_BUILD', 'includeBuild(...) pulls in another build');
  if (/\bapply\s*(\(\s*from\s*=|\(\s*"from"|from\s*:|\s+from\s)/.test(text) || /\bapply\s*\(\s*from\b/.test(text)) add('APPLY_FROM', 'apply(from = ...) runs another script');
  if (/\bfileTree\s*\(|\bfiles\s*\(/.test(text)) add('LOCAL_FILE_DEPENDENCY', 'files(...)/fileTree(...) bypasses checksums and the repositories');
  if (/\bexec\s*\{|\bproject\.exec\b|\bProcessBuilder\b|\bRuntime\.getRuntime\b|\.execute\s*\(|\bcommandLine\b|\btype\s*[:=]\s*Exec\b|\bregister\s*<\s*Exec\s*>|\bExec\b\s*::|\bURL\s*\(|\.toURL\s*\(|\bURI\s*\(|\bHttpURLConnection\b|\bSystem\.getenv\b|\bSystem\.getProperty\b/.test(text)) add('BUILD_SCRIPT_PROCESS_OR_NETWORK', 'the build script starts a process, reads the environment or opens a URL');
  if (/\bbuildscript\b[\s\S]{0,200}\bclasspath\b[\s\S]{0,200}files\s*\(/.test(text)) add('LOCAL_BUILDSCRIPT_CLASSPATH', 'buildscript classpath from local files');
  return { violations: v, repositories: repos };
}

function listScripts(dir) { // *.gradle / *.gradle.kts up to three levels down, never build output or caches
  const out = []; const skip = new Set(['build', '.gradle', '.git', 'node_modules', '.sovereign', '.idea']);
  (function walk(d, depth) {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      if (out.length >= MAX_FILES) return;
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) { out.push({ rel: path.relative(dir, p), link: true }); continue; }
      if (e.isDirectory()) { if (depth < 3 && !skip.has(e.name)) walk(p, depth + 1); }
      else if (/\.gradle(\.kts)?$/.test(e.name)) out.push({ rel: path.relative(dir, p).replace(/\\/g, '/'), abs: p });
    }
  })(dir, 0);
  return out;
}

function checkProperties(name, raw) {
  const v = []; const t = String(raw);
  for (const l of t.split(/\r?\n/)) {
    const s = l.trim(); if (!s || s[0] === '#') continue;
    if (/^org\.gradle\.java\.(home|installations)/i.test(s)) v.push({ file: name, code: 'PROPERTY_NOT_ALLOWED', detail: s.split('=')[0] });
    else if (/^org\.gradle\.jvmargs\s*=.*(-javaagent|-agentpath|-agentlib|-Xbootclasspath|-D(java\.|user\.home))/i.test(s)) v.push({ file: name, code: 'JVM_ARGS_NOT_ALLOWED', detail: 'agent / bootclasspath / system path override' });
    else if (/^systemProp\.(http|https)\.(proxy|non)/i.test(s) || /^systemProp\.javax\.net\.ssl\.(trustStore|keyStore)/i.test(s)) v.push({ file: name, code: 'NETWORK_PROPERTY_NOT_ALLOWED', detail: s.split('=')[0] });
    else if (/^org\.gradle\.(initscript|caching)\b/i.test(s) && /initscript/i.test(s)) v.push({ file: name, code: 'PROPERTY_NOT_ALLOWED', detail: s.split('=')[0] });
  }
  return v;
}

/* the dependency-source check for a project folder: { ok, repositories, violations, files } (reads only) */
function checkProject(projectDir) {
  const violations = []; const repos = new Set(); const files = [];
  if (!projectDir || !fs.existsSync(projectDir)) return { ok: false, repositories: [], violations: [{ file: '', code: 'NO_PROJECT', detail: 'project folder not found' }], files };
  for (const bad of ['buildSrc', 'build-logic']) { if (fs.existsSync(path.join(projectDir, bad))) violations.push({ file: bad, code: 'COMPILED_BUILD_LOGIC', detail: bad + ' is code that runs inside Gradle' }); }
  for (const bad of [path.join('gradle', 'init.d'), 'init.gradle', 'init.gradle.kts']) { if (fs.existsSync(path.join(projectDir, bad))) violations.push({ file: bad.replace(/\\/g, '/'), code: 'INIT_SCRIPT', detail: 'init scripts are not allowed' }); }
  const list = listScripts(projectDir);
  if (list.length >= MAX_FILES) violations.push({ file: '', code: 'TOO_MANY_SCRIPTS', detail: 'more than ' + MAX_FILES + ' build scripts' });
  for (const f of list) {
    if (f.link) { violations.push({ file: f.rel, code: 'LINKED_SCRIPT', detail: 'a link is not read' }); continue; }
    let st; try { st = fs.statSync(f.abs); } catch (_) { continue; }
    if (st.size > MAX_BYTES) { violations.push({ file: f.rel, code: 'SCRIPT_TOO_LARGE', detail: st.size + ' bytes' }); continue; }
    files.push(f.rel);
    const r = scanScript(f.rel, fs.readFileSync(f.abs, 'utf8')); r.repositories.forEach((x) => repos.add(x)); violations.push.apply(violations, r.violations);
  }
  for (const pf of ['gradle.properties', path.join('gradle', 'wrapper', 'gradle-wrapper.properties')]) {
    const p = path.join(projectDir, pf); if (!fs.existsSync(p)) continue;
    try { if (fs.statSync(p).size <= MAX_BYTES) { files.push(pf.replace(/\\/g, '/')); violations.push.apply(violations, checkProperties(pf.replace(/\\/g, '/'), fs.readFileSync(p, 'utf8'))); } } catch (_) { /* unreadable: not scanned */ }
  }
  if (!files.some((f) => /^settings\.gradle(\.kts)?$/.test(f))) violations.push({ file: '', code: 'NO_SETTINGS_SCRIPT', detail: 'no settings.gradle(.kts) at the project root' });
  return { ok: violations.length === 0, repositories: Array.from(repos).sort(), violations, files };
}

/* "androidx.core:core-ktx:1.13.1 -> 1.15.0 (*)" lines of `gradle :app:dependencies` -> a report of what was resolved */
function parseResolution(output) {
  const seen = new Map(); let failed = 0;
  for (const raw of String(output || '').split(/\r?\n/)) {
    if (/FAILED\s*$/.test(raw)) failed++;
    const m = /[+\\]---\s+([A-Za-z0-9_.\-]+):([A-Za-z0-9_.\-]+):([^\s>]+)(?:\s*->\s*([^\s]+))?/.exec(raw);
    if (!m) continue;
    const version = m[4] || m[3]; const key = m[1] + ':' + m[2];
    if (!seen.has(key)) seen.set(key, { group: m[1], artifact: m[2], version });
  }
  const artifacts = Array.from(seen.values()).sort((a, b) => (a.group + a.artifact).localeCompare(b.group + b.artifact));
  return { count: artifacts.length, artifacts: artifacts.slice(0, 600), truncated: artifacts.length > 600, unresolved: failed };
}

module.exports = { GRADLE, SAFE_FLAGS, ALLOWED_REPOS, checkGradleArgs, checkProject, scanScript, checkProperties, parseResolution };

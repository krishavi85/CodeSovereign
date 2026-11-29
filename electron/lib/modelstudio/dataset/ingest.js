'use strict';
/* Reading a user-approved folder into candidate files. The folder was approved by the main process (a native dialog); this module
 * never receives a path from the page. Safety properties, each covered by a test:
 *   - symbolic links and junctions are never followed (listed as skipped), and every file's real path must still lie inside the
 *     approved root (defence against a link swapped in after the walk started);
 *   - sensitive paths (.env, keys, .ssh ...) are never opened;
 *   - hard caps on files visited, bytes read, depth and per-file size, so a hostile folder cannot exhaust memory or disk;
 *   - nothing is executed: files are only read as bytes and decoded as strict UTF-8. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const policy = require('../policy');

const LIMITS = { maxFiles: 20000, maxBytesTotal: 512 * 1024 * 1024, maxFileBytes: 256 * 1024, maxDepth: 25, maxJsonlLines: 5000 };
const SKIP_DIRS = new Set(['.git', 'node_modules', '.hg', '.svn', 'vendor', 'dist', 'build', 'target', '__pycache__', '.venv', 'venv', '.tox', '.idea', '.vscode', 'coverage', '.next', '.nuxt', '.cache', '.gradle', 'bower_components', 'out', '.terraform']);
const SENSITIVE = /(^|\/)(\.env[^/]*|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.pypirc|\.docker|id_(rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*\.(pem|key|pfx|p12|keystore|jks|kdbx|ovpn)|credentials(\.[a-z]+)?|secrets?(\.[a-z]+)?|\.sovereign)(\/|$)/i;
const LOCKFILES = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|cargo\.lock|poetry\.lock|composer\.lock|gemfile\.lock|go\.sum)$/i;
const LANG = {
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript-jsx', '.ts': 'typescript', '.tsx': 'typescript-tsx',
  '.py': 'python', '.go': 'go', '.rs': 'rust', '.java': 'java', '.kt': 'kotlin', '.c': 'c', '.h': 'c', '.cpp': 'cpp', '.cc': 'cpp', '.hpp': 'cpp',
  '.cs': 'csharp', '.rb': 'ruby', '.php': 'php', '.swift': 'swift', '.sh': 'shell', '.ps1': 'powershell', '.sql': 'sql', '.html': 'html', '.css': 'css',
  '.json': 'json', '.yaml': 'yaml', '.yml': 'yaml', '.toml': 'toml', '.lua': 'lua', '.dart': 'dart', '.scala': 'scala'
};
const JSONL = new Set(['.jsonl', '.ndjson']);

let acorn = null;
try { acorn = require('../../../../dist/vendor/acorn.js'); } catch (_) { acorn = null; }

function syntaxCheck(language, text) {
  if (language === 'json') { try { JSON.parse(text); return { status: 'syntax_ok', method: 'JSON.parse' }; } catch (_) { return { status: 'syntax_failed', method: 'JSON.parse' }; } }
  if (language === 'javascript' && acorn) {
    const opt = { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true };
    try { acorn.parse(text, Object.assign({ sourceType: 'module' }, opt)); return { status: 'syntax_ok', method: 'acorn' }; } catch (_) { /* maybe a classic script */ }
    try { acorn.parse(text, Object.assign({ sourceType: 'script' }, opt)); return { status: 'syntax_ok', method: 'acorn' }; } catch (_) { return { status: 'syntax_failed', method: 'acorn' }; }
  }
  return { status: 'unchecked', method: 'none (no cheap in-process parser for ' + language + ')' };
}

const stripBom = (s) => (s.charCodeAt(0) === 0xFEFF ? s.slice(1) : s);
function normalizeText(s) { s = stripBom(s).replace(/\r\n?/g, '\n'); return s.endsWith('\n') ? s : s + '\n'; }
const decoder = new TextDecoder('utf-8', { fatal: true });

// repositories under a source: the folder itself when it is a repository (or has no repository below it), else each repository below it (depth <= 2)
async function discoverRepositories(root) {
  const isRepo = async (dir) => { try { await fs.promises.lstat(path.join(dir, '.git')); return true; } catch (_) { return false; } };
  if (await isRepo(root)) return [{ dir: root, rel: '', git: true }];
  const found = [];
  const scan = async (dir, depth) => {
    let ents = []; try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!e.isDirectory() || e.isSymbolicLink() || SKIP_DIRS.has(e.name)) continue;
      const sub = path.join(dir, e.name);
      if (await isRepo(sub)) found.push({ dir: sub, rel: path.relative(root, sub).split(path.sep).join('/'), git: true });
      else if (depth < 2) await scan(sub, depth + 1);
    }
  };
  await scan(root, 1);
  return found.length ? found : [{ dir: root, rel: '', git: false }];
}

// the current commit id, read from the .git folder as plain files (no git process is started)
function readRevision(repoDir) {
  try {
    const gitPath = path.join(repoDir, '.git');
    if (!fs.lstatSync(gitPath).isDirectory()) return null;
    const head = fs.readFileSync(path.join(gitPath, 'HEAD'), 'utf8').trim();
    if (/^[0-9a-f]{40}$/.test(head)) return head;
    const m = /^ref:\s*(refs\/[A-Za-z0-9._\/-]+)$/.exec(head);
    if (!m) return null;
    try { const r = fs.readFileSync(path.join(gitPath, ...m[1].split('/')), 'utf8').trim(); if (/^[0-9a-f]{40}$/.test(r)) return r; } catch (_) { /* packed */ }
    const packed = fs.readFileSync(path.join(gitPath, 'packed-refs'), 'utf8').split('\n').find((l) => l.endsWith(' ' + m[1]));
    return packed && /^[0-9a-f]{40}/.test(packed) ? packed.slice(0, 40) : null;
  } catch (_) { return null; }
}

/* Walk one repository directory. -> { files:[{rel, ext, language, text, mtime}], jsonl:[{rel, lines}], skipped:[{rel, reason}], stats, warnings } */
async function walkRepository(repoDir, canonicalRoot, budget, nestedRepoDirs) {
  const out = { files: [], jsonl: [], skipped: [], warnings: [], visited: 0 };
  const skip = (rel, reason) => out.skipped.push({ rel, reason });
  const nested = new Set(nestedRepoDirs || []);
  async function walk(dir, depth) {
    if (depth > LIMITS.maxDepth) { skip(path.relative(repoDir, dir).split(path.sep).join('/'), 'too_deep'); return; }
    let ents; try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of ents) {
      if (budget.stopped) return;
      const full = path.join(dir, e.name);
      const rel = path.relative(repoDir, full).split(path.sep).join('/');
      if (e.isSymbolicLink()) { skip(rel, 'symlink'); continue; }
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) { skip(rel + '/', 'excluded_directory'); continue; }
        if (nested.has(path.resolve(full))) { skip(rel + '/', 'nested_repository'); continue; }
        if (fs.existsSync(path.join(full, '.git'))) { skip(rel + '/', 'nested_repository'); continue; }
        await walk(full, depth + 1); continue;
      }
      if (!e.isFile()) { skip(rel, 'not_a_regular_file'); continue; }
      if (budget.files >= LIMITS.maxFiles) { budget.stopped = true; out.warnings.push('file_limit_reached'); return; }
      budget.files++; out.visited++;
      if (SENSITIVE.test(rel)) { skip(rel, 'sensitive_path'); continue; }
      if (LOCKFILES.test(rel)) { skip(rel, 'lockfile'); continue; }
      const ext = path.extname(e.name).toLowerCase();
      const language = LANG[ext]; const isJsonl = JSONL.has(ext);
      if (!language && !isJsonl) { skip(rel, 'unsupported_file_type'); continue; }
      if (/\.min\.(js|css)$/i.test(e.name)) { skip(rel, 'minified'); continue; }
      let fd = null;
      try {
        fd = fs.openSync(full, 'r');
        const st = fs.fstatSync(fd);
        if (!st.isFile()) { skip(rel, 'not_a_regular_file'); continue; }
        const real = fs.realpathSync.native(full);
        if (!policy.isInside(canonicalRoot, real)) { skip(rel, 'escapes_source_root'); continue; }
        const cap = isJsonl ? LIMITS.maxFileBytes * 8 : LIMITS.maxFileBytes;
        if (st.size > cap) { skip(rel, 'too_large'); continue; }
        if (st.size === 0) { skip(rel, 'empty'); continue; }
        if (budget.bytes + st.size > LIMITS.maxBytesTotal) { budget.stopped = true; out.warnings.push('byte_limit_reached'); return; }
        const buf = Buffer.allocUnsafe(st.size); let off = 0;
        while (off < st.size) { const n = fs.readSync(fd, buf, off, st.size - off, off); if (n <= 0) break; off += n; }
        budget.bytes += off;
        const data = buf.subarray(0, off);
        if ((data[0] === 0xFF && data[1] === 0xFE) || (data[0] === 0xFE && data[1] === 0xFF)) { skip(rel, 'not_utf8'); continue; }   // UTF-16: before the NUL check, which it would trip
        if (data.subarray(0, 8192).includes(0)) { skip(rel, 'binary'); continue; }
        let text; try { text = decoder.decode(data); } catch (_) { skip(rel, 'not_utf8'); continue; }
        text = normalizeText(text);
        const mtime = new Date(st.mtimeMs).toISOString();
        if (isJsonl) { out.jsonl.push({ rel, text, mtime }); continue; }
        const lines = text.split('\n');
        const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
        if (longest > 2000 || text.length / lines.length > 300) { skip(rel, 'minified_or_generated'); continue; }
        if (/@generated|DO NOT EDIT|auto-?generated|generated by/i.test(text.slice(0, 1024))) { skip(rel, 'generated'); continue; }
        out.files.push({ rel, ext, language, text, mtime });
      } catch (_) { skip(rel, 'unreadable'); }
      finally { if (fd != null) { try { fs.closeSync(fd); } catch (_) { /* */ } } }
    }
  }
  await walk(repoDir, 0);
  return out;
}

const repoIdFor = (pathHash, rel) => 'repo_' + crypto.createHash('sha256').update(pathHash + '|' + rel).digest('hex').slice(0, 16);

module.exports = { LIMITS, SKIP_DIRS, LANG, syntaxCheck, normalizeText, discoverRepositories, readRevision, walkRepository, repoIdFor, SENSITIVE };

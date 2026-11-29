'use strict';
/* A14: the OFFLINE dependency cache for Windows Sandbox builds.
 * What it is: a copy of Gradle's `modules-2` folder, produced ONCE from an APP-OWNED template project (cache-template/, not the user's project) in a Sandbox that has network,
 * validated by the host, and kept in <lab>\cache\ro\modules-2. An offline build maps <lab>\cache\ro READ-ONLY into a Sandbox that has NO network and points
 * GRADLE_RO_DEP_CACHE at it (Gradle's supported read-only cache), with --offline. A project that needs anything outside the cache fails (DEPENDENCY_NOT_IN_OFFLINE_CACHE): nothing is fetched.
 * Host-side rules (everything the VM wrote is untrusted data): plain files and folders only (no link, no special file), fixed layout and depth, caps on files and bytes, every file under
 * files-2.1 sits in a folder named by its own SHA-1 (Gradle's naming; recomputed here), and a SHA-256 of the whole tree is recorded in the manifest and re-checked before and after each offline run.
 * Honest limit: the cache holds what Google / Maven Central served over TLS at preparation time; the artifacts have no pinned hashes here. Trust in them is the same as in any Gradle download. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CAP = Object.freeze({ files: 80000, bytes: 4 * 1024 * 1024 * 1024, depth: 12 });
const NAME = /^[A-Za-z0-9_.\-+$@~=,]{1,200}$/;
const SHA1DIR = /^[0-9a-f]{1,40}$/; // Gradle names the folder with BigInteger.toString(16), which drops leading zeros
const META = /^metadata-2\.\d{1,4}$/;
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

function paths(lab) { const root = path.join(lab, 'cache'); return { root, ro: path.join(root, 'ro'), modules: path.join(root, 'ro', 'modules-2'), manifest: path.join(root, 'manifest.json') }; }

/* validate a modules-2 folder. Returns { ok, reason, detail, files, bytes, treeSha256 }. Reads every file once (SHA-256 for the tree, SHA-1 for the folder-name rule). */
function validateTree(modules2, caps) {
  const lim = Object.assign({}, CAP, caps || {});
  const fail = (reason, detail) => ({ ok: false, reason, detail: String(detail || '').slice(0, 120) });
  let st; try { st = fs.lstatSync(modules2); } catch (_) { return fail('CACHE_MISSING', 'no modules-2 folder'); }
  if (!st.isDirectory() || st.isSymbolicLink()) return fail('CACHE_NOT_A_PLAIN_FOLDER', 'modules-2');
  const lines = []; let files = 0; let bytes = 0; let bad = null;
  const top = fs.readdirSync(modules2, { withFileTypes: true });
  if (!top.some((e) => e.name === 'files-2.1' && e.isDirectory())) return fail('CACHE_LAYOUT', 'files-2.1 is missing');
  for (const e of top) { if (!(e.isDirectory() && !e.isSymbolicLink() && (e.name === 'files-2.1' || META.test(e.name)))) return fail('CACHE_LAYOUT', 'unexpected entry ' + e.name); }
  function walk(dir, rel, depth, zone) {
    if (bad) return;
    if (depth > lim.depth) { bad = fail('CACHE_TOO_DEEP', rel); return; }
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { bad = fail('CACHE_UNREADABLE', rel); return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of ents) {
      if (bad) return;
      const p = path.join(dir, e.name); const r = rel + '/' + e.name;
      let s; try { s = fs.lstatSync(p); } catch (_) { bad = fail('CACHE_UNREADABLE', r); return; }
      if (s.isSymbolicLink()) { bad = fail('LINK_IN_CACHE', r); return; }
      if (!NAME.test(e.name)) { bad = fail('CACHE_BAD_NAME', r); return; }
      if (s.isDirectory()) {
        // files-2.1/<group>/<artifact>/<version>/<sha1>/<file>: the fourth level below files-2.1 must be a SHA-1 named folder
        if (zone === 'files' && depth === 4 && !SHA1DIR.test(e.name)) { bad = fail('CACHE_BAD_HASH_FOLDER', r); return; }
        if (zone === 'files' && depth >= 5) { bad = fail('CACHE_FOLDER_TOO_DEEP', r); return; }
        walk(p, r, depth + 1, zone); continue;
      }
      if (!s.isFile()) { bad = fail('SPECIAL_FILE_IN_CACHE', r); return; }
      if (zone === 'files' && depth !== 5) { bad = fail('CACHE_FILE_AT_WRONG_DEPTH', r); return; }
      if (++files > lim.files || (bytes += s.size) > lim.bytes) { bad = fail('CACHE_TOO_LARGE', String(files)); return; }
      const buf = fs.readFileSync(p);
      if (zone === 'files' && crypto.createHash('sha1').update(buf).digest('hex').replace(/^0+(?=.)/, '') !== path.basename(path.dirname(p))) { bad = fail('CACHE_HASH_MISMATCH', r); return; }
      lines.push(r + '|' + s.size + '|' + sha256(buf));
    }
  }
  for (const e of top) { walk(path.join(modules2, e.name), e.name, 1, e.name === 'files-2.1' ? 'files' : 'meta'); if (bad) return bad; }
  if (files === 0) return fail('CACHE_EMPTY', 'no files');
  lines.sort();
  return { ok: true, files, bytes, treeSha256: sha256(lines.join('\n')) };
}

function readManifest(lab) { try { const m = JSON.parse(fs.readFileSync(paths(lab).manifest, 'utf8')); return m && m.version === 1 && /^[0-9a-f]{64}$/.test(m.treeSha256 || '') ? m : null; } catch (_) { return null; } }

/* what the page may see: no path, only facts */
function summary(lab) { const m = readManifest(lab); return m ? { present: true, files: m.files, bytes: m.bytes, preparedAt: m.preparedAt, treeSha256: m.treeSha256 } : { present: false }; }

/* the cache as the host will hand it to a Sandbox: it must exist, validate, and equal the manifest. Returns { ok, reason, manifest } */
function verify(lab) {
  const m = readManifest(lab); if (!m) return { ok: false, reason: 'OFFLINE_CACHE_MISSING' };
  const v = validateTree(paths(lab).modules); if (!v.ok) return { ok: false, reason: 'OFFLINE_CACHE_INVALID', detail: v.reason };
  if (v.treeSha256 !== m.treeSha256) return { ok: false, reason: 'OFFLINE_CACHE_CHANGED', detail: 'the cache differs from its recorded fingerprint' };
  return { ok: true, manifest: m, files: v.files, bytes: v.bytes, treeSha256: v.treeSha256 };
}

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) { const a = path.join(src, e.name), b = path.join(dst, e.name); if (e.isDirectory()) copyTree(a, b); else if (e.isFile()) fs.copyFileSync(a, b); }
}

/* take a validated modules-2 from a job's output into the cache: copy, validate the COPY (not the source: the VM is off, but the copy is what is kept), then swap */
function commit(lab, srcModules2, meta) {
  const p = paths(lab); const v0 = validateTree(srcModules2); if (!v0.ok) return v0;
  const tmp = p.root + '.new', old = p.root + '.old';
  fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(old, { recursive: true, force: true });
  copyTree(srcModules2, path.join(tmp, 'ro', 'modules-2'));
  const v1 = validateTree(path.join(tmp, 'ro', 'modules-2')); if (!v1.ok || v1.treeSha256 !== v0.treeSha256) { fs.rmSync(tmp, { recursive: true, force: true }); return v1.ok ? { ok: false, reason: 'CACHE_COPY_DIFFERS' } : v1; }
  const manifest = Object.assign({ version: 1, preparedAt: new Date().toISOString(), files: v1.files, bytes: v1.bytes, treeSha256: v1.treeSha256 }, meta || {});
  fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 1));
  if (fs.existsSync(p.root)) fs.renameSync(p.root, old);
  fs.renameSync(tmp, p.root); fs.rmSync(old, { recursive: true, force: true });
  return { ok: true, files: v1.files, bytes: v1.bytes, treeSha256: v1.treeSha256, manifest };
}

/* the app-owned template: its files and one hash over them (recorded in the ledger and the manifest) */
const TEMPLATE_DIR = path.join(__dirname, 'cache-template');
function templateFiles() {
  const out = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) out.push(path.relative(TEMPLATE_DIR, p).replace(/\\/g, '/')); } })(TEMPLATE_DIR);
  return out.sort();
}
function templateSha256() { return sha256(templateFiles().map((r) => r + ':' + sha256(fs.readFileSync(path.join(TEMPLATE_DIR, r)))).join('\n')); }

module.exports = { CAP, paths, validateTree, readManifest, summary, verify, commit, copyTree, TEMPLATE_DIR, templateFiles, templateSha256 };

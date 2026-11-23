'use strict';
/* A16 milestone 4: read a project folder as untrusted text and check a spec's claims against it (engine.androidspec.verify.js).
 *
 * This module only READS: it never builds, runs, installs, writes or uses the network. The folder is walked without following links or junctions; only small text files with
 * known extensions are read (through the single-handle reader from the Sandbox host code); build output, caches, repositories and binaries are skipped and counted. The pure verifier
 * runs in an isolated vm context with no Node access and no string evaluation. Nothing here is "verified": the result lists requirements as evidenced, claim-without-evidence,
 * declared-unsupported or planned. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const TEXT_EXT = /\.(kt|java|kts|gradle|xml|properties|pro|md|txt|json|yaml|yml)$/i;
const SKIP_DIRS = new Set(['build', '.gradle', '.git', '.idea', 'node_modules', '.sovereign', '.cxx', 'out']);
const LIMITS = { files: 600, fileBytes: 512 * 1024, totalBytes: 8 * 1024 * 1024, depth: 12 };

function loadVerifier(distDir) {
  const dir = distDir || path.join(__dirname, '..', '..', '..', 'dist');
  const win = { console: { info() { }, warn() { }, error() { }, log() { } } }; win.window = win;
  const ctx = vm.createContext(win, { codeGeneration: { strings: false, wasm: false } });
  for (const f of ['engine.androidspec.js', 'engine.androidspec.verify.js']) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f, timeout: 5000 });
  const A = win.Engine && win.Engine.AndroidSpec;
  if (!A || typeof A.verifyProject !== 'function' || typeof A.validateSpec !== 'function') throw new Error('the verifier did not load');
  return A;
}

/* the project's text files as [{ path, content }], plus what was skipped and why */
function readProjectFiles(dir, o) {
  const lim = Object.assign({}, LIMITS, o && o.limits); const safeRead = require('./sandbox').safeReadFile;
  const files = []; const skipped = { links: 0, binary: 0, large: 0, dirs: 0, overLimit: 0, unreadable: 0 }; let total = 0; let stop = false;
  let rootReal; try { rootReal = fs.realpathSync(dir); } catch (_) { return { ok: false, code: 'NO_PROJECT_FOLDER' }; }
  (function walk(d, depth, rel) {
    if (stop) return; if (depth > lim.depth) { skipped.overLimit++; return; }
    let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { skipped.unreadable++; return; }
    es.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of es) {
      if (stop) return; const p = path.join(d, e.name); const r = rel ? rel + '/' + e.name : e.name; let st; try { st = fs.lstatSync(p); } catch (_) { skipped.unreadable++; continue; }
      if (st.isSymbolicLink()) { skipped.links++; continue; }
      if (st.isDirectory()) { if (SKIP_DIRS.has(e.name)) { skipped.dirs++; continue; } walk(p, depth + 1, r); continue; }
      if (!st.isFile()) continue; if (!TEXT_EXT.test(e.name)) { skipped.binary++; continue; }
      if (st.size > lim.fileBytes) { skipped.large++; continue; }
      if (files.length >= lim.files || total + st.size > lim.totalBytes) { skipped.overLimit++; stop = true; return; }
      const buf = safeRead(p, lim.fileBytes); if (!buf) { skipped.unreadable++; continue; }
      total += buf.length; files.push({ path: r, content: buf.toString('utf8') });
    }
  })(rootReal, 0, '');
  return { ok: true, files, skipped, bytes: total };
}

function verifyProjectDir(dir, spec, o) {
  let A; try { A = (o && o.loadVerifier || loadVerifier)(); } catch (_) { return { status: 'blocked', code: 'VERIFIER_UNAVAILABLE' }; }
  let copy; try { copy = JSON.parse(JSON.stringify(spec)); } catch (_) { return { status: 'blocked', code: 'SPEC_NOT_SERIALIZABLE' }; }
  const rd = readProjectFiles(dir, o); if (!rd.ok) return { status: 'blocked', code: rd.code };
  const rep = A.verifyProject(copy, rd.files);
  return { status: rep.ok ? 'ok' : 'failed', report: JSON.parse(JSON.stringify(rep)), read: { files: rd.files.length, bytes: rd.bytes, skipped: rd.skipped } };
}

module.exports = { loadVerifier, readProjectFiles, verifyProjectDir, LIMITS };

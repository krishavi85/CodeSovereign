'use strict';
/* Files SMS owns (dataset files, later checkpoints and adapters) live under one root: <userData>/modelstudio/. Everything
 * written is atomic (temp file in the same folder, fsync, rename) and everything read back can be verified against a sha256.
 * Callers pass RELATIVE paths only; resolveInside() rejects traversal and links that leave the root. The renderer never
 * names a path: the main process decides every location. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const policy = require('./policy');

function sha256Buf(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function sha256File(file) {
  const h = crypto.createHash('sha256'); const fd = fs.openSync(file, 'r'); const buf = Buffer.allocUnsafe(1 << 20);
  try { let n; while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n)); } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

function createArtifactStore(root) {
  fs.mkdirSync(root, { recursive: true });
  const base = fs.realpathSync.native(root);
  const abs = (rel) => policy.resolveInside(base, rel);

  function atomicWrite(rel, data) {
    const file = abs(rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
    const fd = fs.openSync(tmp, 'wx');
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch (_) { /* */ } throw e; }
    return { rel, bytes: Buffer.byteLength(data), sha256: sha256Buf(Buffer.isBuffer(data) ? data : Buffer.from(data)) };
  }
  // writes that must never replace an existing file (immutable records)
  function writeOnce(rel, data) {
    const file = abs(rel);
    if (fs.existsSync(file)) { const e = new Error('already exists: ' + rel); e.code = 'EXISTS'; throw e; }
    return atomicWrite(rel, data);
  }
  function readText(rel) { return fs.readFileSync(abs(rel), 'utf8'); }
  function exists(rel) { try { return fs.existsSync(abs(rel)); } catch (_) { return false; } }
  function hashOf(rel) { return sha256File(abs(rel)); }
  function readVerified(rel, expected) {
    const buf = fs.readFileSync(abs(rel));
    if (sha256Buf(buf) !== expected) { const e = new Error('integrity check failed: ' + rel); e.code = 'INTEGRITY'; throw e; }
    return buf;
  }
  // publish a fully built staging folder as an immutable folder: one directory rename, then the files are marked read-only
  function commitDir(stagingRel, finalRel) {
    const from = abs(stagingRel), to = abs(finalRel);
    if (fs.existsSync(to)) { const e = new Error('already exists: ' + finalRel); e.code = 'EXISTS'; throw e; }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    for (const f of fs.readdirSync(to)) { try { fs.chmodSync(path.join(to, f), 0o444); } catch (_) { /* best effort; the hash check is the real guarantee */ } }
  }
  function removeStaging(rel) { try { fs.rmSync(abs(rel), { recursive: true, force: true }); } catch (_) { /* */ } }
  function list(rel) { return fs.readdirSync(abs(rel)); }
  return { root: base, abs, atomicWrite, writeOnce, readText, exists, hashOf, readVerified, commitDir, removeStaging, list, sha256Buf, sha256File };
}

module.exports = { createArtifactStore, sha256Buf, sha256File };

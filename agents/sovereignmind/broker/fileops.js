'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* M3.7: the first real privileged tool, a controlled file write.
 *
 *   - Disabled unless config.fileWrite = { enabled: true, workspace: <absolute folder> } and that folder passes the checks in `checkWorkspace`.
 *   - Two tools, authorised separately by the policy (authz.js grants are per tool name): write_workspace_file creates a NEW file and fails if the
 *     target exists; overwrite_workspace_file replaces an EXISTING regular file and fails if it does not exist. Overwrite is only registered when
 *     fileWrite.allowOverwrite is true.
 *   - The policy decision point (authz.js) decides first, from the declared resource. This module then enforces the same boundary again on the real
 *     filesystem; it never trusts the earlier string comparison.
 *   - It runs only after a USER approval for this exact operation (ctx.__approval, set by the guard). A pre-approval, a schedule or any other
 *     unattended path is refused, because Node cannot give handle-relative (openat) access, so the check-then-use gap below is not closed.
 *
 * What is and is not race-resistant (see the report): the content is written to an exclusively-created temporary file in the target directory,
 * then published by link() (create: atomic, never replaces) or rename() (overwrite: atomic replace). A swap of the target path cannot make the write
 * go THROUGH a link (neither call follows one in the final component). The parent-directory components are checked immediately before publication and
 * the published file is verified afterwards, but a directory swapped between that last check and the publish is not prevented on this platform.
 * A failed post-check is reported as a failure, never as success. */

const MAX_NAME = 255;
// M3.14: also superscript digits (COM and LPT followed by U+00B9, U+00B2 or U+00B3), CONIN$ and CONOUT$, a device name followed by spaces before the extension, and bidi/format controls that make a name read differently from its bytes
const RESERVED = new RegExp('^(?:con|prn|aux|nul|conin\\$|conout\\$|com[0-9' + String.fromCharCode(0xb9, 0xb2, 0xb3) + ']|lpt[0-9' + String.fromCharCode(0xb9, 0xb2, 0xb3) + '])[ ]*(?:\\..*)?$', 'i');
const BIDI = new RegExp('[' + String.fromCharCode(0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2066, 0x2067, 0x2068, 0x2069, 0x061c, 0xfeff) + ']');
const BAD_CHARS = /[<>:"|?*\u0000-\u001f]/;
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const ci = process.platform === 'win32' || process.platform === 'darwin';
// M3.15: temporary files carry a keyed tag so that a LATER process can tell its own leftovers from any other file: .m37-<12 hex nonce>-<12 hex tag>.tmp, tag = HMAC(tempKey, nonce).
// Without a tempKey the old untagged name is used and nothing can ever be reconciled by name (reconcileTemps only reports such files, it never removes them).
const TMP_TAGGED = /^\.m37-([0-9a-f]{12})-([0-9a-f]{12})\.tmp$/;
const TMP_LEGACY = /^\.m37-[0-9a-f]{16}\.tmp$/;
const tmpTag = (key, nonce) => crypto.createHmac('sha256', String(key)).update('m37-tmp|' + nonce).digest('hex').slice(0, 12);
// M3.15: folder pinning (Windows). Node has no handle-relative open, so a check of the folder chain followed by a write by path leaves a gap in which the chain could be swapped for a junction.
// What closes it here is a Windows sharing rule, not a Node API: a file opened with NO sharing (libuv's UV_FS_O_EXLOCK, passed as a numeric flag) cannot be deleted, renamed or replaced,
// so neither can the folder that holds it nor any folder above it (rename, delete and delete-then-junction were all refused to a second process on the development machine, see
// docs/agents/M3_15_RACE_RESISTANT_FILE_OPERATIONS.md). safeWrite places such a pin file in the target folder, re-verifies the chain with the pin held, and writes only then.
// It is held until the published file has been read back. Not available off Windows: there the old behaviour (checks by path, narrower window) applies and the result says so.
const UV_FS_O_EXLOCK = 0x10000000;
const PIN_AVAILABLE = process.platform === 'win32';
const inFlight = new Set(); // temp paths of writes running right now in this process
const same = (a, b) => (ci ? String(a).toLowerCase() === String(b).toLowerCase() : a === b);
const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '');

function fail(code, msg, stage) { const e = new Error(msg); e.code = code; e.stage = stage || null; return e; }

/* A workspace is usable only when it is an existing real directory (links resolved), not inside or around the agent's own home. */
function checkWorkspace(workspace, home) {
  if (typeof workspace !== 'string' || !path.isAbsolute(workspace) || /^[\\/]{2}/.test(workspace)) return { ok: false, reason: 'workspace must be an absolute local folder' };
  let real;
  try { real = fs.realpathSync.native(workspace); if (!fs.statSync(real).isDirectory()) return { ok: false, reason: 'workspace is not a folder' }; } catch (_) { return { ok: false, reason: 'workspace does not exist' }; }
  if (path.dirname(real) === real) return { ok: false, reason: 'a drive or filesystem root cannot be the workspace' };
  if (home) {
    let h; try { h = fs.realpathSync.native(home); } catch (_) { h = path.resolve(home); }
    const rel = (a, b) => { const r = path.relative(a, b); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
    if (rel(real, h) || rel(h, real)) return { ok: false, reason: 'workspace overlaps the agent data directory' };
  }
  return { ok: true, real: norm(real) };
}

/* the file name rules for every component below the workspace */
function checkComponent(name) {
  if (!name || name === '.' || name === '..') return 'empty or relative component';
  if (name.length > MAX_NAME) return 'name too long';
  if (BAD_CHARS.test(name)) return 'name contains a character that is not allowed (including ":" and control characters)';
  if (/[. ]$/.test(name)) return 'name ends with a dot or space';
  if (RESERVED.test(name.normalize('NFKC'))) return 'name is a reserved device name';
  if (/~\d/.test(name)) return 'name looks like a short (8.3) alias and is not accepted';
  if (BIDI.test(name)) return 'name contains an invisible or direction-changing character';
  return null;
}

/* lexical resolution of the requested path against the workspace: -> { ok, parts } or { ok:false, reason }. Used by the policy resource hook and by the writer. */
function resolveTarget(workspaceReal, requested) {
  if (typeof requested !== 'string' || !requested.trim() || requested.indexOf('\0') >= 0) return { ok: false, reason: 'invalid path' };
  if (/^[\\/]{2}/.test(requested) || /^[a-z]:[^\\/]/i.test(requested)) return { ok: false, reason: 'network, device and drive-relative paths are not supported' };
  const abs = norm(path.resolve(workspaceReal, requested));
  const rel = path.relative(workspaceReal, abs).replace(/\\/g, '/');
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) return { ok: false, reason: 'the path is outside the authorised workspace' };
  const parts = rel.split('/');
  for (const p of parts) { const bad = checkComponent(p); if (bad) return { ok: false, reason: bad }; }
  if (abs.length > 240) return { ok: false, reason: 'path too long' };
  return { ok: true, parts, abs };
}

/* The write itself. o: { workspace (canonical), path, content, mode: 'create'|'overwrite', maxBytes, extensions[], signal, deadlineMs, hooks:{ beforeCommit(tmp,target) } } .
 * Returns { path, sha256, bytes, mode } or throws an Error with .code and .stage. Nothing outside the workspace is created on any path. */
function safeWrite(o) {
  const t0 = Date.now(), deadline = o.deadlineMs || 5000;
  const tick = (stage) => { if (o.signal && o.signal.aborted) throw fail('ABORTED', 'cancelled', stage); if (Date.now() - t0 > deadline) throw fail('TIME_LIMIT', 'time limit exceeded', stage); };
  if (typeof o.content !== 'string') throw fail('BAD_REQUEST', 'content must be text', 'validate');
  const buf = Buffer.from(o.content, 'utf8');
  if (buf.length > o.maxBytes) throw fail('SIZE_LIMIT', 'content is ' + buf.length + ' bytes; the limit is ' + o.maxBytes, 'validate');
  if (buf.indexOf(0) >= 0) throw fail('BAD_REQUEST', 'binary content is not accepted', 'validate');
  const r = resolveTarget(o.workspace, o.path);
  if (!r.ok) throw fail('PATH_DENIED', r.reason, 'validate');
  const ext = path.extname(r.parts[r.parts.length - 1]).toLowerCase();
  if (o.extensions && o.extensions.length && o.extensions.indexOf(ext) < 0) throw fail('PATH_DENIED', 'file type "' + ext + '" is not allowed here (allowed: ' + o.extensions.join(', ') + ')', 'validate');
  tick('validate');
  // every existing directory component must be a real directory, not a symlink or junction (lstat reports junctions as links); the parent must already exist
  let cur = o.workspace;
  for (let i = 0; i < r.parts.length - 1; i++) {
    cur = cur + '/' + r.parts[i];
    let st; try { st = fs.lstatSync(cur); } catch (_) { throw fail('PATH_DENIED', 'the folder "' + r.parts.slice(0, i + 1).join('/') + '" does not exist (folders are not created)', 'parent'); }
    if (st.isSymbolicLink()) throw fail('PATH_DENIED', 'the folder "' + r.parts.slice(0, i + 1).join('/') + '" is a link; links are not followed', 'parent');
    if (!st.isDirectory()) throw fail('PATH_DENIED', 'a path component is not a folder', 'parent');
  }
  const parent = cur, target = parent + '/' + r.parts[r.parts.length - 1];
  const parentOk = () => { let real; try { real = norm(fs.realpathSync.native(parent)); } catch (_) { return false; } return same(real, parent) && (same(real, o.workspace) || (ci ? real.toLowerCase().startsWith(o.workspace.toLowerCase() + '/') : real.startsWith(o.workspace + '/'))); };
  if (!parentOk()) throw fail('PATH_DENIED', 'the target folder resolves outside the workspace', 'parent');
  let existing = null; try { existing = fs.lstatSync(target); } catch (_) { existing = null; }
  if (o.mode === 'create') { if (existing) throw fail('EXISTS', 'the file already exists; replacing it needs a separate overwrite authorisation', 'target'); }
  else { if (!existing) throw fail('NOT_FOUND', 'there is no file to overwrite', 'target'); if (existing.isSymbolicLink() || !existing.isFile()) throw fail('PATH_DENIED', 'the target is not a regular file', 'target'); }
  tick('target');
  // ---- M3.15: pin the target folder, then verify the chain again with the pin held; nothing is written before this succeeds
  const wantPin = o.pin === 'off' ? false : PIN_AVAILABLE; // 'off' is for tests that compare the old behaviour
  let pinFd = null, pinPath = null;
  const nameFor = () => { const n = crypto.randomBytes(6).toString('hex'); return o.tempKey ? '.m37-' + n + '-' + tmpTag(o.tempKey, n) + '.tmp' : '.m37-' + crypto.randomBytes(8).toString('hex') + '.tmp'; };
  const releasePin = () => { if (pinFd !== null) { try { fs.closeSync(pinFd); } catch (_) { /* */ } pinFd = null; } if (pinPath) { try { fs.unlinkSync(pinPath); } catch (_) { /* leftover pin name only: reconcileTemps removes it */ } inFlight.delete(pinPath); pinPath = null; } };
  if (wantPin) {
    if (o.hooks && o.hooks.beforePin) o.hooks.beforePin(parent);
    const pp = parent + '/' + nameFor();
    inFlight.add(pp);
    try { pinFd = fs.openSync(pp, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | UV_FS_O_EXLOCK, 0o600); } catch (e) { inFlight.delete(pp); throw fail('PIN_FAILED', 'the target folder could not be pinned (' + (e && e.code || 'error') + '); nothing was written', 'pin'); }
    pinPath = pp;
    let realPin = null; try { realPin = norm(fs.realpathSync.native(pp)); } catch (_) { realPin = null; }
    if (!parentOk() || !realPin || !same(realPin, pp)) {
      // the folder was swapped before the pin was placed. The only thing created is this EMPTY pin file; remove it from wherever it really is. No content has been written anywhere.
      const where = realPin; try { fs.closeSync(pinFd); } catch (_) { /* */ } pinFd = null; inFlight.delete(pp); pinPath = null;
      if (where && path.basename(where) === path.basename(pp)) { try { if (fs.statSync(where).size === 0) fs.unlinkSync(where); } catch (_) { /* */ } }
      throw fail('PATH_DENIED', 'the target folder changed while it was being prepared; nothing was written', 'pin');
    }
  }
  const nonce = crypto.randomBytes(6).toString('hex');
  const tmp = parent + '/' + (o.tempKey ? '.m37-' + nonce + '-' + tmpTag(o.tempKey, nonce) + '.tmp' : '.m37-' + crypto.randomBytes(8).toString('hex') + '.tmp');
  let fd = null, published = false;
  inFlight.add(tmp);
  const cleanup = () => { inFlight.delete(tmp); try { if (fd !== null) fs.closeSync(fd); } catch (_) { /* */ } fd = null; if (!published) { try { fs.unlinkSync(tmp); } catch (_) { /* already gone */ } } };
  try {
    if (o.hooks && o.hooks.beforeTemp) o.hooks.beforeTemp(parent); // test hook: the old unprotected window, between the last folder check and the creation of the temp file
    fd = fs.openSync(tmp, 'wx', 0o600); // exclusive: never opens an existing file or a link
    fs.writeSync(fd, buf, 0, buf.length);
    if (!o.noFsync) fs.fsyncSync(fd); // the Node permission model disables fsync, so the broker runs with noFsync: after a power loss the new file may be missing or empty (see the report)
    const id0 = fs.fstatSync(fd, { bigint: true }); // identity of the file we wrote; checked again right before it is published
    // Elsewhere than Windows the file stays open until cleanup: a closed and deleted file's inode number can be reused at once, and a
    // replacement would then pass the identity check below.
    if (process.platform === 'win32') { fs.closeSync(fd); fd = null; }
    tick('write');
    if (o.hooks && o.hooks.beforeCommit) o.hooks.beforeCommit(tmp, target);
    tick('commit');
    if (!parentOk()) throw fail('PATH_DENIED', 'the target folder changed while writing; nothing was published', 'commit');
    { // the temp name must still be the very file we wrote: a regular file, one name, same identity and size (someone with write access to the folder could have replaced it)
      let id1; try { id1 = fs.lstatSync(tmp, { bigint: true }); } catch (_) { throw fail('TEMP_LOST', 'the temporary file was removed by someone else while writing; nothing was published', 'commit'); }
      if (id1.isSymbolicLink() || !id1.isFile() || id1.nlink !== 1n || id1.ino !== id0.ino || id1.size !== id0.size) throw fail('TEMP_SWAPPED', 'the temporary file was replaced by someone else while writing; nothing was published', 'commit');
    }
    if (o.mode === 'create') {
      try { fs.linkSync(tmp, target); } catch (e) { throw fail(e.code === 'EEXIST' ? 'EXISTS' : e.code === 'ENOENT' ? 'TEMP_LOST' : 'FS_UNSUPPORTED', e.code === 'EEXIST' ? 'the file appeared while writing; nothing was replaced' : e.code === 'ENOENT' ? 'the temporary file was removed by someone else while writing; nothing was published' : 'the filesystem refused a safe create (' + e.code + ')', 'commit'); }
      published = true; try { fs.unlinkSync(tmp); } catch (_) { /* leftover temp name only */ }
    } else {
      const again = fs.lstatSync(target);
      if (again.isSymbolicLink() || !again.isFile()) throw fail('PATH_DENIED', 'the target changed into a non-file while writing', 'commit');
      fs.renameSync(tmp, target); published = true;
    }
  } catch (e) { cleanup(); releasePin(); throw e; }
  cleanup();
  // verify what is really on disk: a regular file at the expected place, inside the workspace, with exactly the content that was approved
  let realTarget, back;
  try { // the pin (if any) is still held here, so the folder chain cannot change between the publish and this read-back

    const st = fs.lstatSync(target); if (st.isSymbolicLink() || !st.isFile()) throw fail('VERIFY_FAILED', 'the published target is not a regular file', 'verify');
    realTarget = norm(fs.realpathSync.native(target));
    if (!same(realTarget, target)) throw fail('VERIFY_FAILED', 'the published file resolved to a different path (' + realTarget + ')', 'verify');
    back = fs.readFileSync(target);
  } catch (e) { releasePin(); if (e.code === 'VERIFY_FAILED') throw e; throw fail('VERIFY_FAILED', 'the published file could not be read back', 'verify'); }
  releasePin();
  if (sha(back) !== sha(buf)) {
    // create mode: the name was made by this call, so a name that does not hold the approved content is removed rather than left published
    if (o.mode === 'create') { try { fs.unlinkSync(target); } catch (_) { /* reported below either way */ } }
    throw fail('VERIFY_FAILED', 'the file on disk does not match the approved content' + (o.mode === 'create' ? '; the unverified file was removed' : ''), 'verify');
  }
  return { path: realTarget, sha256: sha(buf), bytes: buf.length, mode: o.mode, pinned: wantPin };
}


/* M3.15: bounded recovery of temporary files left behind by a write that died between creating the temp file and publishing or removing it (a killed broker, a power loss).
 * It removes a file ONLY when ALL of these hold: its name is exactly the tagged temp pattern AND the keyed tag verifies (so it was made by a writer holding the key), it is a
 * regular file reached without following a link or junction, it is not larger than maxBytes, it has not been modified for at least ageMs (a running write finishes in seconds),
 * it is not the temp file of a write running in this process now, and it is unchanged between the check and the removal. Everything else, including files that merely look similar,
 * is reported and left alone. The walk never follows a link or junction, and stops at fixed limits (depth, folders, entries, time) and says so.
 * o: { workspace (canonical), tempKey, ageMs (default 10 min, at least 1 min), now, dryRun, maxBytes, limits: { depth, dirs, entries, ms } }
 * -> { dryRun, ageMs, scanned: { dirs, entries }, found, removed: [{ path, bytes, sha256, kind }], kept: [{ path, why }], truncated: null | 'depth' | 'dirs' | 'entries' | 'time' } */
function reconcileTemps(o) {
  const now = o.now === undefined ? Date.now() : o.now, t0 = Date.now();
  const ageMs = Math.max(60000, Math.min(7 * 86400000, Number(o.ageMs) || 600000)), dryRun = o.dryRun !== false;
  const L = Object.assign({ depth: 8, dirs: 1000, entries: 50000, ms: 3000 }, o.limits || {});
  const out = { dryRun, ageMs, scanned: { dirs: 0, entries: 0 }, found: 0, removed: [], kept: [], truncated: null };
  const keep = (p, why) => { out.found++; if (out.kept.length < 50) out.kept.push({ path: p, why }); };
  if (!o.workspace || !path.isAbsolute(o.workspace)) { out.truncated = null; out.error = 'no workspace'; return out; }
  const queue = [{ dir: norm(o.workspace), depth: 0 }];
  while (queue.length) {
    if (Date.now() - t0 > L.ms) { out.truncated = 'time'; break; }
    const { dir, depth } = queue.shift();
    let st; try { st = fs.lstatSync(dir); } catch (_) { continue; }
    if (st.isSymbolicLink() || !st.isDirectory()) continue;
    let real; try { real = norm(fs.realpathSync.native(dir)); } catch (_) { continue; }
    if (!same(real, dir)) continue; // a junction or a renamed parent: not followed
    out.scanned.dirs++;
    let dh; try { dh = fs.opendirSync(dir); } catch (_) { continue; }
    try {
    for (let e; (e = dh.readSync()) !== null;) {
      if (++out.scanned.entries > L.entries) { out.truncated = 'entries'; queue.length = 0; break; }
      if ((out.scanned.entries & 255) === 0 && Date.now() - t0 > L.ms) { out.truncated = 'time'; queue.length = 0; break; }
      const full = dir + '/' + e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { if (depth + 1 > L.depth) { out.truncated = out.truncated || 'depth'; } else if (out.scanned.dirs + queue.length >= L.dirs) { out.truncated = out.truncated || 'dirs'; } else queue.push({ dir: full, depth: depth + 1 }); continue; }
      const m = e.name.match(TMP_TAGGED);
      if (!m) { if (TMP_LEGACY.test(e.name)) keep(full, 'old untagged temp name: cannot be shown to be ours, left in place'); continue; }
      if (!o.tempKey) { keep(full, 'no temp key configured: cannot verify, left in place'); continue; }
      const want = Buffer.from(tmpTag(o.tempKey, m[1])), got = Buffer.from(m[2]);
      if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) { keep(full, 'tag does not verify: not made by this installation, left in place'); continue; }
      let fst; try { fst = fs.lstatSync(full); } catch (_) { continue; }
      if (fst.isSymbolicLink() || !fst.isFile()) { keep(full, 'not a regular file, left in place'); continue; }
      if (inFlight.has(full)) { keep(full, 'a write is using it right now'); continue; }
      if (o.maxBytes && fst.size > o.maxBytes) { keep(full, 'larger than the write limit, left in place'); continue; }
      if (now - fst.mtimeMs < ageMs) { keep(full, 'too recent (' + Math.round((now - fst.mtimeMs) / 1000) + ' s old; needs ' + Math.round(ageMs / 1000) + ' s)'); continue; }
      let digest = null; try { digest = sha(fs.readFileSync(full)).slice(0, 16); } catch (_) { keep(full, 'could not be read, left in place'); continue; }
      const kind = fst.nlink > 1 ? 'duplicate name of a published file (its content stays at the published name)' : 'unpublished leftover (this content was never published)';
      if (dryRun) { out.found++; out.removed.push({ path: full, bytes: fst.size, sha256: digest, kind, wouldRemove: true }); continue; }
      try {
        const again = fs.lstatSync(full);
        if (again.isSymbolicLink() || !again.isFile() || again.size !== fst.size || again.mtimeMs !== fst.mtimeMs || again.ino !== fst.ino) { keep(full, 'changed while it was being checked, left in place'); continue; }
        fs.unlinkSync(full); out.found++; out.removed.push({ path: full, bytes: fst.size, sha256: digest, kind });
      } catch (err) { keep(full, 'could not be removed (' + (err && err.code || 'error') + '), left in place'); }
    }
    } finally { try { dh.closeSync(); } catch (_) { /* */ } }
  }
  return out;
}

/* M3.12 pre-approval feasibility: the read-only part of safeWrite's validation, run BEFORE the user is asked and again after the approval. It creates, opens for
 * writing and changes nothing. It is not a substitute for the checks safeWrite makes when it runs (the filesystem can change between the two).
 * o: { workspace, path, content, mode, maxBytes, extensions } -> { ok: true } | { ok: false, code, stage, reason } */
function precheck(o) {
  const no = (code, reason, stage) => ({ ok: false, code, stage, reason });
  const ws = checkWorkspace(o.workspace);
  if (!ws.ok) return no('WORKSPACE', 'the workspace is not usable: ' + ws.reason, 'workspace');
  if (typeof o.content !== 'string') return no('BAD_REQUEST', 'content must be text', 'validate');
  const buf = Buffer.from(o.content, 'utf8');
  if (buf.length > o.maxBytes) return no('SIZE_LIMIT', 'content is ' + buf.length + ' bytes; the limit is ' + o.maxBytes, 'validate');
  if (buf.indexOf(0) >= 0) return no('BAD_REQUEST', 'binary content is not accepted', 'validate');
  const r = resolveTarget(o.workspace, o.path);
  if (!r.ok) return no('PATH_DENIED', r.reason, 'validate');
  const ext = path.extname(r.parts[r.parts.length - 1]).toLowerCase();
  if (o.extensions && o.extensions.length && o.extensions.indexOf(ext) < 0) return no('PATH_DENIED', 'file type "' + ext + '" is not allowed here (allowed: ' + o.extensions.join(', ') + ')', 'validate');
  let cur = o.workspace;
  for (let i = 0; i < r.parts.length - 1; i++) {
    cur = cur + '/' + r.parts[i];
    let st; try { st = fs.lstatSync(cur); } catch (_) { return no('PATH_DENIED', 'the folder "' + r.parts.slice(0, i + 1).join('/') + '" does not exist (folders are not created)', 'parent'); }
    if (st.isSymbolicLink()) return no('PATH_DENIED', 'the folder "' + r.parts.slice(0, i + 1).join('/') + '" is a link; links are not followed', 'parent');
    if (!st.isDirectory()) return no('PATH_DENIED', 'a path component is not a folder', 'parent');
  }
  let real; try { real = norm(fs.realpathSync.native(cur)); } catch (_) { return no('PATH_DENIED', 'the target folder cannot be resolved', 'parent'); }
  const inside = same(real, o.workspace) || (ci ? real.toLowerCase().startsWith(o.workspace.toLowerCase() + '/') : real.startsWith(o.workspace + '/'));
  if (!same(real, cur) || !inside) return no('PATH_DENIED', 'the target folder resolves outside the workspace', 'parent');
  const target = cur + '/' + r.parts[r.parts.length - 1];
  let existing = null; try { existing = fs.lstatSync(target); } catch (_) { existing = null; }
  if (o.mode === 'create') { if (existing) return no('EXISTS', 'the file already exists; replacing it needs a separate overwrite authorisation', 'target'); }
  else { if (!existing) return no('NOT_FOUND', 'there is no file to overwrite', 'target'); if (existing.isSymbolicLink() || !existing.isFile()) return no('PATH_DENIED', 'the target is not a regular file', 'target'); }
  return { ok: true };
}

module.exports = { reconcileTemps, TMP_TAGGED, precheck, safeWrite, checkWorkspace, resolveTarget, checkComponent };

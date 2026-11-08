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
  const tmp = parent + '/.m37-' + crypto.randomBytes(8).toString('hex') + '.tmp';
  let fd = null, published = false;
  const cleanup = () => { try { if (fd !== null) fs.closeSync(fd); } catch (_) { /* */ } fd = null; if (!published) { try { fs.unlinkSync(tmp); } catch (_) { /* already gone */ } } };
  try {
    fd = fs.openSync(tmp, 'wx', 0o600); // exclusive: never opens an existing file or a link
    fs.writeSync(fd, buf, 0, buf.length);
    if (!o.noFsync) fs.fsyncSync(fd); // the Node permission model disables fsync, so the broker runs with noFsync: after a power loss the new file may be missing or empty (see the report)
    fs.closeSync(fd); fd = null;
    tick('write');
    if (o.hooks && o.hooks.beforeCommit) o.hooks.beforeCommit(tmp, target);
    tick('commit');
    if (!parentOk()) throw fail('PATH_DENIED', 'the target folder changed while writing; nothing was published', 'commit');
    if (o.mode === 'create') {
      try { fs.linkSync(tmp, target); } catch (e) { throw fail(e.code === 'EEXIST' ? 'EXISTS' : 'FS_UNSUPPORTED', e.code === 'EEXIST' ? 'the file appeared while writing; nothing was replaced' : 'the filesystem refused a safe create (' + e.code + ')', 'commit'); }
      published = true; try { fs.unlinkSync(tmp); } catch (_) { /* leftover temp name only */ }
    } else {
      const again = fs.lstatSync(target);
      if (again.isSymbolicLink() || !again.isFile()) throw fail('PATH_DENIED', 'the target changed into a non-file while writing', 'commit');
      fs.renameSync(tmp, target); published = true;
    }
  } catch (e) { cleanup(); throw e; }
  cleanup();
  // verify what is really on disk: a regular file at the expected place, inside the workspace, with exactly the content that was approved
  let realTarget, back;
  try {
    const st = fs.lstatSync(target); if (st.isSymbolicLink() || !st.isFile()) throw fail('VERIFY_FAILED', 'the published target is not a regular file', 'verify');
    realTarget = norm(fs.realpathSync.native(target));
    if (!same(realTarget, target)) throw fail('VERIFY_FAILED', 'the published file resolved to a different path (' + realTarget + ')', 'verify');
    back = fs.readFileSync(target);
  } catch (e) { if (e.code === 'VERIFY_FAILED') throw e; throw fail('VERIFY_FAILED', 'the published file could not be read back', 'verify'); }
  if (sha(back) !== sha(buf)) throw fail('VERIFY_FAILED', 'the file on disk does not match the approved content', 'verify');
  return { path: realTarget, sha256: sha(buf), bytes: buf.length, mode: o.mode };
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

module.exports = { precheck, safeWrite, checkWorkspace, resolveTarget, checkComponent };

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
const RESERVED = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i;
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
  if (RESERVED.test(name)) return 'name is a reserved device name';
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
    fs.writeSync(fd, buf, 0, buf.length); fs.fsyncSync(fd); fs.closeSync(fd); fd = null;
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

const PARAMS = (maxBytes) => ({ type: 'object', properties: { path: { type: 'string', minLength: 1, maxLength: 240, description: 'file path inside the authorised workspace (relative to it, or absolute)' }, content: { type: 'string', maxLength: maxBytes, description: 'the complete text of the file' } }, required: ['path', 'content'] });

/* -> tool definitions for the registry. cfg: { workspace (canonical), maxBytes, extensions, allowOverwrite, deadlineMs, hooks } */
function createFileWriteTools(cfg) {
  const maxBytes = cfg.maxBytes || 65536, extensions = cfg.extensions || ['.txt', '.md', '.json', '.csv'];
  const make = (name, mode, description) => ({
    name, perm: 'own', effect: 'file', timeoutMs: 15000, description,
    parameters: PARAMS(maxBytes),
    // the policy decides on this resource: the lexical target inside the workspace (the policy then resolves links itself)
    resource(a) { const r = resolveTarget(cfg.workspace, a && a.path); if (!r.ok) throw new Error(r.reason); return [r.abs]; },
    run(a, ctx) {
      const ap = ctx && ctx.__approval;
      if (!ap || ap.by !== 'user') { ctx && (ctx.__detail = { stage: 'approval', target: String(a.path).slice(0, 200) }); throw fail('UNATTENDED', 'a file write runs only after the user approves this exact operation; unattended or pre-approved execution is refused', 'approval'); }
      try {
        const out = safeWrite({ workspace: cfg.workspace, path: a.path, content: a.content, mode, maxBytes, extensions, signal: ctx && ctx.signal, deadlineMs: cfg.deadlineMs, hooks: cfg.hooks });
        if (ctx) ctx.__detail = { path: out.path, sha256: out.sha256, bytes: out.bytes, mode: out.mode, approvalRef: ap.ref || null };
        return (mode === 'create' ? 'Created ' : 'Replaced ') + out.path + ' (' + out.bytes + ' bytes, sha256 ' + out.sha256.slice(0, 16) + '). The file was read back and matches.';
      } catch (e) { if (ctx) ctx.__detail = { stage: e.stage || 'write', target: String(a.path).slice(0, 200), error: String(e.code || 'ERROR') }; if (e.code === 'PATH_DENIED') throw Object.assign(new Error('nothing was written: ' + e.message), { code: 'PATH_DENIED' }); throw new Error('nothing was reported as written: ' + e.message); }
    },
    // independent check after the call: read the file back and compare it with what the user approved
    verify(a) {
      try { const r = resolveTarget(cfg.workspace, a.path); if (!r.ok) return { verified: false }; return { verified: sha(fs.readFileSync(r.abs)) === sha(Buffer.from(a.content, 'utf8')), source: 'filesystem read-back' }; } catch (_) { return { verified: false, source: 'filesystem read-back' }; }
    },
    facts(a) { const r = resolveTarget(cfg.workspace, a.path); return r.ok ? [{ effect: 'file', holds: true, subject: r.abs }] : []; }
  });
  const tools = [make('write_workspace_file', 'create', 'Create a NEW text file inside the authorised workspace. The user is asked to approve every write. Fails if the file already exists. Nothing is written unless the result says it was.')];
  if (cfg.allowOverwrite === true) tools.push(make('overwrite_workspace_file', 'overwrite', 'Replace the text of an EXISTING file inside the authorised workspace. Needs its own authorisation and the user\'s approval. Fails if the file does not exist.'));
  return tools;
}

module.exports = { createFileWriteTools, safeWrite, checkWorkspace, resolveTarget, checkComponent };

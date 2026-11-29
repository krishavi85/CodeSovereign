'use strict';
/* Re-validation of a Dual-Brain patch proposal against the OPEN project by the application's own workspace guard (DB-5.7, condition C3).
 *
 * The contract's safePath is a prefilter on the shape of a name. It knows nothing about the disk. Before a proposal may become an editor proposal, each
 * file is judged here against the real workspace: the guard in workspace.js (lexical containment + the deepest existing ancestor resolved through the
 * real file system, which is what stops a symlink or junction shipped in an untrusted repository), plus rules a name filter cannot know:
 *   - protected folders (.git, node_modules ...), `..`, drive letters, backslash tricks: refused again here, independently of the contract
 *   - NO link anywhere on the way to the file (a symlink or junction, even one that points back inside the project, is refused: a write through it is not
 *     a write to the place the person sees)
 *   - `create` must not exist (an overwrite is a `replace`), `replace` must exist and be a regular file
 *   - two files that are the same file on Windows (case-insensitive) in one proposal, binary content, oversize content
 * It is READ-ONLY: it touches nothing, and its answer carries workspace-relative names and fixed reason codes, never an absolute path and never file content.
 * It is a PREFLIGHT. The authority at write time is still the guard inside workspace.writeFile (which re-applies resolveInside on every write); a file can
 * change between this check and the write, so a pass here is never a permission. */
const fs = require('fs');
const path = require('path');

const REASONS = {
  ok: 'passes the workspace guard',
  no_workspace: 'no project is open',
  invalid_path: 'the name is not a plain relative path inside the project',
  protected_directory: 'the file is inside a protected folder (.git, node_modules ...)',
  escapes_workspace: 'the path leaves the project',
  through_link: 'the path leads out of the project through a symlink or junction',
  link_in_path: 'a symlink or junction lies on the way to the file',
  target_is_link: 'the file itself is a symlink or junction',
  already_exists: 'the file already exists (an overwrite must be a replace)',
  does_not_exist: 'the file does not exist (a replace needs an existing file)',
  not_a_file: 'the target exists but is not a regular file',
  duplicate_target: 'two files in this proposal are the same file on Windows (case-insensitive)',
  binary_content: 'the content is not text',
  too_large: 'the content is larger than the editor accepts',
  unreadable: 'the file system could not be inspected for this path'
};
const MAX_FILES = 10;

function checkProposal(changes, ws, opts) {
  const list = Array.isArray(changes) ? changes.slice(0, MAX_FILES) : [];
  const root = ws && typeof ws.getRoot === 'function' ? ws.getRoot() : null;
  const maxBytes = (opts && opts.maxBytes) || (ws && ws.TEXT_MAX_BYTES) || 1048576;
  const files = []; const seen = new Set();
  const verdict = (target, code) => { files.push({ target: String(target == null ? '' : target).slice(0, 200), status: code === 'ok' ? 'ok' : 'rejected', code, reason: REASONS[code] }); };
  if (!root) { for (const c of list) verdict(c && c.target, 'no_workspace'); return { workspaceOpen: false, ok: false, files }; }

  for (const c of list) {
    const target = c && typeof c.target === 'string' ? c.target : '';
    try {
      // 1. shape, independent of the contract: no backslash, no drive letter or UNC, no empty/dot/dotdot segment
      if (!target || /[\\:\0]/.test(target) || target.startsWith('/') || target.split('/').some((s) => s === '' || s === '.' || s === '..')) { verdict(target, 'invalid_path'); continue; }
      const key = target.toLowerCase();
      if (seen.has(key)) { verdict(target, 'duplicate_target'); continue; }
      seen.add(key);
      // 2. protected folders
      let protectedDir = false; try { protectedDir = ws.isProtected('/' + target); } catch (_) { protectedDir = true; }
      if (protectedDir) { verdict(target, 'protected_directory'); continue; }
      // 3. the workspace's own guard (lexical, then the real file system)
      let abs;
      try { abs = ws.resolveInside('/' + target); }
      catch (e) { verdict(target, /through a link/i.test(String(e && e.message)) ? 'through_link' : /escapes/i.test(String(e && e.message)) ? 'escapes_workspace' : 'invalid_path'); continue; }
      // 4. no link on the way, and not the file itself (every existing component, from the root down)
      const segs = target.split('/'); let cur = root; let linked = null; let leaf = null;
      for (let i = 0; i < segs.length; i++) {
        cur = path.join(cur, segs[i]); let st = null;
        try { st = fs.lstatSync(cur); } catch (e) { if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) break; verdict(target, 'unreadable'); linked = 'done'; break; }
        if (st.isSymbolicLink()) { linked = i === segs.length - 1 ? 'target_is_link' : 'link_in_path'; break; }
        if (i === segs.length - 1) leaf = st;
      }
      if (linked === 'done') continue;
      if (linked) { verdict(target, linked); continue; }
      // 5. create / replace semantics
      const op = c.op;
      if (op === 'create' && leaf) { verdict(target, 'already_exists'); continue; }
      if (op === 'replace' && !leaf) { verdict(target, 'does_not_exist'); continue; }
      if (leaf && !leaf.isFile()) { verdict(target, 'not_a_file'); continue; }
      // 6. content
      const content = typeof c.content === 'string' ? c.content : '';
      if (content.indexOf('\u0000') >= 0) { verdict(target, 'binary_content'); continue; }
      if (Buffer.byteLength(content, 'utf8') > maxBytes) { verdict(target, 'too_large'); continue; }
      verdict(target, 'ok');
    } catch (_) { verdict(target, 'unreadable'); }
  }
  return { workspaceOpen: true, ok: files.length > 0 && files.every((f) => f.status === 'ok'), files };
}

module.exports = { checkProposal, REASONS };

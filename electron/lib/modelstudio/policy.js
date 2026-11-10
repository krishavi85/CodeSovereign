'use strict';
/* Model Studio policy: path confinement, forbidden options, network default-deny. Application-level controls. */
const fs = require('fs');
const os = require('os');
const path = require('path');

const WIN = process.platform === 'win32';
const fold = (p) => (WIN ? p.toLowerCase() : p);

function err(code, msg) { const e = new Error(msg); e.code = code; return e; }

// true when `child` is `root` or lies under it (both already canonical)
function isInside(root, child) {
  const rel = path.relative(fold(root), fold(child));
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

// A folder the user picked: must exist, be a directory, and be neither a filesystem root nor the home directory itself.
function canonicalDir(p) {
  if (typeof p !== 'string' || !p || p.includes('\0')) throw err('BAD_PATH', 'not a usable folder path');
  let real;
  try { real = fs.realpathSync.native(p); } catch (_) { throw err('BAD_PATH', 'the folder does not exist'); }
  if (!fs.statSync(real).isDirectory()) throw err('BAD_PATH', 'not a folder');
  if (path.parse(real).root === real) throw err('BAD_PATH', 'a drive or filesystem root cannot be a dataset source');
  let home = null; try { home = fs.realpathSync.native(os.homedir()); } catch (_) { /* */ }
  if (home && fold(home) === fold(real)) throw err('BAD_PATH', 'your whole home folder cannot be a dataset source; choose a project folder');
  return real;
}

// A relative path coming from data (a manifest, a registry row, a request). Never absolute, never upward, never a drive.
function safeRelPath(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 400 || rel.includes('\0')) throw err('BAD_PATH', 'bad relative path');
  const n = rel.replace(/\\/g, '/');
  if (n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.startsWith('//')) throw err('BAD_PATH', 'absolute paths are not accepted');
  const parts = n.split('/');
  if (parts.some((s) => s === '..' || s === '' || s === '.')) throw err('BAD_PATH', 'path traversal is not accepted');
  if (WIN && parts.some((s) => /[<>:"|?*]/.test(s) || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s) || /[. ]$/.test(s))) throw err('BAD_PATH', 'not a valid file name');
  return parts.join('/');
}

// resolve a relative path under `root`, then re-check on the real path (a link inside the tree must not lead out of it)
function resolveInside(root, rel) {
  const target = path.resolve(root, safeRelPath(rel));
  if (!isInside(root, target)) throw err('BAD_PATH', 'path escapes its folder');
  // the target may not exist yet: resolve its nearest existing ancestor (links included) and re-append the missing tail
  let real = null; let probe = target; const tail = [];
  for (let i = 0; i < 64 && real === null; i++) {
    try { real = path.join(fs.realpathSync.native(probe), ...tail.reverse()); }
    catch (_) { tail.push(path.basename(probe)); const up = path.dirname(probe); if (up === probe) break; probe = up; }
  }
  if (real === null) throw err('BAD_PATH', 'path cannot be resolved');
  if (!isInside(fs.realpathSync.native(root), real)) throw err('BAD_PATH', 'a link leads outside the folder');
  return target;
}

/* Options a request may never carry, at any depth. The IPC schemas already reject unknown properties; this is the second,
 * independent check used on anything that becomes a job configuration. */
const FORBIDDEN_KEYS = ['trust_remote_code', 'trustremotecode', 'executable', 'exe', 'command', 'cmd', 'args', 'argv', 'shell', 'cwd', 'env', 'output_dir', 'outputdir', 'outputpath', 'output_path', 'out_dir', 'script', 'pythonpath', 'python', 'url', 'urls', 'endpoint', 'proxy', 'hf_token', 'token', 'api_key', 'apikey', 'path', 'dir', 'folder'];
function findForbidden(obj, at, depth) {
  at = at || '$'; depth = depth || 0;
  if (depth > 6 || obj === null || typeof obj !== 'object') return null;
  for (const k of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.includes(k.toLowerCase().replace(/[-\s]/g, '_')) || FORBIDDEN_KEYS.includes(k.toLowerCase())) return at + '.' + k;
    const sub = findForbidden(obj[k], at + '.' + k, depth + 1);
    if (sub) return sub;
  }
  return null;
}

/* Network: default-deny. PR 1 and PR 2 make no network request at all (datasets are local folders). The training worker added
 * in a later PR must be started with `workers: 'deny'`; any allowlist entry would need a policy change AND a user approval. */
const NETWORK = Object.freeze({ default: 'deny', workers: 'deny', datasetFactory: 'deny', telemetry: 'local-only', allowlist: Object.freeze([]) });
function networkAllowed(purpose) { return NETWORK.allowlist.includes(String(purpose)); }

module.exports = { isInside, canonicalDir, safeRelPath, resolveInside, findForbidden, FORBIDDEN_KEYS, NETWORK, networkAllowed, err };

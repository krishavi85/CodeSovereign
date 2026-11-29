'use strict';
/* A15: who ran this? The host-owned execution ledger records, in every "started" entry, which CodeSovereign process started the Sandbox:
 *   kind 'packaged-electron'  the installed/unpacked app (CodeSovereign.exe; the app.asar archive is hashed too)
 *   kind 'electron-dev'       `electron .` from a source checkout
 *   kind 'cli-node'           a script run with node (for example scripts/android/sandbox/offline-live.js)
 * plus the version, the SHA-256 of the executable (and of the archive or script), and for source runs the git revision read from the .git folder (no process is spawned).
 * It is evidence about the host process, not a signature: anything that can edit the ledger file can edit this too; the hash chain only makes later edits detectable.
 * Failing to collect it never stops a build: the entry then says `error`. Paths are reduced to file names. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const memo = new Map();
function sha256File(p) {
  let st; try { st = fs.statSync(p); } catch (_) { return null; }
  if (!st.isFile()) return null;
  const key = p + '|' + st.size + '|' + Math.round(st.mtimeMs); if (memo.has(key)) return memo.get(key);
  const h = crypto.createHash('sha256'); let fd; try { fd = fs.openSync(p, 'r'); } catch (_) { return null; } const buf = Buffer.alloc(4 * 1024 * 1024);
  try { let n; while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n)); } catch (_) { return null; } finally { fs.closeSync(fd); }
  const r = { sha256: h.digest('hex'), bytes: st.size }; memo.set(key, r); return r;
}

/* the git commit of a source checkout, read from files (works for a linked worktree, where .git is a file); null when there is none (packaged app) */
function gitRevision(startDir) {
  let dir = path.resolve(startDir);
  for (let i = 0; i < 8; i++) {
    const g = path.join(dir, '.git'); let st; try { st = fs.statSync(g); } catch (_) { st = null; }
    if (st) {
      try {
        let gitdir = g; if (st.isFile()) { const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(g, 'utf8')); if (!m) return null; gitdir = path.resolve(dir, m[1].trim()); }
        let common = gitdir; try { const c = fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim(); common = path.resolve(gitdir, c); } catch (_) { /* not a linked worktree */ }
        const head = fs.readFileSync(path.join(gitdir, 'HEAD'), 'utf8').trim();
        if (!head.startsWith('ref:')) return /^[0-9a-f]{40}$/.test(head) ? { commit: head, branch: null } : null;
        const ref = head.slice(4).trim(); let commit = null;
        for (const base of [gitdir, common]) { try { const v = fs.readFileSync(path.join(base, ref), 'utf8').trim(); if (/^[0-9a-f]{40}$/.test(v)) { commit = v; break; } } catch (_) { /* next */ } }
        if (!commit) { try { const pr = fs.readFileSync(path.join(common, 'packed-refs'), 'utf8').split('\n'); const l = pr.find((x) => x.endsWith(' ' + ref)); if (l) commit = l.split(' ')[0]; } catch (_) { /* none */ } }
        return commit ? { commit, branch: ref.replace(/^refs\/heads\//, '') } : null;
      } catch (_) { return null; }
    }
    const up = path.dirname(dir); if (up === dir) break; dir = up;
  }
  return null;
}

function collect(o) {
  o = o || {};
  const proc = o.process || process; const appRoot = o.appRoot || path.join(__dirname, '..', '..', '..');
  const electron = !!(proc.versions && proc.versions.electron);
  const kind = electron ? (proc.defaultApp ? 'electron-dev' : 'packaged-electron') : 'cli-node';
  let pkg = {}; try { pkg = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8')); } catch (_) { /* unknown */ }
  const out = { kind, appName: pkg.productName || pkg.name || null, appVersion: pkg.version || null, nodeVersion: proc.versions && proc.versions.node || null, electronVersion: electron ? proc.versions.electron : null, platform: proc.platform, arch: proc.arch };
  const exe = sha256File(proc.execPath); out.executable = { name: path.basename(String(proc.execPath || '')), sha256: exe && exe.sha256, bytes: exe && exe.bytes };
  if (kind === 'packaged-electron') {
    const asar = proc.resourcesPath ? sha256File(path.join(proc.resourcesPath, 'app.asar')) : null; out.asar = asar ? { sha256: asar.sha256, bytes: asar.bytes } : null; out.source = null;
  } else {
    const script = proc.argv && proc.argv[1] ? sha256File(path.resolve(proc.argv[1])) : null; const sp = proc.argv && proc.argv[1] ? path.resolve(proc.argv[1]) : '';
    out.entryScript = script ? { name: sp.startsWith(appRoot) ? path.relative(appRoot, sp).split(path.sep).join('/') : path.basename(sp), sha256: script.sha256 } : null;
    out.source = gitRevision(appRoot);
  }
  return out;
}
const safeCollect = (o) => { try { return collect(o); } catch (e) { return { error: String(e && e.code || e && e.message || e).slice(0, 80) }; } };

module.exports = { collect, safeCollect, gitRevision, sha256File };

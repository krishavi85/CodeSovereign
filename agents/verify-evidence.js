'use strict';
/* Checks that an acceptance/evaluation evidence file was produced by the source it claims.
 *   node agents/verify-evidence.js <evidence.json> [--rev <commit>]
 * Recomputes the SHA-256 over agents/** (relative path, NUL, bytes; sorted) from the working tree, or from a git revision with --rev,
 * and compares it with evidence.sourceDigest.sha256. Exit 0 = match. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

function digestTree(dir) {
  const files = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } })(dir);
  const h = crypto.createHash('sha256');
  files.sort().forEach((f) => { h.update(path.relative(dir, f).split(path.sep).join('/') + '\0'); h.update(fs.readFileSync(f)); });
  return { sha256: h.digest('hex'), files: files.length };
}

function digestRev(rev, repo) {
  const ls = spawnSync('git', ['ls-tree', '-r', '--name-only', rev, 'agents'], { cwd: repo, encoding: 'utf8' });
  if (ls.status !== 0) throw new Error('git ls-tree failed: ' + ls.stderr);
  const names = ls.stdout.split('\n').filter(Boolean).sort();
  const h = crypto.createHash('sha256');
  for (const n of names) {
    const b = spawnSync('git', ['show', rev + ':' + n], { cwd: repo, maxBuffer: 64 * 1024 * 1024 });
    if (b.status !== 0) throw new Error('git show failed for ' + n);
    h.update(n.replace(/^agents\//, '') + '\0'); h.update(b.stdout);
  }
  return { sha256: h.digest('hex'), files: names.length };
}

function main(argv) {
  const file = argv[0];
  const ri = argv.indexOf('--rev');
  if (!file) { process.stderr.write('usage: verify-evidence.js <evidence.json> [--rev <commit>]\n'); return 2; }
  const ev = JSON.parse(fs.readFileSync(file, 'utf8'));
  const want = ev.sourceDigest && ev.sourceDigest.sha256;
  if (!want) { process.stdout.write('evidence has no sourceDigest\n'); return 2; }
  const repo = path.join(__dirname, '..');
  const got = ri >= 0 ? digestRev(argv[ri + 1], repo) : digestTree(__dirname);
  const ok = got.sha256 === want;
  process.stdout.write((ok ? 'MATCH' : 'MISMATCH') + ' evidence ' + want.slice(0, 12) + ' (' + ev.sourceDigest.files + ' files) vs ' + (ri >= 0 ? 'revision ' + argv[ri + 1] : 'working tree') + ' ' + got.sha256.slice(0, 12) + ' (' + got.files + ' files)\n');
  return ok ? 0 : 1;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
module.exports = { digestTree, digestRev };

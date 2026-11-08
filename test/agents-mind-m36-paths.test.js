'use strict';
/* M3.6 final gate: file-path authorization against real directories (drive-letter case, relative paths, traversal, junctions, symlinks, UNC, device and
 * stream paths). Cases that need a privilege the machine does not grant (symlinks on Windows) are reported as skipped, not passed. */
const fs = require('fs'), os = require('os'), path = require('path');
const { createAuthz } = require('../agents/sovereignmind/authz');

module.exports = async function (t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'm36-paths-')));
  const ws = path.join(base, 'ws'), outside = path.join(base, 'outside'), inside = path.join(ws, 'proj');
  fs.mkdirSync(inside, { recursive: true }); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
  const fwd = (p) => p.replace(/\\/g, '/');
  const pol = (extra) => Object.assign({ version: 1, user: 'u', agents: ['a'], sandbox: { effects: ['file'] }, workspace: { roots: [ws], hosts: [] },
    grants: [{ id: 'g', tool: 'write_file', effect: 'file', resources: ['file:' + fwd(inside) + '/*'], approval: 'none' }] }, extra || {});
  const az = createAuthz(pol(), { defaultUser: 'u' });
  const tool = { name: 'write_file', perm: 'own', effect: 'file' };
  const dec = (p) => { const d = az.decide({ tool, args: { path: p }, sessionId: 's', runId: 'r', ctx: { agent: 'a' }, via: 'interactive' }); if (d.release) az.release(d); return d.decision; };
  const link = (target, at, type) => { try { fs.symlinkSync(target, at, type); return true; } catch (_) { return false; } };

  t.ok('m36 paths: a file inside the granted folder is allowed (absolute, and relative to the working directory)', dec(path.join(inside, 'a.txt')) === 'allow' && dec(path.relative(process.cwd(), path.join(inside, 'a.txt'))) === 'allow');
  t.ok('m36 paths: a file outside the granted folder and one beside it are denied', dec(path.join(outside, 'secret.txt')) === 'deny' && dec(path.join(ws, 'other.txt')) === 'deny');
  t.ok('m36 paths: ".." traversal out of the granted folder is denied, and traversal that stays inside is allowed', dec(path.join(inside, '..', '..', 'outside', 'secret.txt')) === 'deny' && dec(inside + path.sep + 'x' + path.sep + '..' + path.sep + 'a.txt') === 'allow');
  t.ok('m36 paths: a sibling folder with the same name prefix is not inside the grant', dec(inside + '-evil' + path.sep + 'a.txt') === 'deny');
  if (process.platform === 'win32') {
    const flip = (s) => (s[0] === s[0].toUpperCase() ? s[0].toLowerCase() : s[0].toUpperCase()) + s.slice(1);
    t.ok('m36 paths: drive-letter and folder case differences and mixed separators still match the grant (Windows)', dec(flip(path.join(inside, 'a.txt'))) === 'allow' && dec(path.join(inside, 'a.txt').toUpperCase()) === 'allow' && dec(fwd(path.join(inside, 'a.txt'))) === 'allow');
    t.ok('m36 paths: UNC, device and alternate-data-stream paths are refused, not guessed at (Windows)', dec('\\\\localhost\\c$\\x.txt') === 'deny' && dec('//server/share/x.txt') === 'deny' && dec('\\\\?\\' + path.join(inside, 'a.txt')) === 'deny' && dec('\\\\.\\' + path.join(inside, 'a.txt')) === 'deny' && dec(path.join(inside, 'a.txt') + ':stream') === 'deny');
    t.ok('m36 paths: a drive-relative path (C:foo) is refused (Windows)', dec('C:foo.txt') === 'deny');
  }
  t.ok('m36 paths: a NUL byte in a path is refused', dec(path.join(inside, 'a.txt\0.png')) === 'deny');
  // links: a junction (or symlink) inside the granted folder that points outside must not carry the grant with it
  const jn = path.join(inside, 'jn');
  if (link(outside, jn, 'junction')) t.ok('m36 paths: a junction inside the granted folder that points outside is denied (the real target is judged)', dec(path.join(jn, 'secret.txt')) === 'deny' && dec(path.join(jn, 'new.txt')) === 'deny');
  else console.log('  SKIPPED: junction creation not permitted here');
  const sl = path.join(inside, 'sl');
  if (link(outside, sl, 'dir')) t.ok('m36 paths: a directory symlink inside the granted folder that points outside is denied', dec(path.join(sl, 'secret.txt')) === 'deny');
  else console.log('  SKIPPED: symlink creation not permitted here (needs Developer Mode or elevation on Windows)');
  // a link from outside pointing in is judged by its real target, which is allowed
  const inl = path.join(outside, 'into');
  if (link(inside, inl, 'junction')) t.ok('m36 paths: a link outside that points into the granted folder is judged by the real target and allowed', dec(path.join(inl, 'a.txt')) === 'allow');
  // the grant itself and the workspace root may be given through a link; both are resolved the same way
  const gl = path.join(base, 'wslink');
  if (link(ws, gl, 'junction')) {
    const az2 = createAuthz(pol({ workspace: { roots: [gl], hosts: [] }, grants: [{ id: 'g', tool: 'write_file', effect: 'file', resources: ['file:' + fwd(gl) + '/proj/*'], approval: 'none' }] }), { defaultUser: 'u' });
    const d = az2.decide({ tool, args: { path: path.join(inside, 'a.txt') }, sessionId: 's', runId: 'r', ctx: { agent: 'a' }, via: 'interactive' });
    t.ok('m36 paths: a grant and workspace root written through a link match the real path', d.decision === 'allow');
  }
  try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* junction cleanup is best effort */ }
};

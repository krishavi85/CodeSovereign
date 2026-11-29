'use strict';
/* DB-5.7 (C3): a Dual-Brain patch proposal is re-validated against the OPEN project by the application's own workspace guard, with real folders,
 * real junctions and the real workspace module. Read-only: nothing in the project is ever written. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const workspace = require('../electron/lib/workspace');
const { checkProposal, REASONS } = require('../electron/lib/dual-brain/workspace-check');
const { tmp, rm, makeStudio } = require('./modelstudio-common');

module.exports = async function (t) {
  const base = tmp('db57-'); const prevRoot = workspace.getRoot();
  const ws = path.join(base, 'project'); const outside = path.join(base, 'outside');
  fs.mkdirSync(path.join(ws, 'src', 'sub'), { recursive: true }); fs.mkdirSync(path.join(ws, 'docs'), { recursive: true }); fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'a.js'), 'module.exports = 1;\n'); fs.writeFileSync(path.join(ws, 'docs', 'readme.md'), '# hi\n'); fs.writeFileSync(path.join(outside, 'secret.txt'), 'top secret');
  let junctions = true;
  try { fs.symlinkSync(outside, path.join(ws, 'link'), 'junction'); fs.symlinkSync(path.join(ws, 'src'), path.join(ws, 'inlink'), 'junction'); } catch (_) { junctions = false; }
  let fileLink = true; try { fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(ws, 'src', 'evil-link.txt'), 'file'); } catch (_) { fileLink = false; }
  const open = [];
  try {
    workspace.setRoot(ws);
    const ch = (target, op, content) => ({ target, op: op || 'create', content: content == null ? 'x' : content });
    const one = (c) => checkProposal([c], workspace).files[0];
    const code = (c) => one(c).code;

    /* ---------------- the ordinary good cases ---------------- */
    t.ok('a new file in an existing folder, and in a folder that does not exist yet, passes', code(ch('src/new.js')) === 'ok' && code(ch('lib/deep/er/new.js')) === 'ok');
    t.ok('replacing an existing regular file passes', code(ch('src/a.js', 'replace')) === 'ok');
    const good = checkProposal([ch('src/new.js'), ch('src/a.js', 'replace')], workspace);
    t.ok('a clean proposal is ok as a whole, with names and fixed reasons only', good.ok === true && good.workspaceOpen === true && good.files.every((f) => f.reason === REASONS.ok && JSON.stringify(Object.keys(f).sort()) === JSON.stringify(['code', 'reason', 'status', 'target'])));

    /* ---------------- create / replace semantics ---------------- */
    t.equal('create over an existing file is refused (an overwrite must be a replace)', code(ch('src/a.js', 'create')), 'already_exists');
    t.equal('replace of a file that does not exist is refused', code(ch('src/missing.js', 'replace')), 'does_not_exist');
    t.equal('replace of a folder is refused', code(ch('src/sub', 'replace')), 'not_a_file');
    t.equal('create over a folder is refused', code(ch('src/sub', 'create')), 'already_exists');

    /* ---------------- shape, independently of the contract ---------------- */
    const shapes = [['../outside/x.js'], ['src/../../x.js'], ['/abs/x.js'], ['C:/Windows/x.js'], ['src\\..\\x.js'], ['src//x.js'], ['./x.js'], ['src/./x.js'], [''], ['src/x.js:stream']];
    t.ok('traversal, absolute paths, drive letters, backslashes, empty and dot segments and alternate streams are refused as invalid_path', shapes.every(([p]) => code(ch(p)) === 'invalid_path'));
    t.ok('protected folders (.git, node_modules) are refused again here', code(ch('.git/config')) === 'protected_directory' && code(ch('node_modules/x/index.js')) === 'protected_directory');
    t.equal('two files that are the same file on Windows (case-insensitive) in one proposal: the second is refused', checkProposal([ch('src/Dup.js'), ch('src/dup.js')], workspace).files[1].code, 'duplicate_target');

    /* ---------------- links: the reason this layer exists ---------------- */
    if (junctions) {
      t.equal('a junction that leads OUT of the project: a file "inside" it is refused (the name passes every name filter)', code(ch('link/evil.js')), 'through_link');
      t.equal('...also when replacing a file that really exists on the other side', code(ch('link/secret.txt', 'replace')), 'through_link');
      t.equal('a junction that points back INSIDE the project is refused too (a write through it is not a write to the place the person sees)', code(ch('inlink/x.js')), 'link_in_path');
      t.equal('the link itself as a target is refused: one that points back inside is target_is_link, one that points out is through_link', code(ch('inlink', 'replace')) + '/' + code(ch('link', 'replace')), 'target_is_link/through_link');
      t.ok('the contract-level filter would have accepted all of these names', require('../electron/lib/dual-brain/contracts').safePath('link/evil.js') && require('../electron/lib/dual-brain/contracts').safePath('inlink/x.js'));
      t.ok('...and the workspace guard on its own refuses the outward one (the authority at write time)', (() => { try { workspace.resolveInside('/link/evil.js'); return false; } catch (e) { return /link/i.test(e.message); } })());
    } else t.ok('junctions could not be created on this machine: link cases skipped', true);
    if (fileLink) t.equal('a file symlink pointing outside, as the target, is refused', code(ch('src/evil-link.txt', 'replace')), 'through_link'); else t.ok('file symlinks need a privilege this machine does not grant: skipped', true);

    /* ---------------- content ---------------- */
    t.equal('binary content (NUL) is refused', code(ch('src/bin.dat', 'create', 'a\u0000b')), 'binary_content');
    t.equal('content larger than the editor accepts is refused', checkProposal([ch('src/big.txt', 'create', 'x'.repeat(2000))], workspace, { maxBytes: 1000 }).files[0].code, 'too_large');

    /* ---------------- no workspace ---------------- */
    workspace.setRoot(null);
    const none = checkProposal([ch('src/new.js')], workspace);
    t.ok('with no project open every file is refused (no_workspace) and the answer says so', none.workspaceOpen === false && none.ok === false && none.files[0].code === 'no_workspace');
    workspace.setRoot(ws);
    t.ok('an empty proposal is never "ok"', checkProposal([], workspace).ok === false);
    const rr = JSON.stringify(checkProposal([ch('link/evil.js'), ch('src/new.js'), ch('src/a.js')], workspace));
    t.ok('the answer never contains an absolute path, a drive letter, the temp folder or any file content', !rr.includes(base) && !rr.toLowerCase().includes(os.tmpdir().toLowerCase()) && !/[A-Za-z]:[\\\\/]/.test(rr) && !rr.includes('top secret'));
    t.ok('the check wrote nothing: the project folder is exactly as it was (no new file, no temp file)', fs.readdirSync(path.join(ws, 'src')).sort().join() === ['a.js', 'sub'].concat(fileLink ? ['evil-link.txt'] : []).sort().join() && !fs.existsSync(path.join(ws, 'lib')));

    /* ---------------- through the controller and the IPC, on a real stored proposal ---------------- */
    const ms = makeStudio(path.join(base, 'studio'), { confirm: async () => true }); ms.internal.ensure(); open.push(ms);
    let on = true;
    const D = require('../electron/lib/dual-brain').create({ modelStudio: ms, flag: { get: () => on, set: (v) => { on = v; } }, workspace, env: {} });
    const r = D.createRun({ title: 'check', goal: 'Create a small text file', acceptance: [{ path: 'src/hello-c3.txt', mustContain: 'hello' }] });
    await D.approveRun(r.runId, 'granted'); D.startRun(r.runId); await D.internal.awaitRun(r.runId);
    const run = D.run(r.runId).run; const patch = run.artifacts.filter((a) => a.kind === 'patch_proposal').pop(); const plan = run.artifacts.find((a) => a.kind === 'plan');
    const c1 = D.checkProposal(patch.artifact_id);
    t.ok('DB-5.8 (C4): the main process itself labels what "verified" means, for every consumer: the run state `verified` carries verification_scope "structural" and tests_run false, in the run and in the run list', D.run(r.runId).run.verification_scope === 'structural' && D.run(r.runId).run.tests_run === false && D.runs().runs.every((x) => x.verification_scope === 'structural' && x.tests_run === false));
    t.ok('a stored proposal is checked against the open project through the controller (mock run, real workspace): clean', run.status === 'verified' && c1.workspaceOpen && c1.clean === true && c1.verdicts.length >= 1 && c1.verdicts.every((f) => f.status === 'ok'));
    fs.writeFileSync(path.join(ws, 'src', 'hello-c3.txt'), 'already here');
    const c2 = D.checkProposal(patch.artifact_id);
    t.ok('the same proposal after the file appeared in the project: refused (already_exists), the answer follows the real disk', c2.clean === false && c2.verdicts.some((f) => f.code === 'already_exists'));
    let planErr = null; try { D.checkProposal(plan.artifact_id); } catch (e) { planErr = e.code; } t.equal('only a patch proposal can be checked (a plan is refused)', planErr, 'NOT_A_PATCH');
    let nope = null; try { D.checkProposal('dart_0000000000000000'); } catch (e) { nope = e.code; } t.equal('an unknown artifact is refused', nope, 'NO_SUCH_ARTIFACT');
    t.ok('every check is audited (hash-chained): who, which artifact, how many files and the refusal codes, never names or content', ms.internal.ensure().db.all("SELECT detail_json FROM audit_events WHERE action = 'dual.proposal.check'").length === 2 && ms.internal.ensure().audit.verify().ok && !ms.internal.ensure().db.all("SELECT detail_json FROM audit_events WHERE action = 'dual.proposal.check'").some((e) => /hello-c3|src\//.test(e.detail_json)));

    const ipc = require('../electron/lib/dual-brain/ipc');
    const h = ipc.makeHandler('checkProposal', D);
    const ok = await h({}, { artifactId: patch.artifact_id });
    t.ok('the IPC answers with the schema-validated shape and passes the response leak guard (no path-like key)', ok.ok === true && ok.clean === false && ok.workspaceOpen === true && Array.isArray(ok.verdicts) && ok.verdicts[0].target === 'src/hello-c3.txt' && ok.verdicts[0].code === 'already_exists');
    t.equal('a malformed request is refused by the schema', (await h({}, { artifactId: '../../etc/passwd' })).code, 'BAD_REQUEST');
    t.equal('an extra property is refused by the schema', (await h({}, { artifactId: patch.artifact_id, root: 'C:/' })).code, 'BAD_REQUEST');
    on = false; t.equal('with Dual-Brain off the channel refuses', (await h({}, { artifactId: patch.artifact_id })).code, 'DUAL_BRAIN_DISABLED'); on = true;
    const src = fs.readFileSync(path.join(__dirname, '..', 'electron/lib/dual-brain/ipc.js'), 'utf8');
    t.ok('the request carries an artifact id and NOTHING else: no path, no project root, no workspace argument', /checkProposal: OBJ\(\{ artifactId: ART \}, \['artifactId'\]\)/.test(src));
  } finally {
    workspace.setRoot(prevRoot);
    for (const m of open) { try { m.internal.close(); } catch (_) { /* */ } }
    // junctions must be removed as links, never followed
    for (const j of ['link', 'inlink']) { try { fs.unlinkSync(path.join(ws, j)); } catch (_) { try { fs.rmdirSync(path.join(ws, j)); } catch (_2) { /* */ } } }
    rm(base);
  }
};

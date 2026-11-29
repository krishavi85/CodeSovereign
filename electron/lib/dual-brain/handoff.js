'use strict';
/* The controlled hand-off of a structurally checked Dual-Brain proposal to the native coding agent (DB-5.9, Phase 1).
 *
 *   structural check passed -> prepared (immutable snapshot) -> approved (native dialog, exact files + exact commands) -> handed over (once, 3 times at most)
 *   -> the NATIVE AGENT applies it through its own review and tools -> assessed from the DISK by this module -> tests (only with verified isolation) -> result
 *
 * What this module NEVER does: write a file, run a command, open a connection, or change a permission. It reads (the stored proposal, the target files) and it
 * decides what may be CALLED what. The page cannot report "applied" or "tests passed": this module reads the disk itself, and test evidence can only come from a
 * main-process execution ledger that records runs the native agent made, and only counts when the run was inside a verified isolation, with exactly the approved
 * command, against exactly the applied revision. In this build no isolation exists, so tests are BLOCKED and "verified" is unreachable by construction.
 *
 * Words (never mixed): structural check passed / changes applied / partially applied / not applied / changed since approval / tests passed / tests failed /
 * execution blocked / not tested. "Verified" is reserved for: changes applied exactly AND every approved command ran in a verified isolation, exit code 0,
 * against that exact revision. */
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { checkProposal } = require('./workspace-check');
const { validateCommands, touchesExecConfig, sameCommand } = require('./test-commands');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const err = (code, msg, extra) => { const e = new Error(msg); e.code = code; if (extra) e.detail = extra; return e; };
const parse = (s, d) => { try { return JSON.parse(s); } catch (_) { return d; } };
const stable = (v) => (v === null || typeof v !== 'object') ? JSON.stringify(v) : Array.isArray(v) ? '[' + v.map(stable).join(',') + ']' : '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
const MAX_FILE_BYTES = 1048576;
const TTL_MS = 30 * 60 * 1000;
const MAX_TAKES = 3;

const LABELS = {
  not_applied: 'Not applied yet. Nothing has been changed in the project.',
  applied_blocked: 'Changes applied. Tests did NOT run: execution blocked.',
  applied_not_tested: 'Changes applied. NOT tested.',
  partially_applied: 'Changes only PARTIALLY applied. Not tested.',
  changed_since: 'The files differ from what was approved. Not tested.',
  tests_failed: 'Changes applied. Tests FAILED.',
  tests_passed_stale: 'Changes applied. Earlier test results no longer match the files: NOT tested.',
  verified: 'Verified: the approved changes are applied exactly and the approved tests passed in a verified isolation.'
};

function createHandoffs(deps) {
  const { db, audit, approvals, workspace } = deps;
  const clock = deps.clock || Date.now; const iso = () => new Date(clock()).toISOString();
  const enabled = deps.enabled || (() => false);
  const isolation = deps.isolation; const ledger = deps.execLedger || null; const readArtifact = deps.readArtifact;
  const ttl = deps.ttlMs || TTL_MS;

  const need = () => { if (!enabled()) throw err('HANDOFF_DISABLED', 'handing a proposal to the native agent is turned off'); };
  const row = (id) => { const r = db.get('SELECT * FROM dual_handoffs WHERE handoff_id = ?', id); if (!r) throw err('NO_SUCH_HANDOFF', 'unknown hand-off'); return r; };

  /* ---------- the disk, read only ---------- */
  function diskState(target) {
    let abs; try { abs = workspace.resolveInside('/' + target); } catch (_) { return { target, exists: false, sha256: null, problem: 'outside_project' }; }
    let st; try { st = fs.lstatSync(abs); } catch (e) { if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return { target, exists: false, sha256: null }; return { target, exists: false, sha256: null, problem: 'unreadable' }; }
    if (st.isSymbolicLink() || !st.isFile()) return { target, exists: true, sha256: null, problem: 'not_a_regular_file' };
    if (st.size > MAX_FILE_BYTES) return { target, exists: true, sha256: null, problem: 'too_large' };
    try { return { target, exists: true, sha256: sha(fs.readFileSync(abs)) }; } catch (_) { return { target, exists: true, sha256: null, problem: 'unreadable' }; }
  }
  const stateKey = (s) => (s.exists ? s.sha256 || ('!' + (s.problem || '?')) : null);
  function gitHead() {
    try {
      const root = workspace.getRoot(); const head = fs.readFileSync(path.join(root, '.git', 'HEAD'), 'utf8').trim();
      if (/^[0-9a-f]{40}$/.test(head)) return head;
      const refName = head.startsWith('ref: ') ? head.slice(5).trim() : ''; if (!/^refs\/[A-Za-z0-9_.\/-]+$/.test(refName)) return 'unknown';
      try { return fs.readFileSync(path.join(root, '.git', refName), 'utf8').trim().slice(0, 40); } catch (_) { return 'unborn'; }
    } catch (_) { return 'none'; }
  }
  /* the revision a test result is bound to: the exact bytes of every file the proposal touches, plus the repository head when there is one */
  const sourceRevision = (files) => sha(stable({ files: files.map((f) => ({ target: f.target, sha256: diskState(f.target).sha256 })), head: gitHead() }));

  /* ---------- the proposal, re-read and re-verified every time ---------- */
  function load(h) {
    const a = readArtifact(h.artifact_id);
    if (!a || a.sha256 !== h.proposal_sha256 || a.kind !== 'patch_proposal') throw err('PROPOSAL_CHANGED', 'the stored proposal no longer matches what was approved');
    const files = parse(h.files_json, []); const changes = a.content && Array.isArray(a.content.changes) ? a.content.changes : [];
    if (changes.length !== files.length) throw err('PROPOSAL_CHANGED', 'the stored proposal no longer matches what was approved');
    const out = files.map((f, i) => {
      const c = changes[i];
      if (!c || c.target !== f.target || c.op !== f.op || sha(Buffer.from(String(c.content), 'utf8')) !== f.sha256) throw err('PROPOSAL_CHANGED', 'a file of the stored proposal no longer matches what was approved');
      return { target: f.target, op: f.op, content: String(c.content), sha256: f.sha256 };
    });
    const recomputed = sha(stable({ v: 1, proposal: h.proposal_sha256, files: files, commands: parse(h.commands_json, []), base: parse(h.base_json, {}) }));
    if (recomputed !== h.handoff_hash) throw err('PROPOSAL_CHANGED', 'the hand-off no longer matches its own hash');
    return out;
  }
  function stale(h) {
    const base = parse(h.base_json, {}).states || [];
    const now = base.map((b) => diskState(b.target));
    const moved = base.filter((b, i) => stateKey(b) !== stateKey(now[i])).map((b) => b.target);
    return moved;
  }

  const view = (h, extra) => {
    const files = parse(h.files_json, []); const base = parse(h.base_json, {});
    return Object.assign({ handoffId: h.handoff_id, runId: h.run_id, artifactId: h.artifact_id, status: h.status, proposalSha256: h.proposal_sha256.slice(0, 16), handoffHash: h.handoff_hash.slice(0, 16),
      changes: files.map((f) => ({ target: f.target, op: f.op, bytes: f.bytes, sha256: f.sha256.slice(0, 16) })), commands: parse(h.commands_json, []), execConfigTouched: base.execConfigTouched || [],
      isolation: isolation.status(), createdAt: h.created_at, approvedAt: h.approved_at, expiresAt: h.expires_at, takeCount: h.take_count, assessment: parse(h.last_assessment_json, null) }, extra || {});
  };
  const expireIfNeeded = (h) => { if (['approved', 'handed_off'].includes(h.status) && h.expires_at && h.expires_at <= iso()) { db.run("UPDATE dual_handoffs SET status = 'expired' WHERE handoff_id = ?", h.handoff_id); audit.append('system', 'dual.handoff.expired', 'handoff', h.handoff_id, {}); throw err('EXPIRED', 'the approval has expired: prepare and approve it again'); } };

  /* ---------- prepare ---------- */
  function prepare(artifactId, commandsIn) {
    need();
    const a = readArtifact(artifactId); if (!a) throw err('NO_SUCH_ARTIFACT', 'unknown artifact');
    if (a.kind !== 'patch_proposal') throw err('NOT_A_PATCH', 'only a patch proposal can be handed off');
    const run = db.get('SELECT * FROM dual_runs WHERE run_id = ?', a.run_id);
    const latest = db.get("SELECT artifact_id FROM dual_artifacts WHERE run_id = ? AND kind = 'patch_proposal' ORDER BY seq DESC LIMIT 1", a.run_id);
    const pass = db.get("SELECT 1 x FROM dual_verifications WHERE artifact_id = ? AND artifact_sha256 = ? AND verdict = 'pass' ORDER BY verification_id DESC LIMIT 1", artifactId, a.sha256);
    if (!run || run.status !== 'verified' || !latest || latest.artifact_id !== artifactId || !pass) throw err('NOT_CHECKED', 'only the latest proposal of a run that passed the structural check can be handed off');
    const changes = a.content && Array.isArray(a.content.changes) ? a.content.changes : []; if (!changes.length) throw err('EMPTY', 'the proposal has no files');
    const pre = checkProposal(changes, workspace);
    if (!pre.workspaceOpen) throw err('NO_WORKSPACE', 'open a project first');
    if (!pre.ok) throw err('PREFLIGHT_REFUSED', 'the proposal does not pass the workspace guard', pre.files.filter((f) => f.status !== 'ok').map((f) => f.target + ': ' + f.code).slice(0, 10));
    const files = changes.map((c) => ({ target: c.target, op: c.op, bytes: Buffer.byteLength(String(c.content), 'utf8'), sha256: sha(Buffer.from(String(c.content), 'utf8')) }));
    let commands;
    if (commandsIn === undefined || commandsIn === null) {
      commands = [];
      try { const pj = JSON.parse(fs.readFileSync(path.join(workspace.getRoot(), 'package.json'), 'utf8')); if (pj && pj.scripts && typeof pj.scripts.test === 'string' && !/no test specified/i.test(pj.scripts.test)) commands = [['npm', 'test']]; } catch (_) { /* no package.json */ }
    } else { const v = validateCommands(commandsIn); if (!v.ok) throw err(v.code, v.reason); commands = v.commands; }
    const base = { states: files.map((f) => diskState(f.target)), execConfigTouched: touchesExecConfig(files.map((f) => f.target)) };
    if (base.states.some((s) => s.problem)) throw err('PREFLIGHT_REFUSED', 'a target is not a plain readable file', base.states.filter((s) => s.problem).map((s) => s.target + ': ' + s.problem));
    const handoffHash = sha(stable({ v: 1, proposal: a.sha256, files, commands, base }));
    const id = 'dhand_' + crypto.randomBytes(8).toString('hex');
    db.run('INSERT INTO dual_handoffs(handoff_id, run_id, artifact_id, proposal_sha256, handoff_hash, files_json, commands_json, base_json, status, take_count, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)', id, a.run_id, artifactId, a.sha256, handoffHash, JSON.stringify(files), JSON.stringify(commands), JSON.stringify(base), 'prepared', 0, iso());
    audit.append('user', 'dual.handoff.prepare', 'handoff', id, { artifact: artifactId, proposal: a.sha256.slice(0, 16), hash: handoffHash.slice(0, 16), files: files.length, commands: commands.length, execConfigTouched: base.execConfigTouched.length });
    return view(row(id));
  }

  /* ---------- approve (native dialog: the exact words) ---------- */
  function dialogText(h) {
    const files = parse(h.files_json, []); const cmds = parse(h.commands_json, []); const base = parse(h.base_json, {}); const iso_ = isolation.status();
    return 'Hand this PROPOSAL (hash ' + h.proposal_sha256.slice(0, 12) + ') to the native coding agent. It has passed only a STRUCTURAL check; it has not been run or tested.\n' +
      'EXACT FILES (' + files.length + '):\n' + files.map((f) => '  ' + f.op.toUpperCase() + ' ' + f.target + '  (' + f.bytes + ' bytes, sha256 ' + f.sha256.slice(0, 12) + ')').join('\n') + '\n' +
      'EXACT TEST COMMANDS: ' + (cmds.length ? cmds.map((c) => c.join(' ')).join(' ; ') : 'none') + '\n' +
      (base.execConfigTouched && base.execConfigTouched.length ? 'WARNING: this proposal changes files that decide what tests run (' + base.execConfigTouched.join(', ') + '): tests will not run from this hand-off.\n' : '') +
      (iso_.verified ? 'Tests may run only in the verified isolation "' + iso_.kind + '".\n' : 'TESTS WILL NOT RUN: ' + iso_.reason + '\n') +
      'You still review every change in the native agent before anything is written. Valid for 30 minutes, and only if these files stay as they are now.';
  }
  async function approve(handoffId, decision) {
    need(); let h = row(handoffId);
    if (h.status !== 'prepared') throw err('ILLEGAL_STATE', 'a hand-off in state ' + h.status + ' cannot be approved');
    load(h); const moved = stale(h); if (moved.length) throw err('STALE_APPROVAL', 'the project changed since this was prepared (' + moved.slice(0, 3).join(', ') + '): prepare it again', moved.slice(0, 10));
    const params = { purpose: 'dual_handoff', handoffId, paramsHash: h.handoff_hash, summaries: { dual_handoff: dialogText(h) } };
    const p = approvals.prepare(params, ['dual_handoff']); const d = await approvals.decide(p.paramsHash, decision);
    if (d.decided !== 'granted') return { decided: d.decided, status: h.status, outcome: d.outcome || null };
    h = row(handoffId); if (h.status !== 'prepared') throw err('ILLEGAL_STATE', 'the hand-off changed while the dialog was open');
    const moved2 = stale(h); if (moved2.length) throw err('STALE_APPROVAL', 'the project changed while the dialog was open: prepare it again', moved2.slice(0, 10));   // the dialog can sit open: look again
    db.tx(() => {
      approvals.consume(p.paramsHash, ['dual_handoff'], handoffId);
      db.run("UPDATE dual_handoffs SET status = 'approved', approved_at = ?, expires_at = ? WHERE handoff_id = ?", iso(), new Date(clock() + ttl).toISOString(), handoffId);
      audit.append('user', 'dual.handoff.approve', 'handoff', handoffId, { hash: h.handoff_hash.slice(0, 16), files: parse(h.files_json, []).length });
    });
    return { decided: 'granted', status: 'approved', outcome: d.outcome || 'approved', expiresAt: row(handoffId).expires_at };
  }

  /* ---------- take: release the approved, re-verified content to the native agent ---------- */
  function take(handoffId) {
    need(); const h = row(handoffId);
    if (!['approved', 'handed_off'].includes(h.status)) throw err('NOT_APPROVED', 'the hand-off is ' + h.status + ': it must be approved first');
    expireIfNeeded(h);
    if (h.take_count >= MAX_TAKES) throw err('TAKEN', 'the approved content was already handed over ' + MAX_TAKES + ' times');
    const files = load(h);                                                  // substitution: the stored artifact, every file and the hash are re-verified
    const moved = stale(h); if (moved.length) throw err('STALE_APPROVAL', 'the project changed since the approval (' + moved.slice(0, 3).join(', ') + '): prepare and approve it again', moved.slice(0, 10));
    db.tx(() => {
      db.run("UPDATE dual_handoffs SET status = 'handed_off', take_count = take_count + 1, handed_off_at = COALESCE(handed_off_at, ?) WHERE handoff_id = ?", iso(), handoffId);
      audit.append('system', 'dual.handoff.take', 'handoff', handoffId, { hash: h.handoff_hash.slice(0, 16), files: files.length, takeCount: h.take_count + 1 });
    });
    return { handoffId, handoffHash: h.handoff_hash.slice(0, 16), proposalSha256: h.proposal_sha256.slice(0, 16), changes: files.map((f) => ({ target: f.target, op: f.op, content: f.content, sha256: f.sha256.slice(0, 16) })) };
  }

  /* ---------- assess: what is TRUE on the disk, and what may be claimed ---------- */
  function tests(h, applied, files) {
    const cmds = parse(h.commands_json, []); const base = parse(h.base_json, {}); const iso_ = isolation.status(); const rep = parse(h.tests_json, null);
    const blocked = (reason, code) => ({ state: 'blocked', code, reason, commands: cmds.map((c) => ({ argv: c, state: 'blocked' })) });
    if (!applied) return { state: 'not_tested', code: 'NOT_APPLIED', reason: 'the changes are not applied (exactly), so there is nothing to test', commands: cmds.map((c) => ({ argv: c, state: 'not_tested' })) };
    if (!cmds.length) return { state: 'not_tested', code: 'NO_COMMANDS', reason: 'no test command was approved', commands: [] };
    if (base.execConfigTouched && base.execConfigTouched.length) return blocked('this proposal changes files that decide what tests run (' + base.execConfigTouched.join(', ') + '): its own tests would be code it wrote itself', 'EXEC_CONFIG_TOUCHED');
    if (!iso_.verified) return blocked(iso_.reason, 'NO_VERIFIED_ISOLATION');
    if (!rep) return { state: 'not_tested', code: 'NOT_RUN', reason: 'the approved commands have not been reported as run in the verified isolation', commands: cmds.map((c) => ({ argv: c, state: 'not_tested' })) };
    if (rep.revision !== sourceRevision(files)) return { state: 'not_tested', code: 'STALE_RESULTS', reason: 'the files changed after the tests ran', commands: cmds.map((c) => ({ argv: c, state: 'not_tested' })) };
    const results = rep.results || []; const failed = results.some((r) => r.code !== 0);
    return { state: failed ? 'failed' : 'passed', code: failed ? 'TESTS_FAILED' : 'OK', reason: failed ? 'at least one approved command exited with a non-zero code' : 'every approved command ran in the verified isolation and exited 0, against this exact revision', commands: results.map((r) => ({ argv: r.argv, state: r.code === 0 ? 'passed' : 'failed', code: r.code })), isolation: rep.isolation };
  }
  function assess(handoffId) {
    need(); const h = row(handoffId);
    if (!['approved', 'handed_off'].includes(h.status)) throw err('NOT_APPROVED', 'the hand-off is ' + h.status);
    expireIfNeeded(h);
    const files = parse(h.files_json, []); const base = (parse(h.base_json, {}).states) || [];
    const per = files.map((f, i) => { const d = diskState(f.target); const state = d.sha256 && d.sha256 === f.sha256 ? 'applied' : (stateKey(d) === stateKey(base[i]) ? 'not_applied' : 'differs'); return { target: f.target, state, problem: d.problem || null }; });
    const nApplied = per.filter((p) => p.state === 'applied').length; const nDiff = per.filter((p) => p.state === 'differs').length;
    const application = nApplied === per.length ? 'applied' : nApplied === 0 && nDiff === 0 ? 'not_applied' : nApplied === 0 ? 'changed_since_approval' : 'partially_applied';
    const t = tests(h, application === 'applied', files);
    const verified = application === 'applied' && t.state === 'passed' && isolation.status().verified === true;
    let labelCode = verified ? 'verified' : application === 'not_applied' ? 'not_applied' : application === 'partially_applied' ? 'partially_applied' : application === 'changed_since_approval' ? 'changed_since' : t.state === 'failed' ? 'tests_failed' : t.state === 'blocked' ? 'applied_blocked' : t.code === 'STALE_RESULTS' ? 'tests_passed_stale' : 'applied_not_tested';
    const out = { handoffId, application, changes: per, tests: t, verified, labelCode, label: LABELS[labelCode], isolation: isolation.status(), proposalSha256: h.proposal_sha256.slice(0, 16), handoffHash: h.handoff_hash.slice(0, 16), sourceRevision: application === 'applied' ? sourceRevision(files).slice(0, 16) : null, assessedAt: iso() };
    db.run('UPDATE dual_handoffs SET last_assessment_json = ?, assessed_at = ? WHERE handoff_id = ?', JSON.stringify(out), out.assessedAt, handoffId);
    audit.append('system', 'dual.handoff.assess', 'handoff', handoffId, { application, tests: t.state, verified, label: labelCode });
    return out;
  }

  /* ---------- test evidence: only from the main-process execution ledger, only inside a verified isolation, only the approved commands, only this revision ---------- */
  function reportTests(handoffId, runIds) {
    need(); const h = row(handoffId);
    if (h.status !== 'handed_off') throw err('NOT_HANDED_OFF', 'the changes were not handed over');
    expireIfNeeded(h);
    if (!ledger) throw err('NO_EXECUTION_EVIDENCE', 'this build records no execution evidence: test results cannot be counted');
    const iso_ = isolation.status(); if (!iso_.verified) throw err('NO_VERIFIED_ISOLATION', iso_.reason);
    const base = parse(h.base_json, {}); if (base.execConfigTouched && base.execConfigTouched.length) throw err('EXEC_CONFIG_TOUCHED', 'this proposal changes files that decide what tests run');
    const files = parse(h.files_json, []); const a = assess(handoffId); if (a.application !== 'applied') throw err('NOT_APPLIED', 'the approved changes are not applied exactly (' + a.application + ')');
    const rev = sourceRevision(files); const cmds = parse(h.commands_json, []); const ids = Array.isArray(runIds) ? runIds.slice(0, 8) : [];
    const results = [];
    for (const c of cmds) {
      const hits = ids.map((i) => ledger.get(i)).filter((e) => e && sameCommand(e.argv, c));
      if (hits.length !== 1) throw err('MISSING_EVIDENCE', 'each approved command needs exactly one recorded run (' + c.join(' ') + ')');
      const e = hits[0];
      if (e.isolated !== true) throw err('NOT_ISOLATED', 'a run was not made inside the verified isolation, so it is not counted');
      if (e.revision !== rev) throw err('WRONG_REVISION', 'a run was not made against the applied revision');
      if (typeof e.code !== 'number') throw err('MISSING_EVIDENCE', 'a run has no exit code');
      results.push({ argv: c, code: e.code, runId: String(e.runId).slice(0, 40) });
    }
    if (ids.length !== cmds.length) throw err('MISSING_EVIDENCE', 'runs that were not approved cannot be reported with these');
    db.run('UPDATE dual_handoffs SET tests_json = ? WHERE handoff_id = ?', JSON.stringify({ revision: rev, results, isolation: { kind: iso_.kind }, reportedAt: iso() }), handoffId);
    audit.append('system', 'dual.handoff.tests', 'handoff', handoffId, { results: results.map((r) => r.code), revision: rev.slice(0, 16) });
    return assess(handoffId);
  }

  function cancel(handoffId) {
    need(); const h = row(handoffId);
    if (!['prepared', 'approved', 'handed_off'].includes(h.status)) throw err('ILLEGAL_STATE', 'a hand-off in state ' + h.status + ' cannot be cancelled');
    db.run("UPDATE dual_handoffs SET status = 'cancelled' WHERE handoff_id = ?", handoffId);
    audit.append('user', 'dual.handoff.cancel', 'handoff', handoffId, { was: h.status });
    return { handoffId, status: 'cancelled' };
  }
  const list = () => { need(); return listAll(); };
  const listAll = () => ({ handoffs: db.all('SELECT * FROM dual_handoffs ORDER BY created_at DESC LIMIT 50').map((h) => view(h)) });
  const get = (id) => { need(); const h = row(id); return view(h); };

  // the revision an execution ledger must stamp on a run (the same function the hand-off checks against); not reachable from the page
  const revision = (handoffId) => sourceRevision(parse(row(handoffId).files_json, []));
  return { prepare, approve, take, assess, reportTests, cancel, list, get, revision, LABELS, _stale: stale };
}

module.exports = { createHandoffs, LABELS };

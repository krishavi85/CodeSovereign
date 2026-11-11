'use strict';
/* Dual-Brain orchestrator (DB-1: control plane with deterministic mock brains; no model, no network, no process).
 * One goal -> Brain A (planner) proposes a plan -> Brain B (coder) proposes a patch -> the independent verifier checks it -> verified, or
 * a bounded number of repairs, or failed. Boundaries:
 *   - a brain is a function from a validated contract to a plain object; its output is re-validated (additionalProperties:false) and stored as
 *     an immutable, hashed artifact; it can name no path outside the workspace, no tool, no permission, no verdict;
 *   - a handoff carries an artifact id and its sha256 only; the receiver re-reads the artifact and checks the hash;
 *   - only one brain computes at a time, under the shared compute lease;
 *   - `verified` can only come from the verifier (database trigger);
 *   - a run is approved through the same fail-closed native approval Model Studio uses, bound to its exact parameters.
 * Nothing in a run applies a patch: DB-1 produces and verifies PROPOSALS only. */
const crypto = require('crypto');
const contracts = require('./contracts');
const verifier = require('./verifier');
const { createLeases } = require('./lease');
const { createMockBrains } = require('./mock-brains');

const FLAG_ENV = 'CODESOVEREIGN_DUALBRAIN';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const rid = (p) => p + '_' + crypto.randomBytes(8).toString('hex');
const err = (code, msg) => { const e = new Error(msg); e.code = code; return e; };
const ACTIVE = ['planning', 'executing', 'verifying', 'repairing'];
const TERMINAL = ['verified', 'failed', 'cancelled'];

function createDualBrain(deps) {
  const flag = deps.flag || { get: () => false, set() {} };
  const env = deps.env || process.env;
  const clock = deps.clock || Date.now;
  const brains = deps.brains || createMockBrains();
  let ctx = null; let active = null;

  const enabled = () => flag.get() === true || env[FLAG_ENV] === '1';
  const iso = () => new Date(clock()).toISOString();
  const parse = (s, d) => { try { return JSON.parse(s); } catch (_) { return d; } };

  function ensure() {
    if (ctx) return ctx;
    const base = deps.modelStudio.internal.ensure();
    const measureFreeMb = deps.measureFreeMb || (async () => Math.floor(require('os').freemem() / 1048576));
    ctx = { db: base.db, audit: base.audit, store: base.store, approvals: base.approvals };
    ctx.leases = createLeases({ db: ctx.db, audit: ctx.audit, clock, measureFreeMb, foreignModels: deps.foreignModels });
    const recovered = ctx.leases.recover();
    for (const r of ctx.db.all("SELECT run_id, status FROM dual_runs WHERE status IN ('planning','executing','verifying','repairing')")) {
      ctx.db.run("UPDATE dual_runs SET status = 'failed', failure_code = 'APP_RESTART', failure_detail = ?, ended_at = ?, updated_at = ? WHERE run_id = ?", 'the application stopped while this run was ' + r.status, iso(), iso(), r.run_id);
      event(r.run_id, 'system', 'run.recovered', { was: r.status });
    }
    if (recovered) ctx.audit.append('system', 'dual.recovered', 'lease', recovered, {});
    return ctx;
  }
  const need = () => { if (!enabled()) throw err('DUAL_BRAIN_DISABLED', 'Dual-Brain mode is turned off'); return ensure(); };

  function event(runId, actor, kind, detail) {
    const c = ctx; const seq = (c.db.get('SELECT COALESCE(MAX(seq), 0) s FROM dual_events WHERE run_id = ?', runId).s) + 1;
    c.db.run('INSERT INTO dual_events(run_id, seq, ts, kind, actor, detail_json) VALUES (?,?,?,?,?,?)', runId, seq, iso(), kind, actor, JSON.stringify(detail || {}).slice(0, 1500));
  }
  function setStatus(runId, to, extra) {
    const c = ctx; const run = c.db.get('SELECT status FROM dual_runs WHERE run_id = ?', runId);
    c.db.run('UPDATE dual_runs SET status = ?, updated_at = ?' + (TERMINAL.includes(to) ? ', ended_at = ?' : '') + (extra && extra.code ? ', failure_code = ?, failure_detail = ?' : '') + ' WHERE run_id = ?',
      ...[to, iso()].concat(TERMINAL.includes(to) ? [iso()] : [], extra && extra.code ? [extra.code, String(extra.detail || '').slice(0, 300)] : [], [runId]));
    event(runId, extra && extra.actor || 'orchestrator', 'run.' + to, extra && extra.code ? { code: extra.code } : {});
    const seq = c.db.get('SELECT COALESCE(MAX(seq), 0) + 1 s FROM dual_checkpoints WHERE run_id = ?', runId).s;
    c.db.run('INSERT INTO dual_checkpoints(run_id, seq, status, state_json, created_at) VALUES (?,?,?,?,?)', runId, seq, to, JSON.stringify({ from: run && run.status, repairsUsed: c.db.get('SELECT repairs_used r FROM dual_runs WHERE run_id = ?', runId).r }), iso());
  }

  /* ---------- run creation and approval ---------- */
  const modelOf = (key, role) => { const m = ctx.db.get('SELECT * FROM runtime_models WHERE model_key = ? AND enabled = 1', key); if (!m || m.role !== role) throw err('BAD_REQUEST', 'unknown or wrong-role model: ' + key); return m; };
  function createRun(req) {
    const c = need();
    const a = modelOf(req.brainA || 'mock-planner', 'planner'); const b = modelOf(req.brainB || 'mock-coder', 'coder');
    const acceptance = req.acceptance || []; const limit = req.repairLimit == null ? 2 : req.repairLimit;
    const goal = String(req.goal);
    const probe = contracts.check('taskContract', { schemaVersion: 1, runId: 'x', taskId: 'x', owner: 'brain_b', kind: 'implement', goal, acceptance, feedback: [], planRef: null });
    if (probe.length) throw err('BAD_REQUEST', probe[0]);
    const id = rid('drun'); const goalHash = sha(goal);
    const paramsHash = sha(JSON.stringify({ goalHash, a: a.model_key, b: b.model_key, limit, acceptance }));
    c.db.tx(() => {
      c.db.run('INSERT INTO dual_runs(run_id, title, goal, goal_sha256, status, brain_a_model, brain_b_model, repair_limit, params_hash, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)', id, String(req.title).slice(0, 120), goal, goalHash, 'created', a.model_key, b.model_key, limit, paramsHash, iso(), iso());
      c.db.run('INSERT INTO dual_events(run_id, seq, ts, kind, actor, detail_json) VALUES (?,?,?,?,?,?)', id, 1, iso(), 'run.created', 'user', JSON.stringify({ models: [a.model_key, b.model_key], repairLimit: limit, acceptance: acceptance.length }));
      c.db.run("UPDATE dual_runs SET status = 'awaiting_approval', updated_at = ? WHERE run_id = ?", iso(), id);
      c.db.run('INSERT INTO dual_events(run_id, seq, ts, kind, actor, detail_json) VALUES (?,?,?,?,?,?)', id, 2, iso(), 'run.awaiting_approval', 'orchestrator', '{}');
      c.audit.append('user', 'dual.run.create', 'run', id, { brainA: a.model_key, brainB: b.model_key, repairLimit: limit });
    });
    return { runId: id, status: 'awaiting_approval' };
  }
  async function approveRun(runId, decision) {
    const c = need(); const r = c.db.get('SELECT * FROM dual_runs WHERE run_id = ?', runId); if (!r) throw err('NO_SUCH_RUN', 'unknown run');
    if (!['awaiting_approval', 'blocked'].includes(r.status)) throw err('ILLEGAL_STATE', 'a run in state ' + r.status + ' cannot be approved');
    const params = { purpose: 'dual_run', runId, paramsHash: r.params_hash, summaries: { dual_run: 'Run Dual-Brain on this goal with ' + r.brain_a_model + ' (planner) and ' + r.brain_b_model + ' (coder), one model computing at a time, at most ' + r.repair_limit + ' repair attempt(s). It produces and verifies patch PROPOSALS only; nothing is written to your projects. Goal: ' + r.goal.slice(0, 200) } };
    const p = c.approvals.prepare(params, ['dual_run']);
    const d = await c.approvals.decide(p.paramsHash, decision);
    if (d.decided !== 'granted') return { decided: d.decided, status: r.status, outcome: d.outcome || null };
    c.db.tx(() => { c.approvals.consume(p.paramsHash, ['dual_run'], runId); c.db.run("UPDATE dual_runs SET status = 'approved', updated_at = ? WHERE run_id = ?", iso(), runId); event(runId, 'user', 'run.approved', { params: r.params_hash.slice(0, 16) }); c.audit.append('user', 'dual.run.approve', 'run', runId, { params: r.params_hash.slice(0, 16) }); });
    return { decided: 'granted', status: 'approved', outcome: d.outcome || 'approved' };
  }

  /* ---------- execution ---------- */
  const allowed = (agent, cap) => parse(ctx.db.get('SELECT capabilities_json c FROM agent_capability_policies WHERE agent = ?', agent).c, []).includes(cap);
  function storeArtifact(runId, taskId, kind, producer, obj) {
    const c = ctx; const text = JSON.stringify(obj); const hash = sha(text); const id = 'dart_' + crypto.randomBytes(8).toString('hex');
    const seq = c.db.get('SELECT COALESCE(MAX(seq), 0) + 1 s FROM dual_artifacts WHERE run_id = ?', runId).s; const rel = 'dualbrain/' + runId + '/' + id + '.json';
    c.store.writeOnce(rel, text);
    c.db.run('INSERT INTO dual_artifacts(artifact_id, seq, run_id, task_id, kind, producer, sha256, rel, bytes, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', id, seq, runId, taskId, kind, producer, hash, rel, Buffer.byteLength(text), iso());
    event(runId, producer, 'artifact.created', { artifactId: id, kind, sha256: hash.slice(0, 16), bytes: Buffer.byteLength(text) });
    return { artifactId: id, sha256: hash };
  }
  // the receiver of a handoff re-reads the artifact and verifies the hash; the handoff carries nothing else
  function resolveHandoff(h, expectedTo) {
    const errs = contracts.check('handoff', h); if (errs.length) throw err('CONTRACT_VIOLATION', 'handoff: ' + errs[0]);
    if (h.to !== expectedTo) throw err('CONTRACT_VIOLATION', 'handoff addressed to ' + h.to);
    const row = ctx.db.get('SELECT * FROM dual_artifacts WHERE artifact_id = ?', h.artifactId); if (!row || row.sha256 !== h.sha256) throw err('INTEGRITY', 'handoff does not match a recorded artifact');
    let buf; try { buf = ctx.store.readVerified(row.rel, h.sha256); } catch (_) { throw err('INTEGRITY', 'the stored artifact no longer matches its hash'); }
    return { row, text: buf.toString('utf8') };
  }
  function newTask(runId, ord, owner, kind, contractFor) {
    const id = rid('dtask'); const contract = contractFor(id); const text = JSON.stringify(contract);
    ctx.db.run('INSERT INTO dual_tasks(task_id, run_id, ord, owner, kind, status, contract_json, contract_sha256, created_at) VALUES (?,?,?,?,?,?,?,?,?)', id, runId, ord, owner, kind, 'running', text, sha(text), iso());
    event(runId, 'orchestrator', 'task.started', { taskId: id, owner, kind }); return { id, contract };
  }
  const endTask = (taskId, status) => ctx.db.run('UPDATE dual_tasks SET status = ?, ended_at = ? WHERE task_id = ?', status, iso(), taskId);

  // one brain call under the compute lease, with validation of what comes back
  async function callBrain(run, cancel, agent, modelKey, contract, schemaName, fn) {
    const m = ctx.db.get('SELECT est_memory_mb e FROM runtime_models WHERE model_key = ?', modelKey);
    const errsIn = contracts.check('taskContract', contract); if (errsIn.length) throw err('CONTRACT_VIOLATION', 'task contract: ' + errsIn[0]);
    const lease = await ctx.leases.acquire({ kind: 'inference', ownerId: run.run_id, modelKey, estMb: m.e });
    event(run.run_id, 'orchestrator', 'lease.acquired', { model: modelKey });
    let out;
    try { out = await fn(contract); }
    catch (e) { throw err('BRAIN_ERROR', agent + ' failed: ' + String(e && e.message).slice(0, 120)); }
    finally { ctx.leases.release(lease.leaseId, 'brain call finished'); event(run.run_id, 'orchestrator', 'lease.released', { model: modelKey }); }
    if (cancel.value) throw err('CANCELLED', 'cancelled');
    const errs = contracts.check(schemaName, out);
    if (errs.length) { event(run.run_id, agent, 'output.rejected', { schema: schemaName, reason: errs[0] }); throw err('CONTRACT_VIOLATION', agent + ' output rejected: ' + errs[0]); }
    return out;
  }

  async function execute(runId, cancel) {
    const c = ctx; const run = () => c.db.get('SELECT * FROM dual_runs WHERE run_id = ?', runId);
    const r0 = run(); const pe = c.db.get("SELECT detail_json d FROM dual_events WHERE run_id = ? AND kind = 'run.params'", runId); const acceptance = (parse(pe && pe.d, {}).acceptance || []).map((a) => ({ path: a.name, mustContain: a.mustContain }));
    const contractFor = (taskId, owner, kind, planRef, feedback) => ({ schemaVersion: 1, runId, taskId, owner, kind, goal: r0.goal, acceptance, feedback: feedback || [], planRef: planRef || null });
    let task = null;
    try {
      /* planning (Brain A) */
      if (!allowed('brain_a', 'plan.propose')) throw err('CAPABILITY_DENIED', 'brain_a may not propose plans');
      setStatus(runId, 'planning');
      const t1 = newTask(runId, 1, 'brain_a', 'plan', (id) => contractFor(id, 'brain_a', 'plan', null)); task = t1.id;
      const plan = await callBrain(run(), cancel, 'brain_a', r0.brain_a_model, t1.contract, 'plan', (ct) => brains.brainA.plan(ct));
      const planArt = storeArtifact(runId, task, 'plan', 'brain_a', plan); endTask(task, 'done');
      /* implementation (Brain B), by handoff of the plan */
      if (!allowed('brain_b', 'patch.propose')) throw err('CAPABILITY_DENIED', 'brain_b may not propose patches');
      setStatus(runId, 'executing');
      const h1 = { schemaVersion: 1, from: 'brain_a', to: 'brain_b', artifactId: planArt.artifactId, sha256: planArt.sha256 };
      resolveHandoff(h1, 'brain_b');
      const t2 = newTask(runId, 2, 'brain_b', 'implement', (id) => contractFor(id, 'brain_b', 'implement', { artifactId: planArt.artifactId, sha256: planArt.sha256 })); task = t2.id;
      let patch = await callBrain(run(), cancel, 'brain_b', r0.brain_b_model, t2.contract, 'patchProposal', (ct) => brains.brainB.implement(ct));
      let art = storeArtifact(runId, task, 'patch_proposal', 'brain_b', patch); endTask(task, 'done');
      /* verification, with bounded repair */
      for (let ord = 3; ; ord++) {
        if (cancel.value) throw err('CANCELLED', 'cancelled');
        setStatus(runId, 'verifying');
        const hv = { schemaVersion: 1, from: 'brain_b', to: 'verifier', artifactId: art.artifactId, sha256: art.sha256 };
        const got = resolveHandoff(hv, 'verifier');                                         // the verifier reads the bytes itself
        if (!allowed('verifier', 'verify.run')) throw err('CAPABILITY_DENIED', 'verifier may not run');
        const v = verifier.verify({ patchText: got.text, acceptance });
        c.db.run('INSERT INTO dual_verifications(run_id, artifact_id, artifact_sha256, verifier, verdict, checks_json, decided_at) VALUES (?,?,?,?,?,?,?)', runId, art.artifactId, art.sha256, verifier.VERIFIER_ID, v.verdict, JSON.stringify(v.checks), iso());
        event(runId, 'verifier', 'verification.' + v.verdict, { artifactId: art.artifactId, failed: v.checks.filter((x) => !x.ok).map((x) => x.name) });
        if (v.verdict === 'pass') { setStatus(runId, 'verified', { actor: 'verifier' }); c.audit.append('system', 'dual.run.verified', 'run', runId, { artifact: art.artifactId }); return; }
        const cur = run();
        if (cur.repairs_used >= cur.repair_limit) { setStatus(runId, 'failed', { code: 'VERIFICATION_FAILED', detail: 'failed checks: ' + v.checks.filter((x) => !x.ok).map((x) => x.name).join(', ') }); return; }
        c.db.run('UPDATE dual_runs SET repairs_used = repairs_used + 1 WHERE run_id = ?', runId);
        setStatus(runId, 'repairing');
        const feedback = v.checks.filter((x) => !x.ok).map((x) => x.name + (x.detail ? ': ' + x.detail : '')).slice(0, 8);
        const planRef = { artifactId: planArt.artifactId, sha256: planArt.sha256 };
        const t3 = newTask(runId, ord, 'brain_b', 'repair', (id) => contractFor(id, 'brain_b', 'repair', planRef, feedback)); task = t3.id;
        patch = await callBrain(run(), cancel, 'brain_b', r0.brain_b_model, t3.contract, 'patchProposal', (ct) => brains.brainB.implement(ct));
        art = storeArtifact(runId, task, 'patch_proposal', 'brain_b', patch); endTask(task, 'done');
      }
    } catch (e) {
      if (task) { try { endTask(task, 'failed'); } catch (_) { /* */ } }
      const code = e && e.code && /^[A-Z_]{3,40}$/.test(e.code) ? e.code : 'ERROR';
      try {
        const st = run().status;
        if (TERMINAL.includes(st)) return;
        if (code === 'CANCELLED') setStatus(runId, 'cancelled');
        else if (['BLOCKED_RESOURCE', 'FOREIGN_MODEL_LOADED', 'LEASE_BUSY'].includes(code) && ['planning', 'executing', 'repairing'].includes(st)) setStatus(runId, 'blocked', { code, detail: e.message });
        else setStatus(runId, 'failed', { code, detail: e.message });
      } catch (_) { /* database closed during shutdown */ }
    }
  }

  function startRun(runId) {
    const c = need(); const r = c.db.get('SELECT * FROM dual_runs WHERE run_id = ?', runId); if (!r) throw err('NO_SUCH_RUN', 'unknown run');
    if (r.status !== 'approved') throw err('NOT_APPROVED', 'the run must be approved first (it is ' + r.status + ')');
    if (active) throw err('RUN_ACTIVE', 'another run is in progress');
    const cancel = { value: false }; const a = { runId, cancel };
    a.promise = execute(runId, cancel).then(() => { if (active === a) active = null; });
    active = a; return { runId, status: 'planning' };
  }
  function cancelRun(runId) {
    const c = need(); const r = c.db.get('SELECT status FROM dual_runs WHERE run_id = ?', runId); if (!r) throw err('NO_SUCH_RUN', 'unknown run');
    if (active && active.runId === runId) { active.cancel.value = true; return { runId, status: 'cancelling' }; }
    if (['created', 'awaiting_approval', 'approved', 'blocked'].includes(r.status)) { setStatus(runId, 'cancelled', { actor: 'user' }); return { runId, status: 'cancelled' }; }
    throw err('ILLEGAL_STATE', 'a run in state ' + r.status + ' cannot be cancelled');
  }

  /* ---------- reading ---------- */
  const runView = (r) => ({ run_id: r.run_id, title: r.title, status: r.status, brain_a_model: r.brain_a_model, brain_b_model: r.brain_b_model, repair_limit: r.repair_limit, repairs_used: r.repairs_used, failure_code: r.failure_code, failure_detail: r.failure_detail, created_at: r.created_at, ended_at: r.ended_at });
  const listRuns = () => ({ runs: need().db.all('SELECT * FROM dual_runs ORDER BY created_at DESC LIMIT 100').map(runView) });
  function getRun(runId) {
    const c = need(); const r = c.db.get('SELECT * FROM dual_runs WHERE run_id = ?', runId); if (!r) throw err('NO_SUCH_RUN', 'unknown run');
    return { run: Object.assign(runView(r), { goal: r.goal,
      tasks: c.db.all('SELECT task_id, ord, owner, kind, status, created_at, ended_at FROM dual_tasks WHERE run_id = ? ORDER BY ord', runId),
      artifacts: c.db.all('SELECT artifact_id, seq, kind, producer, sha256, bytes, created_at FROM dual_artifacts WHERE run_id = ? ORDER BY seq', runId),
      verifications: c.db.all('SELECT verification_id, artifact_id, verifier, verdict, checks_json, decided_at FROM dual_verifications WHERE run_id = ? ORDER BY verification_id', runId).map((v) => ({ verification_id: v.verification_id, artifact_id: v.artifact_id, verifier: v.verifier, verdict: v.verdict, checks: parse(v.checks_json, []), decided_at: v.decided_at })) }) };
  }
  function getEvents(runId, after, limit) {
    const c = need(); if (!c.db.get('SELECT 1 x FROM dual_runs WHERE run_id = ?', runId)) throw err('NO_SUCH_RUN', 'unknown run');
    return { events: c.db.all('SELECT seq, ts, kind, actor, detail_json FROM dual_events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?', runId, after || 0, Math.max(1, Math.min(500, limit || 200))).map((e) => ({ seq: e.seq, ts: e.ts, kind: e.kind, actor: e.actor, detail: parse(e.detail_json, {}) })) };
  }
  // the proposed patch of a run, for review: the content is returned as text for display; nothing is written anywhere
  function getArtifact(artifactId) {
    const c = need(); const row = c.db.get('SELECT * FROM dual_artifacts WHERE artifact_id = ?', artifactId); if (!row) throw err('NO_SUCH_ARTIFACT', 'unknown artifact');
    let buf; try { buf = c.store.readVerified(row.rel, row.sha256); } catch (_) { throw err('INTEGRITY', 'the stored artifact no longer matches its hash'); }
    return { artifact: { artifact_id: row.artifact_id, kind: row.kind, producer: row.producer, sha256: row.sha256, bytes: row.bytes, content: displayable(parse(buf.toString('utf8'), null)) } };
  }
  // the page never sees a field called path/file: proposed workspace-relative names are shown as `target` (display only; nothing is written)
  const displayable = (o) => (o && Array.isArray(o.files) ? (({ files, ...rest }) => Object.assign(rest, { changes: files.map((f) => ({ target: f.path, op: f.op, content: f.content })) }))(o) : o);
  async function resources() {
    const c = need(); const lease = c.leases.active(); const free = await (deps.measureFreeMb || (async () => Math.floor(require('os').freemem() / 1048576)))();
    return { resources: { freeMemoryMb: free, floorMb: c.leases.FLOOR_MB, activeLease: lease ? { kind: lease.kind, owner: lease.owner_id, model: lease.model_key } : null, models: c.db.all('SELECT model_key, display_name, role, runtime, est_memory_mb FROM runtime_models WHERE enabled = 1 ORDER BY model_key'), policies: c.db.all('SELECT agent, capabilities_json FROM agent_capability_policies ORDER BY agent').map((p) => ({ agent: p.agent, capabilities: parse(p.capabilities_json, []) })) } };
  }
  const status = () => { const on = enabled(); return { enabled: on, phase: 'DB-1: control plane with deterministic mock brains (no model is run; proposals only, nothing is written to any project)', activeRun: active ? active.runId : null, runs: on && ctx ? ctx.db.get('SELECT COUNT(*) n FROM dual_runs').n : 0 }; };
  function setEnabled(on) { flag.set(on === true); if (on === true) ensure().audit.append('user', 'dual.flag.set', 'flag', 'dualBrain', { enabled: true }); else if (ctx) ctx.audit.append('user', 'dual.flag.set', 'flag', 'dualBrain', { enabled: false }); return { enabled: enabled() }; }

  // acceptance criteria are part of the approved parameters: record them once, in the journal, so execution reads exactly what was approved
  const createRunWithParams = (req) => { const r = createRun(req); event(r.runId, 'user', 'run.params', { acceptance: (req.acceptance || []).map((a) => ({ name: a.path, mustContain: a.mustContain })) }); return r; };

  return {
    enabled, status, setEnabled, createRun: createRunWithParams, approveRun, startRun, cancelRun, runs: listRuns, run: getRun, events: (req) => getEvents(req.runId, req.after, req.limit), artifact: getArtifact, resources,
    internal: { ensure, awaitRun: (id) => (active && active.runId === id ? active.promise : Promise.resolve(null)), active: () => (active ? active.runId : null), abandon: () => { if (active) active.cancel.value = true; } }
  };
}

module.exports = { createDualBrain, FLAG_ENV };

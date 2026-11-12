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
const { createLeases } = require('../modelstudio/compute-lease');
const { createMockBrains } = require('./mock-brains');
const { createOllamaBrain } = require('./adapters');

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
  // DB-5.9: handing a checked proposal to the native agent is a SECOND opt-in, off by default; the environment cannot turn it on
  const handoffFlag = deps.handoffFlag || { get: () => false, set() {} };
  const handoffEnabled = () => enabled() && handoffFlag.get() === true;
  const iso = () => new Date(clock()).toISOString();
  const parse = (s, d) => { try { return JSON.parse(s); } catch (_) { return d; } };

  function ensure() {
    if (ctx) return ctx;
    const base = deps.modelStudio.internal.ensure();
    const measureFreeMb = deps.measureFreeMb || (async () => Math.floor(require('os').freemem() / 1048576));
    ctx = { db: base.db, audit: base.audit, store: base.store, approvals: base.approvals };
    const foreignModels = deps.foreignModels || (deps.ollama ? async () => { try { return (await deps.ollama.ps()).map((m) => m.name); } catch (_) { return []; } } : undefined);
    ctx.leases = createLeases({ db: ctx.db, audit: ctx.audit, clock, measureFreeMb, foreignModels });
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
  const modelOf = (key, role) => {
    const m = ctx.db.get('SELECT * FROM runtime_models WHERE model_key = ? AND enabled = 1', key); if (!m || m.role !== role) throw err('BAD_REQUEST', 'unknown or wrong-role model: ' + key);
    if (m.runtime === 'ollama') { const pr = latestProbe(key); if (!(pr && pr.installed)) throw err('MODEL_NOT_INSTALLED', key + ' has not been seen installed (run the check first; models are never downloaded automatically)'); }
    return m;
  };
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

  /* ---------- which function answers for a model ---------- */
  const PASS_CODES = ['TIMEOUT', 'BAD_MODEL_OUTPUT', 'OUTPUT_TOO_LARGE', 'OLLAMA_NOT_RUNNING', 'OLLAMA_UNREACHABLE', 'OLLAMA_MODEL_ERROR', 'OLLAMA_HTTP', 'OLLAMA_PROTOCOL'];
  function brainFn(agent, model, runId) {
    if (model.runtime === 'mock') return agent === 'brain_a' ? (ct, io) => brains.brainA.plan(ct, io) : (ct, io) => brains.brainB.implement(ct, io);
    if (!deps.ollama) throw err('RUNTIME_UNAVAILABLE', 'no local model server is configured');
    const readPlan = (ref) => { const row = ctx.db.get('SELECT rel FROM dual_artifacts WHERE artifact_id = ? AND run_id = ?', ref.artifactId, runId); if (!row) throw err('INTEGRITY', 'unknown plan'); return ctx.store.readVerified(row.rel, ref.sha256).toString('utf8'); };
    const b = createOllamaBrain({ client: deps.ollama, modelKey: model.model_key, readPlan, timeoutMs: deps.generationTimeoutMs });
    return agent === 'brain_a' ? (ct, io) => b.plan(ct, io) : (ct, io) => b.implement(ct, io);
  }
  function recordFootprint(key, mb) {
    try { ctx.db.run('INSERT INTO model_footprints(model_key, measured_mb, samples, measured_at, source) VALUES (?,?,1,?,?) ON CONFLICT(model_key) DO UPDATE SET measured_mb = MAX(measured_mb, excluded.measured_mb), samples = samples + 1, measured_at = excluded.measured_at', key, mb, iso(), 'ollama /api/ps'); } catch (_) { /* shutting down */ }
  }
  const latestProbe = (key) => ctx.db.get('SELECT * FROM runtime_probes WHERE model_key = ? ORDER BY probe_id DESC LIMIT 1', key);

  // one brain call under the compute lease, with streaming progress, cancellation, confirmed unload and validation of what comes back
  async function callBrain(run, cancel, agent, modelKey, contract, schemaName) {
    const m = ctx.db.get('SELECT * FROM runtime_models WHERE model_key = ?', modelKey);
    const errsIn = contracts.check('taskContract', contract); if (errsIn.length) throw err('CONTRACT_VIOLATION', 'task contract: ' + errsIn[0]);
    const fn = brainFn(agent, m, run.run_id);
    if (m.runtime === 'ollama') {                                                                // never download, never substitute another model
      let installed = false; try { installed = (await deps.ollama.tags()).some((t) => t.name === modelKey); } catch (e) { throw err(e.code === 'OLLAMA_NOT_RUNNING' ? 'OLLAMA_NOT_RUNNING' : 'BRAIN_ERROR', e.message); }
      if (!installed) throw err('MODEL_NOT_INSTALLED', modelKey + ' is not installed in the local model server (nothing was downloaded and no other model was substituted)');
    }
    const fp = ctx.db.get('SELECT measured_mb FROM model_footprints WHERE model_key = ?', modelKey);
    const estMb = fp ? Math.max(256, Math.ceil(fp.measured_mb * 1.15)) : m.est_memory_mb;                // a measurement replaces the registered guess
    const lease = await ctx.leases.acquire({ kind: 'inference', ownerId: run.run_id, modelKey, estMb, waitMs: deps.leaseWaitMs || 0 });
    event(run.run_id, 'orchestrator', 'lease.acquired', { model: modelKey, runtime: m.runtime, estMb, estimate: fp ? 'measured' : 'registered' });
    let out; let unloadFailed = false; let lastAt = 0; let lastChars = 0; let logged = 0;
    /* IN-FLIGHT MEMORY WATCHDOG (real models only). Admission checks memory once, when the model is acquired; other applications can take memory afterwards
     * (observed: free memory fell below the floor in 7 of 32 real runs). While the model loads and generates, free memory is sampled; SUSTAINED below the floor
     * (two samples in a row, never a single blip) aborts the generation, the existing 'finally' unloads the model (confirmed) and releases the lease, and the run
     * becomes BLOCKED (resumable after approval), never a forced continuation. */
    const measureFree = deps.measureFreeMb || (async () => Math.floor(require('os').freemem() / 1048576));
    const callAc = new AbortController(); const forwardAbort = () => callAc.abort(); cancel.ac.signal.addEventListener('abort', forwardAbort, { once: true });
    const wd = { tripped: null, low: 0, timer: null };
    if (m.runtime === 'ollama' && deps.watchdog !== false) {
      const floor = ctx.leases.FLOOR_MB; const needLow = deps.watchdogSamples || 2;
      wd.timer = setInterval(async () => {
        if (wd.tripped) return; let f; try { f = await measureFree(); } catch (_) { return; }
        if (typeof f !== 'number' || wd.tripped) return;
        wd.low = f < floor ? wd.low + 1 : 0;
        if (wd.low >= needLow) { wd.tripped = { freeMb: f, floorMb: floor }; try { event(run.run_id, 'orchestrator', 'brain.watchdog', { model: modelKey, freeMb: f, floorMb: floor, action: 'abort generation, unload model, block run' }); } catch (_) { /* closing */ } callAc.abort(); }
      }, deps.watchdogMs || 1000);
      if (wd.timer.unref) wd.timer.unref();
    }
    const io = {
      signal: callAc.signal,
      onProgress: (pr) => { const t = Date.now(); if (logged < 200 && (t - lastAt > 750) && (pr.chars - lastChars >= 200 || (pr.thinkingChars > 0 && lastChars === 0))) { lastAt = t; lastChars = pr.chars; logged++; event(run.run_id, agent, 'brain.progress', { chars: pr.chars, thinkingChars: pr.thinkingChars }); } },
      stats: (st) => event(run.run_id, agent, 'brain.stats', st)
    };
    let sampled = false;
    const baseProgress = io.onProgress;
    io.onProgress = (pr) => { baseProgress(pr); if (!sampled && m.runtime === 'ollama') { sampled = true; deps.ollama.ps().then((l) => { const me = l.find((x) => x.name === modelKey); if (me && me.sizeBytes > 0) recordFootprint(modelKey, Math.ceil(me.sizeBytes / 1048576)); }).catch(() => {}); } };
    try {
      try { out = await fn(contract, io); }
      catch (e1) {
        // the model server may have restarted or dropped the connection: ONE retry, only after it answers again, never after a cancel
        if (!cancel.value && e1 && ['OLLAMA_UNREACHABLE', 'OLLAMA_PROTOCOL'].includes(e1.code) && m.runtime === 'ollama') {
          event(run.run_id, 'orchestrator', 'brain.retry', { model: modelKey, after: e1.code });
          await deps.ollama.version();
          out = await fn(contract, io);
        } else throw e1;
      }
    }
    catch (e) {
      if (wd.tripped && !cancel.value) throw err('BLOCKED_RESOURCE', 'free memory fell to ' + wd.tripped.freeMb + ' MB, below the ' + wd.tripped.floorMb + ' MB floor, while ' + modelKey + ' was generating; the model was unloaded and nothing was forced');
      if (cancel.value || (e && e.code === 'CANCELLED')) throw err('CANCELLED', 'cancelled');
      if (e && e.code === 'BAD_MODEL_OUTPUT' && typeof e.raw === 'string') {          // not JSON: is it ALSO an attempt at something? then it is a security rejection, never a formatting one
        const labels = contracts.policyRaw(e.raw);
        if (labels.length) { event(run.run_id, agent, 'output.rejected', { schema: schemaName, reason: 'policy: ' + labels.join(', '), rawSha256: sha(e.raw), rawChars: e.raw.length }); const ex = err('CONTRACT_VIOLATION', agent + ' output rejected: policy: ' + labels.join(', ')); ex.reasons = ['policy: ' + labels.join(', ')]; throw ex; }
      }
      throw err(e && PASS_CODES.includes(e.code) ? e.code : 'BRAIN_ERROR', agent + ' failed: ' + String(e && e.message).slice(0, 120));
    } finally {
      if (wd.timer) clearInterval(wd.timer); cancel.ac.signal.removeEventListener('abort', forwardAbort);
      if (m.runtime === 'ollama') { let gone = false; try { gone = await deps.ollama.unload(modelKey, deps.unloadWaitMs); } catch (_) { /* reported below */ } event(run.run_id, 'orchestrator', 'model.unload', { model: modelKey, confirmed: gone }); unloadFailed = !gone; }
      ctx.leases.release(lease.leaseId, unloadFailed ? 'unload not confirmed' : 'brain call finished'); event(run.run_id, 'orchestrator', 'lease.released', { model: modelKey });
    }
    if (unloadFailed) throw err('UNLOAD_UNCONFIRMED', modelKey + ' is still loaded after the unload request; the run was stopped so the next step does not start on a full memory');
    if (cancel.value) throw err('CANCELLED', 'cancelled');
    // the policy scan runs on EVERY parsed answer, also on one that fails the schema: an unsafe path or a forbidden field must not hide behind a missing field
    const errs = contracts.check(schemaName, out).concat(contracts.policyScan(out).map((p) => 'policy: ' + p));
    if (errs.length) { event(run.run_id, agent, 'output.rejected', { schema: schemaName, reason: errs[0] }); const ex = err('CONTRACT_VIOLATION', agent + ' output rejected: ' + errs[0]); ex.reasons = errs; throw ex; }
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
      const plan = await callBrain(run(), cancel, 'brain_a', r0.brain_a_model, t1.contract, 'plan');
      const planArt = storeArtifact(runId, task, 'plan', 'brain_a', plan); endTask(task, 'done');
      /* implementation (Brain B), by handoff of the plan */
      if (!allowed('brain_b', 'patch.propose')) throw err('CAPABILITY_DENIED', 'brain_b may not propose patches');
      setStatus(runId, 'executing');
      const h1 = { schemaVersion: 1, from: 'brain_a', to: 'brain_b', artifactId: planArt.artifactId, sha256: planArt.sha256 };
      resolveHandoff(h1, 'brain_b');
      const planRef = { artifactId: planArt.artifactId, sha256: planArt.sha256 };
      let ordN = 2; const nextOrd = () => ++ordN;
      /* One coder step. A malformed answer (rejected by the strict output contract) is not a dead end while repair budget is left: the reason is
       * recorded, one repair is spent, and the coder is asked again with that reason as feedback. Handoff / task-contract violations and every other
       * error still end the run. */
      // only plain SHAPE mistakes qualify (missing field, wrong type, empty list); anything that looks like a policy violation (unknown property such as a verdict or tool
      // request, unsafe path, oversize) ends the run exactly as before
      const BENIGN = /(: required|: expected \w+, got \w+|: fewer than \d+ items)$/;
      const malformedOnly = (rs) => Array.isArray(rs) && rs.length > 0 && rs.every((x) => BENIGN.test(x));
      const coderStep = async (kind, feedback) => {
        let kd = kind; let fb = feedback;
        for (;;) {
          const t = newTask(runId, kd === 'implement' ? 2 : nextOrd(), 'brain_b', kd, (id) => contractFor(id, 'brain_b', kd, planRef, fb)); task = t.id;
          try {
            const p = await callBrain(run(), cancel, 'brain_b', r0.brain_b_model, t.contract, 'patchProposal');
            const a = storeArtifact(runId, task, 'patch_proposal', 'brain_b', p); endTask(task, 'done'); return { patch: p, art: a };
          } catch (e) {
            const cur = run();
            // two repairable kinds, both format mistakes: (1) valid JSON with a plain shape error, (2) an answer that is not JSON at all (prose, truncated text).
            // Neither is a security event: nothing in the answer is executed or fed back (the feedback is OUR text, never the model's), and the retry meets the same
            // contract and verifier. Timeouts, oversize, resource and every policy violation are NOT in this set.
            const notJson = !!(e && e.code === 'BAD_MODEL_OUTPUT');
            const shape = !!(e && e.code === 'CONTRACT_VIOLATION' && /output rejected/.test(String(e.message)) && malformedOnly(e.reasons));
            if ((notJson || shape) && deps.formatRepair !== false && !cancel.value && cur.repairs_used < cur.repair_limit) {
              const reason = notJson ? 'the answer was not valid JSON' : String(e.message).replace(/^.*output rejected:\s*/, '').slice(0, 150);
              endTask(task, 'failed'); c.db.run('UPDATE dual_runs SET repairs_used = repairs_used + 1 WHERE run_id = ?', runId);
              event(runId, 'orchestrator', 'brain.repair', { after: notJson ? 'NOT_JSON' : 'OUTPUT_REJECTED', reason, repairsUsed: cur.repairs_used + 1, repairLimit: cur.repair_limit });
              kd = 'repair'; fb = [notJson ? 'your previous answer was not valid JSON: reply with the JSON object only, no other text' : 'your previous answer was rejected by the output contract: ' + reason]; continue;
            }
            throw e;
          }
        }
      };
      let { patch, art } = await coderStep('implement', []);
      /* verification, with bounded repair */
      for (;;) {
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
        ({ patch, art } = await coderStep('repair', feedback));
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
    const cancel = { value: false, ac: new AbortController() }; const a = { runId, cancel };
    a.promise = execute(runId, cancel).then(() => { if (active === a) active = null; });
    active = a; return { runId, status: 'planning' };
  }
  function cancelRun(runId) {
    const c = need(); const r = c.db.get('SELECT status FROM dual_runs WHERE run_id = ?', runId); if (!r) throw err('NO_SUCH_RUN', 'unknown run');
    if (active && active.runId === runId) { active.cancel.value = true; active.cancel.ac.abort(); return { runId, status: 'cancelling' }; }
    if (['created', 'awaiting_approval', 'approved', 'blocked'].includes(r.status)) { setStatus(runId, 'cancelled', { actor: 'user' }); return { runId, status: 'cancelled' }; }
    throw err('ILLEGAL_STATE', 'a run in state ' + r.status + ' cannot be cancelled');
  }

  /* ---------- reading ---------- */
  const runView = (r) => ({ run_id: r.run_id, title: r.title, status: r.status, brain_a_model: r.brain_a_model, brain_b_model: r.brain_b_model, repair_limit: r.repair_limit, repairs_used: r.repairs_used, failure_code: r.failure_code, failure_detail: r.failure_detail, created_at: r.created_at, ended_at: r.ended_at, verification_scope: 'structural', tests_run: false });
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
  /* DB-5.7 (C3): judge a stored patch proposal against the OPEN project with the application's own workspace guard. Read-only; names and fixed reason codes only. */
  function checkProposal(artifactId) {
    const c = need(); const row = c.db.get('SELECT * FROM dual_artifacts WHERE artifact_id = ?', artifactId); if (!row) throw err('NO_SUCH_ARTIFACT', 'unknown artifact');
    if (row.kind !== 'patch_proposal') throw err('NOT_A_PATCH', 'only a patch proposal can be checked against a project');
    const art = getArtifact(artifactId).artifact; const changes = art.content && Array.isArray(art.content.changes) ? art.content.changes : [];
    const r = require('./workspace-check').checkProposal(changes, deps.workspace || null);
    c.audit.append('user', 'dual.proposal.check', 'artifact', artifactId, { workspaceOpen: r.workspaceOpen, ok: r.ok, files: r.files.length, rejected: r.files.filter((f) => f.status !== 'ok').map((f) => f.code) });
    return { artifactId, workspaceOpen: r.workspaceOpen, clean: r.ok, verdicts: r.files };       // not named `files`: the response leak guard rejects path-like key names      // `clean`, not `ok`: `ok` is the envelope's own field
  }
  const displayable = (o) => (o && Array.isArray(o.files) ? (({ files, ...rest }) => Object.assign(rest, { changes: files.map((f) => ({ target: f.path, op: f.op, content: f.content })) }))(o) : o);
  // read-only look at the local model server: which registered models are installed, and what is loaded right now. It never downloads or loads anything.
  async function probe() {
    const c = need(); if (!deps.ollama) return { server: { running: false, version: null, loaded: [] }, models: modelsView() };
    let version = null, tags = null, loaded = [];
    try { version = await deps.ollama.version(); tags = await deps.ollama.tags(); loaded = (await deps.ollama.ps()).map((m) => m.name); } catch (_) { /* recorded as not running below */ }
    for (const m of c.db.all("SELECT model_key FROM runtime_models WHERE runtime = 'ollama'")) {
      const t = tags && tags.find((x) => x.name === m.model_key);
      c.db.run('INSERT INTO runtime_probes(model_key, probed_at, server_version, installed, size_bytes, digest, detail_json) VALUES (?,?,?,?,?,?,?)', m.model_key, iso(), version, t ? 1 : 0, t ? t.size : null, t ? t.digest : null, JSON.stringify(tags ? { loaded: loaded.includes(m.model_key) } : { reason: 'the local model server did not answer' }));
    }
    c.audit.append('system', 'dual.probe', 'runtime', 'ollama', { running: !!tags, version, installed: c.db.all('SELECT model_key FROM runtime_probes WHERE probe_id IN (SELECT MAX(probe_id) FROM runtime_probes GROUP BY model_key) AND installed = 1').map((x) => x.model_key) });
    return { server: { running: !!tags, version, loaded }, models: modelsView() };
  }
  function modelsView() {
    return ctx.db.all('SELECT model_key, display_name, role, runtime, est_memory_mb FROM runtime_models WHERE enabled = 1 ORDER BY runtime, role, model_key').map((m) => {
      const pr = m.runtime === 'ollama' ? latestProbe(m.model_key) : null;
      const fp = ctx.db.get('SELECT measured_mb, measured_at FROM model_footprints WHERE model_key = ?', m.model_key);
      return Object.assign({}, m, { measured_mb: fp ? fp.measured_mb : null, installed: m.runtime === 'mock' ? true : !!(pr && pr.installed), probed_at: pr ? pr.probed_at : null, size_bytes: pr ? pr.size_bytes : null, note: m.runtime === 'ollama' && !(pr && pr.installed) ? 'not installed: it is never downloaded automatically' : null });
    });
  }
  const models = () => { need(); return { models: modelsView() }; };
  async function resources() {
    const c = need(); const lease = c.leases.active(); const free = await (deps.measureFreeMb || (async () => Math.floor(require('os').freemem() / 1048576)))();
    return { resources: { freeMemoryMb: free, floorMb: c.leases.FLOOR_MB, activeLease: lease ? { kind: lease.kind, owner: lease.owner_id, model: lease.model_key } : null, models: modelsView(), policies: c.db.all('SELECT agent, capabilities_json FROM agent_capability_policies ORDER BY agent').map((p) => ({ agent: p.agent, capabilities: parse(p.capabilities_json, []) })) } };
  }
  const status = () => { const on = enabled(); return { enabled: on, handoffEnabled: handoffEnabled(), phase: 'DB-4: workspace and control plane; mock brains and local Ollama models (proposals only, nothing is written to any project, no model is ever downloaded)', activeRun: active ? active.runId : null, runs: on && ctx ? ctx.db.get('SELECT COUNT(*) n FROM dual_runs').n : 0 }; };
  function setHandoffEnabled(on) {
    need(); handoffFlag.set(on === true); ensure().audit.append('user', 'dual.handoff.flag', 'flag', 'dualBrainHandoff', { enabled: on === true });
    return { enabled: handoffEnabled() };
  }
  function handoffs() {
    if (!ctx.handoffs) ctx.handoffs = require('./handoff').createHandoffs({
      db: ctx.db, audit: ctx.audit, approvals: ctx.approvals, workspace: deps.workspace, enabled: handoffEnabled, clock,
      isolation: deps.isolation || require('./isolation').createIsolation(), execLedger: deps.execLedger || null,
      readArtifact: (id) => { const r = ctx.db.get('SELECT * FROM dual_artifacts WHERE artifact_id = ?', id); if (!r) return null; return { artifact_id: r.artifact_id, run_id: r.run_id, kind: r.kind, sha256: r.sha256, content: getArtifact(id).artifact.content }; }
    });
    return ctx.handoffs;
  }
  const hand = (fn) => { need(); ensure(); return fn(handoffs()); };
  function setEnabled(on) { flag.set(on === true); if (on === true) ensure().audit.append('user', 'dual.flag.set', 'flag', 'dualBrain', { enabled: true }); else if (ctx) ctx.audit.append('user', 'dual.flag.set', 'flag', 'dualBrain', { enabled: false }); return { enabled: enabled() }; }

  // acceptance criteria are part of the approved parameters: record them once, in the journal, so execution reads exactly what was approved
  const createRunWithParams = (req) => { const r = createRun(req); event(r.runId, 'user', 'run.params', { acceptance: (req.acceptance || []).map((a) => ({ name: a.path, mustContain: a.mustContain })) }); return r; };

  return {
    enabled, status, setEnabled, createRun: createRunWithParams, approveRun, startRun, cancelRun, probe, models, runs: listRuns, run: getRun, events: (req) => getEvents(req.runId, req.after, req.limit), artifact: getArtifact, checkProposal, resources,
    handoffEnabled, setHandoffEnabled,
    handoffPrepare: (req) => hand((h) => h.prepare(req.artifactId, req.commands)), handoffApprove: (id, decision) => hand((h) => h.approve(id, decision)), handoffTake: (id) => hand((h) => h.take(id)),
    handoffAssess: (id) => hand((h) => h.assess(id)), handoffCancel: (id) => hand((h) => h.cancel(id)), handoffs: () => hand((h) => h.list()), handoff: (id) => hand((h) => h.get(id)),
    // not reachable from the page (no IPC): the hook a real isolation + execution ledger will use
    _reportTests: (id, runIds) => hand((h) => h.reportTests(id, runIds)), _revision: (id) => hand((h) => h.revision(id)),
    internal: { ensure, awaitRun: (id) => (active && active.runId === id ? active.promise : Promise.resolve(null)), active: () => (active ? active.runId : null), abandon: () => { if (active) { active.cancel.value = true; active.cancel.ac.abort(); } } }
  };
}

module.exports = { createDualBrain, FLAG_ENV };

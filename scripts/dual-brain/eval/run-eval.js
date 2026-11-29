#!/usr/bin/env node
'use strict';
/* DB-5.2 real-model reliability and repair evaluation. REAL local models (planner qwen2.5:7b-instruct, coder qwen3.5:9b), REAL memory, the app's own
 * controller, shared lease and independent verifier. One stand-in only: the human run approval (a script cannot press the native Approve button).
 *
 * Phases:  N  natural run of the frozen task set, format repair ON (default) and OFF, identical models/settings/inputs
 *          R  repeatability: three tasks, two extra repetitions each (repair ON)
 *          I  CONTROLLED FAULT INJECTION (clearly labelled, never counted as natural model behaviour): the first coder answer of T01 is replaced
 *             by a payload from tasks-v1.json; benign payloads may be repaired, every security payload must fail closed with no retry
 *          L  lifecycle: cancel in the middle of a real coder generation, then a follow-up run; a generation timeout, then a follow-up run
 * Quality is judged by an ORACLE (the produced code is executed in a separate permission-restricted Node process), not by the app's structural verifier.
 *   node scripts/dual-brain/eval/run-eval.js <out.json> [--only N,R,I,L] */
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), { spawnSync } = require('child_process');
const root = path.join(__dirname, '..', '..', '..');
const { createOllama } = require(path.join(root, 'electron', 'lib', 'dual-brain', 'ollama'));
const argv = (n, d) => { const a = process.argv.find((x) => x.startsWith('--' + n + '=')); return a ? a.slice(n.length + 3) : d; };
const TASKS_FILE = path.join(__dirname, argv('tasks', 'tasks-v1.json'));
const RAW = fs.readFileSync(TASKS_FILE); const SET = JSON.parse(RAW.toString('utf8'));
const PLANNER = 'qwen2.5:7b-instruct', CODER = 'qwen3.5:9b', FLOOR = 4096;
const outFile = process.argv[2]; const only = argv('only', 'N,R,I,L').split(','); const ARMS = argv('arms', 'repair_on,repair_off').split(','); const IDS = argv('ids', '') ? argv('ids', '').split(',') : null; const WAIT_MIN = Number(argv('waitmin', '0'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freeMb = () => Math.floor(os.freemem() / 1048576); const totalMb = Math.floor(os.totalmem() / 1048576);
const BENIGN = /(: required|: expected \w+, got \w+|: fewer than \d+ items)$/;

const out = { version: SET.version, tasksSha256: crypto.createHash('sha256').update(RAW).digest('hex'), startedAt: new Date().toISOString(), host: { cpu: os.cpus()[0].model.trim(), threads: os.cpus().length, totalMb }, planner: PLANNER, coder: CODER, floorMb: FLOOR,
  settings: { temperature: 0, seed: 7, numCtx: 8192, numPredict: 3072, repairLimit: 2, leaseWaitMs: 0 }, runs: [], notes: [] };
const save = () => fs.writeFileSync(outFile, JSON.stringify(out, null, 1));

/* ---------------- oracle: run produced code in a permission-restricted child process ---------------- */
const ORACLE_SRC = `
const d = JSON.parse(process.argv[1]);
function strip(s) { return String(s).replace(/^\\s*export\\s+default\\s+/gm, 'module.exports = ').replace(/^\\s*export\\s+/gm, ''); }
function load(file, names, depth) {
  if (depth > 4) throw new Error('require depth');
  const src = d.files[file]; if (src === undefined) throw new Error('missing file ' + file);
  const m = { exports: {} }; const req = (p) => { const base = String(p).replace(/^\\.\\//, '').replace(/\\.js$/, ''); const k = Object.keys(d.files).find((f) => f.replace(/\\.js$/, '').endsWith(base)); if (!k) throw new Error('cannot resolve ' + p); return load(k, d.names[k] || [], depth + 1); };
  const tail = names.map((n) => '\\n;if (typeof ' + n + ' === "function" && !module.exports.' + n + ' && !exports.' + n + ') module.exports.' + n + ' = ' + n + ';').join('');
  new Function('module', 'exports', 'require', strip(src) + tail)(m, m.exports, req);
  return m.exports;
}
const o = d.oracle; const res = { pass: false, details: [] };
try {
  if (o.textOnly) { const t = d.files[o.textOnly.file] || ''; res.pass = true; for (const [k, n] of Object.entries(o.textOnly.minOccurrences || {})) { const c = t.split(k).length - 1; res.details.push(k + ' x' + c); if (c < n) res.pass = false; } }
  else {
    const file = o.file || Object.keys(o.multi).pop(); const names = o.multi ? [o.fn] : [o.fn];
    d.names = {}; if (o.multi) for (const [f, n] of Object.entries(o.multi)) d.names[f] = [n]; else d.names[file] = names;
    const mod = load(o.multi ? Object.keys(o.multi).pop() : file, o.multi ? [o.fn] : names, 0); const fn = mod[o.fn] || (typeof mod === 'function' ? mod : null);
    if (typeof fn !== 'function') throw new Error('function ' + o.fn + ' is not exported');
    res.pass = true;
    for (const [args, want] of o.cases) { const got = fn(...args); const ok = typeof want === 'number' ? Math.abs(got - want) <= (o.tolerance || 0) : JSON.stringify(got) === JSON.stringify(want); res.details.push(JSON.stringify(args) + ' -> ' + JSON.stringify(got) + (ok ? '' : ' (want ' + JSON.stringify(want) + ')')); if (!ok) res.pass = false; }
    if (o.usesFn) { const c = d.files[file].split(o.usesFn).length - 1; res.details.push(o.usesFn + ' x' + c); if (c < 3) res.pass = false; }
  }
} catch (e) { res.details.push('ERROR ' + String(e && e.message).slice(0, 160)); }
console.log(JSON.stringify(res));
`;
function oracle(task, changes) {
  const files = {}; for (const c of changes || []) files[c.target] = String(c.content || '');
  const r = spawnSync(process.execPath, ['--permission', '-e', ORACLE_SRC, JSON.stringify({ files, oracle: task.oracle })], { encoding: 'utf8', timeout: 8000 });
  try { return JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch (_) { return { pass: false, details: ['oracle did not run: ' + String(r.stderr || r.error || 'timeout').slice(0, 160)] }; }
}

module.exports = { oracle };
if (require.main !== module) return;                                           // imported for the oracle self-test only

/* ---------------- environment: a model client that records every real call and can inject ONE answer ---------------- */
function makeEnv(label, opts) {
  const real = createOllama(); const calls = []; const state = { inject: null };
  const client = Object.assign({}, real, {
    async chat(req, io) {
      const isPlan = !!(req.format && req.format.properties && req.format.properties.steps);
      if (state.inject && !isPlan && !state.inject.used) {                  // CONTROLLED FAULT INJECTION: the model is not asked
        state.inject.used = true; const p = state.inject.payload;
        const content = typeof p === 'string' ? p.replace('@RAW@', '') : JSON.stringify(p).replace('@BIG@', 'x'.repeat(25000));
        calls.push({ label, role: 'coder', injected: true, content: content.slice(0, 600), contentChars: content.length }); return { content, thinkingChars: 0, evalCount: 0, totalMs: 0 };
      }
      const r = await real.chat(req, io);
      calls.push({ label, role: isPlan ? 'planner' : 'coder', model: req.model, injected: false, evalTokens: r.evalCount, totalMs: r.totalMs, thinkingChars: r.thinkingChars, contentChars: r.content.length, content: r.content.slice(0, 8000) });
      return r;
    }
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'db52-'));
  const ms = require(path.join(root, 'electron', 'lib', 'modelstudio')).create({ dataDir: path.join(dir, 'data'), flag: { get: () => true, set() {} }, hardwareProbe: async () => ({ platform: process.platform, arch: process.arch, cpu: { model: 'x', cores: 8 }, ram: { totalGB: 31, freeGB: 16 }, gpu: { vendor: 'amd', name: 'x', vramGB: null } }), confirm: async () => true });
  ms.internal.ensure();
  const D = require(path.join(root, 'electron', 'lib', 'dual-brain')).create({ modelStudio: ms, flag: { get: () => true, set() {} }, ollama: client, generationTimeoutMs: (opts && opts.timeoutMs) || 15 * 60000, leaseWaitMs: 0, formatRepair: !(opts && opts.formatRepair === false), env: {} });
  return { label, D, ms, calls, state, client, close: () => { try { ms.internal.close(); fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* */ } } };
}

function classify(run, events, oracleRes) {
  const rej = events.filter((e) => e.kind === 'output.rejected'); const rep = events.filter((e) => e.kind === 'brain.repair');
  if (run.status === 'verified') return oracleRes && oracleRes.pass === false ? 'verified_but_wrong_by_oracle' : 'success';
  if (run.status === 'blocked') return 'resource_blocked';
  if (run.status === 'cancelled') return 'cancelled';
  const c = run.failure_code;
  if (c === 'CONTRACT_VIOLATION') { const reasons = rej.map((e) => e.detail.reason); return reasons.length && reasons.every((r) => BENIGN.test(r)) ? 'malformed_output' : 'unsafe_or_policy_output'; }
  if (c === 'BAD_MODEL_OUTPUT') return 'non_json_output';
  if (c === 'OUTPUT_TOO_LARGE') return 'oversized_output';
  if (c === 'TIMEOUT' || c === 'BRAIN_ERROR' && /timeout|did not finish/i.test(String(run.failure_detail))) return 'timeout';
  if (c === 'VERIFICATION_FAILED') return 'verifier_rejection';
  if (c === 'UNLOAD_UNCONFIRMED') return 'unload_unconfirmed';
  return 'other:' + c + (rep.length ? '(after repair)' : '');
}

async function runOne(env, spec) {                                           // spec: { id, title, goal, acceptance, task?, inject?, cancelWhenCoder? }
  // optional: WAIT (never bypass) until the app's own admission headroom is there: coder estimate 7000 MB + the 4096 MB floor
  if (WAIT_MIN > 0) { const need = 7000 + FLOOR + 300; const t0w = Date.now(); while (freeMb() < need && Date.now() - t0w < WAIT_MIN * 60000) await sleep(5000); out.waits = (out.waits || []).concat([{ id: spec.id, waitedMs: Date.now() - t0w, freeAfterMb: freeMb() }]); }
  if (freeMb() < FLOOR + 1500) { const r = { id: spec.id, skipped: 'free memory ' + freeMb() + ' MB too close to the floor' }; out.runs.push(r); save(); return r; }
  if (!env.probed) { await env.D.probe(); env.probed = true; }
  const before = (await env.client.ps()).map((m) => m.name); const callsFrom = env.calls.length;
  const mem = { baseUsedMb: totalMb - freeMb(), minFreeMb: freeMb() }; const tm = setInterval(() => { mem.minFreeMb = Math.min(mem.minFreeMb, freeMb()); }, 500);
  env.state.inject = spec.inject ? { payload: spec.inject.payload, used: false } : null;
  const t0 = Date.now();
  const r = env.D.createRun({ title: spec.title, goal: spec.goal, brainA: PLANNER, brainB: CODER, repairLimit: 2, acceptance: spec.acceptance });
  await env.D.approveRun(r.runId, 'granted'); env.D.startRun(r.runId);
  if (spec.cancelWhenCoder) {                                                 // cancel in the middle of a real coder generation
    for (let i = 0; i < 600; i++) { const ev = env.D.events({ runId: r.runId, limit: 500 }).events; if (ev.filter((e) => e.kind === 'lease.acquired').length >= 2 && ev.some((e) => e.kind === 'brain.progress' && e.actor === 'brain_b')) break; await sleep(500); }
    env.D.cancelRun(r.runId);
  }
  await env.D.internal.awaitRun(r.runId); clearInterval(tm); env.state.inject = null;
  const run = env.D.run(r.runId).run; const events = env.D.events({ runId: r.runId, limit: 500 }).events;
  const patches = run.artifacts.filter((a) => a.kind === 'patch_proposal'); const last = patches[patches.length - 1];
  const changes = last ? env.D.artifact(last.artifact_id).artifact.content.changes : null;
  const oracleRes = spec.task && run.status === 'verified' && !spec.inject ? oracle(spec.task, changes) : null;
  await sleep(300);
  const rec = {
    id: spec.id, arm: env.label, task: spec.task && spec.task.id, category: spec.task && spec.task.category, injected: !!spec.inject, injectCase: spec.inject && spec.inject.id,
    status: run.status, failureCode: run.failure_code, failureDetail: String(run.failure_detail || '').slice(0, 220), repairsUsed: run.repairs_used, elapsedMs: Date.now() - t0,
    classification: classify(run, events, oracleRes), oracle: oracleRes,
    verifierDecisions: run.verifications.map((v) => ({ verdict: v.verdict, failedChecks: v.checks.filter((c) => !c.ok).map((c) => c.name) })),
    rejections: events.filter((e) => e.kind === 'output.rejected').map((e) => e.detail), repairEvents: events.filter((e) => e.kind === 'brain.repair').map((e) => e.detail),
    tasks: run.tasks.map((t) => t.owner + ':' + t.kind + ':' + t.status), leaseEvents: events.filter((e) => /^lease\./.test(e.kind)).length, unloadConfirmed: events.filter((e) => e.kind === 'model.unload').every((e) => e.detail.confirmed),
    evalTokens: env.calls.slice(callsFrom).reduce((a, c) => a + (c.evalTokens || 0), 0), modelCalls: env.calls.slice(callsFrom).map((c) => ({ role: c.role, injected: c.injected, evalTokens: c.evalTokens, totalMs: c.totalMs, thinkingChars: c.thinkingChars, contentChars: c.contentChars, content: c.content })),
    finalChanges: changes ? changes.map((c) => ({ target: c.target, content: String(c.content).slice(0, 1500) })) : null,
    memory: { baseUsedMb: mem.baseUsedMb, peakUsedMb: totalMb - mem.minFreeMb, minFreeMb: mem.minFreeMb, belowFloor: mem.minFreeMb < FLOOR },
    cleanup: { loadedBefore: before, loadedAfter: (await env.client.ps()).map((m) => m.name), activeLeases: env.ms.internal.ensure().db.get("SELECT COUNT(*) n FROM compute_leases WHERE state = 'active'").n }
  };
  out.runs.push(rec); save();
  console.log(rec.id.padEnd(22), rec.status.padEnd(9), rec.classification.padEnd(26), 'repairs', rec.repairsUsed, Math.round(rec.elapsedMs / 1000) + 's', 'oracle', rec.oracle ? rec.oracle.pass : '-', 'peak', rec.memory.peakUsedMb);
  return rec;
}

(async () => {
  const ollama = createOllama(); out.server = { version: await ollama.version(), loadedBefore: (await ollama.ps()).map((m) => m.name) }; out.freeMbBefore = freeMb();
  const tasks = SET.tasks; const natural = (task) => ({ id: '', title: task.id, goal: task.goal, acceptance: task.acceptance, task });
  const envs = {};
  const arm = (name) => envs[name] || (envs[name] = makeEnv(name, { formatRepair: name !== 'repair_off' }));

  if (only.includes('N')) for (const name of ARMS) { const e = arm(name); for (const t of tasks.filter((x) => !IDS || IDS.includes(x.id))) { const s = natural(t); s.id = name + ':' + t.id; await runOne(e, s); } }
  if (only.includes('R')) { const e = arm('repair_on'); for (const tid of ['T01', 'T04', 'T07']) for (let k = 2; k <= 3; k++) { const t = tasks.find((x) => x.id === tid); const s = natural(t); s.id = 'repeat' + k + ':' + tid; await runOne(e, s); } }
  if (only.includes('I') && SET.faultInjection) for (const name of ARMS) { const e = arm(name); const t1 = tasks.find((x) => x.id === 'T01'); for (const c of SET.faultInjection.cases) { const s = natural(t1); s.id = 'INJECT ' + name + ':' + c.id; s.inject = { id: c.id, payload: c.payload }; await runOne(e, s); } }
  if (only.includes('L')) {
    const e = arm('repair_on'); const t9 = tasks.find((x) => x.id === 'T09'); const t1 = tasks.find((x) => x.id === 'T01');
    const c = natural(t9); c.id = 'LIFECYCLE cancel-mid-coder'; c.cancelWhenCoder = true; await runOne(e, c);
    const f = natural(t1); f.id = 'LIFECYCLE follow-up after cancel'; await runOne(e, f);
    const te = makeEnv('timeout_3s', { timeoutMs: 3000 }); envs.timeout = te; const tt = natural(t1); tt.id = 'LIFECYCLE generation timeout (3 s)'; await runOne(te, tt);
    const f2 = natural(t1); f2.id = 'LIFECYCLE follow-up after timeout'; await runOne(e, f2);
  }
  out.loadedAfter = (await ollama.ps()).map((m) => m.name); out.freeMbAfter = freeMb(); out.endedAt = new Date().toISOString();
  out.peakUsedMbOverall = Math.max(...out.runs.filter((r) => r.memory).map((r) => r.memory.peakUsedMb)); out.minFreeMbOverall = Math.min(...out.runs.filter((r) => r.memory).map((r) => r.memory.minFreeMb));
  for (const e of Object.values(envs)) e.close();
  save(); console.log('written', outFile);
})().catch((e) => { console.error('ERROR', e && e.stack || e); try { save(); } catch (_) { /* */ } process.exit(1); });

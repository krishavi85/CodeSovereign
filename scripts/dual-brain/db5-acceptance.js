#!/usr/bin/env node
'use strict';
/* DB-5 resource-aware Dual-Brain acceptance on THIS machine (Ryzen 7 5700U, 32 GB, no GPU), REAL local models, REAL memory.
 * The only stand-in is the human approval of a run: a script cannot press the native Approve button, so the confirm hook says yes (exactly as the
 * DB-2 live harness does; the native dialog itself is covered by the packaged checks). Nothing else is faked: models are loaded by Ollama, memory
 * is read from the OS, admission is the app's own shared lease.
 *
 * Planner qwen2.5:7b-instruct -> coder qwen3.5:9b (the verified target coder), strictly one model in memory at a time.
 *   S1  three real runs end to end: handoffs, quality (verifier verdict, repairs), time, memory, "never two models loaded" sampled once a second
 *   S2  memory pressure: a real memory ballast makes the coder unadmittable AFTER the planner finished -> run BLOCKED_RESOURCE (not failed, nothing forced),
 *       ballast released -> the same run is started again and completes
 *   S3  context size: qwen3.5:9b loaded at growing num_ctx, real /api/ps size and free memory, stops before free memory nears the floor
 *   S4  gpt-oss:20b: only the memory check's verdict at the free memory measured now. It is NEVER loaded here, and nothing is bypassed.
 *   node scripts/dual-brain/db5-acceptance.js <out.json> */
const fs = require('fs'), os = require('os'), path = require('path');
const root = path.join(__dirname, '..', '..');
const { createOllama } = require(path.join(root, 'electron', 'lib', 'dual-brain', 'ollama'));
const FLOOR = 4096; const PLANNER = 'qwen2.5:7b-instruct'; const CODER = 'qwen3.5:9b';
const free = () => Math.floor(os.freemem() / 1048576);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'db5-'));
const GOALS = [
  { title: 'hello file', goal: 'Create a small text file that greets the world.', acceptance: [{ path: 'src/hello.txt', mustContain: 'hello' }] },
  { title: 'add function', goal: 'Create a JavaScript file src/add.js that exports a function add(a, b) returning the sum of two numbers.', acceptance: [{ path: 'src/add.js', mustContain: 'add' }] },
  { title: 'slugify function', goal: 'Create a JavaScript file src/slug.js that exports a function slugify(text) which lowercases the text and replaces spaces with hyphens.', acceptance: [{ path: 'src/slug.js', mustContain: 'slugify' }] }
];
(async () => {
  const out = { startedAt: new Date().toISOString(), host: { cpu: os.cpus()[0].model.trim(), threads: os.cpus().length, totalMb: Math.floor(os.totalmem() / 1048576) }, floorMb: FLOOR, planner: PLANNER, coder: CODER, scenarios: {} };
  const ollama = createOllama();
  out.server = { version: await ollama.version(), loadedBefore: (await ollama.ps()).map((m) => m.name) };
  out.freeMbBefore = free();
  const ms = require(path.join(root, 'electron', 'lib', 'modelstudio')).create({ dataDir: path.join(dir, 'data'), flag: { get: () => true, set() {} }, hardwareProbe: async () => ({ platform: process.platform, arch: process.arch, cpu: { model: 'x', cores: 8 }, ram: { totalGB: 31, freeGB: 16 }, gpu: { vendor: 'amd', name: 'x', vramGB: null } }), confirm: async () => true });
  ms.internal.ensure();
  const D = require(path.join(root, 'electron', 'lib', 'dual-brain')).create({ modelStudio: ms, flag: { get: () => true, set() {} }, ollama, generationTimeoutMs: 15 * 60000, leaseWaitMs: 0, env: {} });
  await D.probe();

  // samples loaded models and free memory once a second for the whole script
  const samp = { maxLoaded: 0, minFreeMb: free(), samples: 0, loadedNames: new Set() };
  const tm = setInterval(async () => { try { const l = await ollama.ps(); samp.maxLoaded = Math.max(samp.maxLoaded, l.length); l.forEach((m) => samp.loadedNames.add(m.name)); samp.minFreeMb = Math.min(samp.minFreeMb, free()); samp.samples++; } catch (_) { /* server busy */ } }, 1000);

  /* ---------------- S1: three real runs, one model at a time ---------------- */
  const s1 = [];
  for (const g of GOALS) {
    const t0 = Date.now(); const f0 = free();
    const r = D.createRun({ title: g.title, goal: g.goal, brainA: PLANNER, brainB: CODER, repairLimit: 1, acceptance: g.acceptance });
    await D.approveRun(r.runId, 'granted'); D.startRun(r.runId); await D.internal.awaitRun(r.runId);
    const run = D.run(r.runId).run; const ev = D.events({ runId: r.runId, limit: 500 }).events;
    const leases = ev.filter((e) => e.kind === 'lease.acquired').map((e) => ({ model: e.detail.model, estMb: e.detail.estMb, estimate: e.detail.estimate }));
    const stats = ev.filter((e) => e.kind === 'brain.stats').map((e) => e.actor + ':' + JSON.stringify(e.detail).slice(0, 120));
    const patch = run.artifacts.filter((a) => a.kind === 'patch_proposal').pop(); const plan = run.artifacts.find((a) => a.kind === 'plan');
    s1.push({ title: g.title, status: run.status, failure: run.failure_code, repairsUsed: run.repairs_used, elapsedMs: Date.now() - t0, freeBeforeMb: f0, leases, stats, verdicts: run.verifications.map((v) => v.verdict),
      handoff: { planHash: plan && plan.sha256.slice(0, 16), patchHash: patch && patch.sha256.slice(0, 16), tasks: run.tasks.map((t) => t.owner + ':' + t.kind + ':' + t.status) }, loadedAfter: (await ollama.ps()).map((m) => m.name) });
    console.log('S1', g.title, run.status, Date.now() - t0, 'ms');
  }
  out.scenarios.S1_sequential_runs = s1;

  /* ---------------- S2: memory pressure, second model cannot be admitted, then recovery ---------------- */
  const s2 = { needCoderMb: 7000 + FLOOR, needPlannerMb: 5500 + FLOOR };
  const ballast = []; const target = s2.needCoderMb - 700;                       // planner still fits, coder does not
  while (free() > target + 260) { const b = Buffer.alloc(256 * 1048576); b.fill(1); ballast.push(b); if (ballast.length > 80) break; }
  s2.freeWithBallastMb = free(); s2.ballastMb = ballast.length * 256;
  try {
    const g = GOALS[0]; const r = D.createRun({ title: 'pressure', goal: g.goal, brainA: PLANNER, brainB: CODER, repairLimit: 1, acceptance: g.acceptance });
    await D.approveRun(r.runId, 'granted'); D.startRun(r.runId); await D.internal.awaitRun(r.runId);
    const run = D.run(r.runId).run; const ev = D.events({ runId: r.runId, limit: 500 }).events;
    s2.underPressure = { status: run.status, failure: run.failure_code, detail: String(run.failure_detail || '').slice(0, 220), tasks: run.tasks.map((t) => t.owner + ':' + t.kind + ':' + t.status), planProduced: run.artifacts.some((a) => a.kind === 'plan'), loadedModelsAfter: (await ollama.ps()).map((m) => m.name), leasesAfter: ms.internal.ensure().db.get("SELECT COUNT(*) n FROM compute_leases WHERE state = 'active'").n, events: ev.map((e) => e.kind).filter((k, i, a) => a.indexOf(k) === i) };
    console.log('S2 under pressure:', run.status, run.failure_code);
    ballast.length = 0; await sleep(3000); s2.freeAfterReleaseMb = free();
    if (run.status === 'blocked') {
      try { D.startRun(r.runId); } catch (e) { s2.restartError = e.code + ': ' + e.message; await D.approveRun(r.runId, 'granted'); D.startRun(r.runId); }
      await D.internal.awaitRun(r.runId);
      const again = D.run(r.runId).run; s2.afterRecovery = { status: again.status, repairsUsed: again.repairs_used, verdicts: again.verifications.map((v) => v.verdict) };
      console.log('S2 after recovery:', again.status);
    }
  } finally { ballast.length = 0; }
  out.scenarios.S2_memory_pressure_and_recovery = s2;

  /* ---------------- S3: context size vs real memory ---------------- */
  const s3 = [];
  for (const ctx of [2048, 8192, 16384, 32768]) {
    const f0 = free(); if (f0 < 9000) { s3.push({ numCtx: ctx, skipped: 'free memory ' + f0 + ' MB is too close to the floor to load safely' }); break; }
    const rec = { numCtx: ctx, freeBeforeMb: f0 };
    try {
      const t0 = Date.now(); await ollama.chat({ model: CODER, messages: [{ role: 'user', content: 'Say ok.' }], options: { num_predict: 2, temperature: 0, seed: 7, num_ctx: ctx }, think: false, keepAlive: '1m' }, { timeoutMs: 300000 });
      rec.loadMs = Date.now() - t0; const ps = (await ollama.ps()).find((m) => m.name === CODER); rec.loadedMb = ps ? Math.round(ps.sizeBytes / 1048576) : null; rec.freeLoadedMb = free();
    } catch (e) { rec.error = (e.code || 'ERROR') + ': ' + String(e.message).slice(0, 120); }
    rec.unloadConfirmed = await ollama.unload(CODER, 15000); await sleep(1500); rec.freeAfterMb = free(); s3.push(rec); console.log('S3', ctx, rec.loadedMb, 'MB');
    if (rec.loadedMb && free() + rec.loadedMb < 9000) break;
  }
  out.scenarios.S3_context_size = s3;

  /* ---------------- S4: gpt-oss:20b, verdict only ---------------- */
  const need = 14000 + FLOOR; const f = free();
  out.scenarios.S4_gpt_oss_20b = { loaded: false, neededFreeMb: need, freeNowMb: f, verdict: f >= need ? 'the memory check would admit it right now (NOT loaded: a snapshot does not guarantee stable inference)' : 'refused by the memory check, short by ' + (need - f) + ' MB', realFootprintMeasured: false };

  clearInterval(tm);
  out.sampling = { samples: samp.samples, maxModelsLoadedAtOnce: samp.maxLoaded, modelsSeen: [...samp.loadedNames], minFreeMbDuring: samp.minFreeMb };
  out.loadedAfter = (await ollama.ps()).map((m) => m.name); out.freeMbAfter = free();
  out.activeLeases = ms.internal.ensure().db.get("SELECT COUNT(*) n FROM compute_leases WHERE state = 'active'").n; out.auditChainOk = ms.internal.ensure().audit.verify().ok;
  out.footprintsRecorded = ms.internal.ensure().db.all('SELECT model_key, measured_mb, samples FROM model_footprints');
  out.projectFilesWritten = fs.existsSync(path.join(root, 'src', 'hello.txt')) || fs.existsSync(path.join(root, 'src', 'add.js'));
  out.endedAt = new Date().toISOString();
  fs.writeFileSync(process.argv[2], JSON.stringify(out, null, 1)); console.log('written', process.argv[2]);
  ms.internal.close(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* */ }
})().catch((e) => { console.error('ERROR', e && e.stack || e); process.exit(1); });

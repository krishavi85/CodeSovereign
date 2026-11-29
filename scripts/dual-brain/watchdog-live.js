#!/usr/bin/env node
'use strict';
/* DB-5.5 live watchdog check with the REAL model and REAL memory pressure. The harness starts a real Dual-Brain run (qwen2.5:7b-instruct planner,
 * qwen3.5:9b coder), waits until the CODER is generating, then allocates a real memory ballast until free memory is just below the 4096 MB floor and holds it
 * until the watchdog reacts (or 20 s pass), then releases it at once. It never takes memory below about 3 GB free and never holds the ballast longer than
 * needed. Expected: the generation is aborted, the model is unloaded (confirmed), the lease released, the run is BLOCKED (not failed); after the ballast is
 * released the same run is approved again and completes VERIFIED.  The run approval is a stand-in for the native dialog (a script cannot press Approve).
 *   node --expose-gc scripts/dual-brain/watchdog-live.js <out.json> */
const fs = require('fs'), os = require('os'), path = require('path');
const root = path.join(__dirname, '..', '..');
const { createOllama } = require(path.join(root, 'electron', 'lib', 'dual-brain', 'ollama'));
const free = () => Math.floor(os.freemem() / 1048576); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FLOOR = 4096; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-live-'));
(async () => {
  const out = { startedAt: new Date().toISOString(), freeMbBefore: free(), floorMb: FLOOR, steps: [] };
  const ollama = createOllama();
  const ms = require(path.join(root, 'electron', 'lib', 'modelstudio')).create({ dataDir: path.join(dir, 'data'), flag: { get: () => true, set() {} }, hardwareProbe: async () => ({ platform: process.platform, arch: process.arch, cpu: { model: 'x', cores: 8 }, ram: { totalGB: 31, freeGB: 16 }, gpu: { vendor: 'amd', name: 'x', vramGB: null } }), confirm: async () => true });
  ms.internal.ensure();
  const D = require(path.join(root, 'electron', 'lib', 'dual-brain')).create({ modelStudio: ms, flag: { get: () => true, set() {} }, ollama, generationTimeoutMs: 15 * 60000, leaseWaitMs: 0, env: {} });
  await D.probe();
  // wait for the admission headroom (coder 7000 + floor 4096): never bypass it
  for (let i = 0; i < 360 && free() < 7000 + FLOOR + 400; i++) await sleep(5000);
  if (free() < 7000 + FLOOR + 400) { out.skipped = 'not enough free memory for the admission check (' + free() + ' MB)'; fs.writeFileSync(process.argv[2], JSON.stringify(out, null, 1)); console.log(out.skipped); process.exit(2); }
  const r = D.createRun({ title: 'watchdog', goal: 'Create a JavaScript file src/clamp.js that exports a function clamp(n, min, max) returning n limited to the range min..max.', brainA: 'qwen2.5:7b-instruct', brainB: 'qwen3.5:9b', repairLimit: 2, acceptance: [{ path: 'src/clamp.js', mustContain: 'clamp' }] });
  await D.approveRun(r.runId, 'granted'); D.startRun(r.runId);
  // wait until the coder is generating
  const coderGenerating = () => { const ev = D.events({ runId: r.runId, limit: 500 }).events; return ev.filter((e) => e.kind === 'lease.acquired').length >= 2 && ev.some((e) => e.kind === 'brain.progress' && e.actor === 'brain_b'); };
  for (let i = 0; i < 1200 && !coderGenerating(); i++) { if (!D.internal.active()) break; await sleep(250); }
  out.coderGeneratingAt = new Date().toISOString(); out.freeWhileGeneratingMb = free();
  // real ballast: allocate and TOUCH pages until free memory is about 600 MB under the floor, never below ~3000 MB
  const ballast = []; const target = FLOOR - 600;
  while (free() > target && free() > 3000 && ballast.length < 160) { const b = Buffer.alloc(128 * 1048576); b.fill(7); ballast.push(b); await sleep(10); }
  out.ballastMb = ballast.length * 128; out.freeWithBallastMb = free();
  const t0 = Date.now(); let tripped = false;
  while (Date.now() - t0 < 20000) { const ev = D.events({ runId: r.runId, limit: 500 }).events; if (ev.some((e) => e.kind === 'brain.watchdog')) { tripped = true; break; } if (!D.internal.active()) break; await sleep(250); }
  out.watchdogTrippedAfterMs = tripped ? Date.now() - t0 : null;
  ballast.length = 0; if (global.gc) { global.gc(); global.gc(); }              // release the ballast at once: dropping the references is not enough, Node gives the memory back only after a collection
  out.freeAfterBallastReleaseMb = free(); await D.internal.awaitRun(r.runId);
  await sleep(3000);
  const d1 = D.run(r.runId).run; const ev1 = D.events({ runId: r.runId, limit: 500 }).events;
  out.afterTrip = { status: d1.status, failureCode: d1.failure_code, failureDetail: String(d1.failure_detail || '').slice(0, 240), tasks: d1.tasks.map((t) => t.owner + ':' + t.kind + ':' + t.status), watchdogEvent: (ev1.find((e) => e.kind === 'brain.watchdog') || {}).detail || null, unloadConfirmed: ev1.filter((e) => e.kind === 'model.unload').map((e) => e.detail.confirmed), loadedModels: (await ollama.ps()).map((m) => m.name), activeLeases: ms.internal.ensure().db.get("SELECT COUNT(*) n FROM compute_leases WHERE state = 'active'").n, freeAfterMb: free(), patchArtifacts: d1.artifacts.filter((a) => a.kind === 'patch_proposal').length, verifications: d1.verifications.length };
  console.log('after trip:', JSON.stringify(out.afterTrip));
  if (d1.status === 'blocked') {
    for (let i = 0; i < 360 && free() < 7000 + FLOOR + 400; i++) await sleep(5000);
    await D.approveRun(r.runId, 'granted'); D.startRun(r.runId); await D.internal.awaitRun(r.runId);
    const d2 = D.run(r.runId).run; out.afterResume = { status: d2.status, repairsUsed: d2.repairs_used, verdicts: d2.verifications.map((v) => v.verdict), loadedModels: (await ollama.ps()).map((m) => m.name), activeLeases: ms.internal.ensure().db.get("SELECT COUNT(*) n FROM compute_leases WHERE state = 'active'").n };
    console.log('after resume:', JSON.stringify(out.afterResume));
  }
  out.auditChainOk = ms.internal.ensure().audit.verify().ok; out.endedAt = new Date().toISOString();
  fs.writeFileSync(process.argv[2], JSON.stringify(out, null, 1)); ms.internal.close(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* */ }
})().catch((e) => { console.error('ERROR', e && e.stack || e); process.exit(1); });

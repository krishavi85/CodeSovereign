#!/usr/bin/env node
'use strict';
/* DB-2 live check: one real Dual-Brain run on the local Ollama with the two INSTALLED stand-in models (qwen2.5:7b-instruct as planner,
 * qwen2.5-coder:7b as coder). Nothing is downloaded (the client has no such call), the target models gpt-oss:20b / qwen3.5:9b are not touched.
 * This is a developer harness, not the product path: the native approval dialog is replaced by a stub that answers yes, because a script cannot
 * press the Approve button. Run:  node scripts/dual-brain/db2-live.js <out.json> [goal]
 * It uses a throwaway Model Studio folder, writes no project file, and leaves the model server with nothing loaded. */
const fs = require('fs'), os = require('os'), path = require('path');
const outFile = process.argv[2]; const goal = process.argv[3] || 'Create a small text file that greets the world.'; const PLANNER = process.env.DB_PLANNER || 'qwen2.5:7b-instruct'; const CODER = process.env.DB_CODER || 'qwen2.5-coder:7b';
const root = path.join(__dirname, '..', '..');
const { createOllama } = require(path.join(root, 'electron', 'lib', 'dual-brain', 'ollama'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'db2-live-'));
(async () => {
  const out = { goal, models: { planner: PLANNER, coder: CODER }, startedAt: new Date().toISOString() };
  const ollama = createOllama();
  out.server = { version: await ollama.version(), loadedBefore: (await ollama.ps()).map((m) => m.name) };
  out.freeMemoryMbBefore = Math.floor(os.freemem() / 1048576);
  const ms = require(path.join(root, 'electron', 'lib', 'modelstudio')).create({ dataDir: path.join(dir, 'data'), flag: { get: () => true, set() {} }, hardwareProbe: async () => ({ platform: process.platform, arch: process.arch, cpu: { model: 'x', cores: 8 }, ram: { totalGB: 31, freeGB: 16 }, gpu: { vendor: 'amd', name: 'x', vramGB: null } }), confirm: async () => true });
  ms.internal.ensure();
  const D = require(path.join(root, 'electron', 'lib', 'dual-brain')).create({ modelStudio: ms, flag: { get: () => true, set() {} }, ollama, generationTimeoutMs: 15 * 60000, env: {} });
  const pr = await D.probe(); out.probe = pr.models.filter((m) => m.runtime === 'ollama').map((m) => ({ model: m.model_key, installed: m.installed }));
  const run = D.createRun({ title: 'live', goal, brainA: out.models.planner, brainB: out.models.coder, repairLimit: 1, acceptance: [{ path: 'src/hello.txt', mustContain: 'hello' }] });
  await D.approveRun(run.runId, 'granted');
  const t0 = Date.now(); D.startRun(run.runId); await D.internal.awaitRun(run.runId);
  const r = D.run(run.runId).run; out.elapsedMs = Date.now() - t0;
  out.run = { status: r.status, failure: r.failure_code, repairsUsed: r.repairs_used, tasks: r.tasks.map((t) => t.owner + ':' + t.kind + ':' + t.status), verifications: r.verifications.map((v) => ({ verdict: v.verdict, checks: v.checks })) };
  const ev = D.events({ runId: run.runId }).events; out.events = ev.map((e) => ({ seq: e.seq, kind: e.kind, actor: e.actor, detail: e.detail }));
  const patch = r.artifacts.filter((a) => a.kind === 'patch_proposal').pop();
  if (patch) out.patchProposal = D.artifact(patch.artifact_id).artifact.content;
  const plan = r.artifacts.find((a) => a.kind === 'plan'); if (plan) out.plan = D.artifact(plan.artifact_id).artifact.content;
  out.loadedAfter = (await ollama.ps()).map((m) => m.name); out.freeMemoryMbAfter = Math.floor(os.freemem() / 1048576);
  out.activeLeases = ms.internal.ensure().db.get("SELECT COUNT(*) n FROM compute_leases WHERE state = 'active'").n;
  out.auditChainOk = ms.internal.ensure().audit.verify().ok;
  out.projectFilesWritten = fs.existsSync(path.join(root, 'src', 'hello.txt'));
  fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
  console.log(JSON.stringify({ status: out.run.status, failure: out.run.failure, elapsedMs: out.elapsedMs, loadedAfter: out.loadedAfter, activeLeases: out.activeLeases }));
  ms.internal.close(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* */ }
})().catch((e) => { console.error('ERROR', e && e.stack || e); process.exit(1); });

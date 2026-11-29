#!/usr/bin/env node
'use strict';
/* DB-4 resource benchmark: real CPU and memory measurements of the INSTALLED local models, one at a time (sequential), through the same
 * loopback-only client the app uses (no pull, no create, no delete). It never loads gpt-oss:20b: the app's memory check refuses it at the
 * free memory this machine has, and this script does not weaken that check or work around it; it only reports what the check says.
 * It aborts a model if free memory would fall below the 4096 MB floor. Leaves the model server with nothing loaded.
 *   node scripts/dual-brain/bench.js <out.json> */
const os = require('os'), path = require('path'), fs = require('fs'), { spawnSync } = require('child_process');
const root = path.join(__dirname, '..', '..');
const { createOllama } = require(path.join(root, 'electron', 'lib', 'dual-brain', 'ollama'));
const FLOOR = 4096;
const free = () => Math.floor(os.freemem() / 1048576);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function cpuTimes() { return os.cpus().reduce((a, c) => { a.idle += c.times.idle; a.total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq; return a; }, { idle: 0, total: 0 }); }
function ollamaRssMb() {
  const r = spawnSync('powershell', ['-NoProfile', '-Command', "(Get-Process | Where-Object { $_.ProcessName -like 'ollama*' } | Measure-Object WorkingSet64 -Sum).Sum"], { encoding: 'utf8', timeout: 8000 });
  const n = Number(String(r.stdout || '').trim()); return Number.isFinite(n) ? Math.round(n / 1048576) : null;
}
function sampler() {
  const s = { minFreeMb: free(), maxCpuPct: 0, cpuSum: 0, n: 0, maxOllamaRssMb: 0 }; let prev = cpuTimes();
  const t1 = setInterval(() => { const c = cpuTimes(); const dt = c.total - prev.total; const pct = dt > 0 ? 100 * (1 - (c.idle - prev.idle) / dt) : 0; prev = c; s.maxCpuPct = Math.max(s.maxCpuPct, pct); s.cpuSum += pct; s.n++; s.minFreeMb = Math.min(s.minFreeMb, free()); }, 500);
  const t2 = setInterval(() => { const m = ollamaRssMb(); if (m) s.maxOllamaRssMb = Math.max(s.maxOllamaRssMb, m); }, 3000);
  return { stop: () => { clearInterval(t1); clearInterval(t2); return { minFreeMb: s.minFreeMb, maxCpuPct: Math.round(s.maxCpuPct), avgCpuPct: s.n ? Math.round(s.cpuSum / s.n) : 0, maxOllamaRssMb: s.maxOllamaRssMb || null }; } };
}
const PROMPT = [{ role: 'user', content: 'Write a JavaScript function isPrime(n) and a one-sentence explanation. Be brief.' }];
const MODELS = [{ key: 'qwen2.5:7b-instruct', role: 'planner' }, { key: 'qwen2.5-coder:7b', role: 'coder' }, { key: 'qwen3.5:9b', role: 'coder', think: false }];
const REGISTERED = { 'gpt-oss:20b': 14000, 'qwen3.5:9b': 7000, 'qwen2.5:7b-instruct': 5500, 'qwen2.5-coder:7b': 5500 };

(async () => {
  const o = createOllama(); const out = { startedAt: new Date().toISOString(), host: { cpu: os.cpus()[0].model, threads: os.cpus().length, totalMb: Math.floor(os.totalmem() / 1048576) }, floorMb: FLOOR, models: [] };
  out.server = { version: await o.version(), loadedBefore: (await o.ps()).map((m) => m.name) };
  out.freeMbBefore = free();
  const installed = (await o.tags()).map((t) => t.name);
  out.installed = installed;
  for (const m of MODELS) {
    const rec = { model: m.key, role: m.role, freeBeforeMb: free() };
    if (!installed.includes(m.key)) { rec.skipped = 'not installed'; out.models.push(rec); continue; }
    if (rec.freeBeforeMb < REGISTERED[m.key] + FLOOR) { rec.skipped = 'the memory check would refuse it (' + rec.freeBeforeMb + ' MB free < ' + (REGISTERED[m.key] + FLOOR) + ')'; out.models.push(rec); continue; }
    const sm = sampler();
    try {
      const t0 = Date.now(); const warm = await o.chat({ model: m.key, messages: [{ role: 'user', content: 'ok' }], options: { num_predict: 1, temperature: 0, seed: 7 }, think: m.think, keepAlive: '2m' }, { timeoutMs: 300000 });
      rec.coldLoadAndFirstTokenMs = Date.now() - t0;
      const ps = (await o.ps()).find((x) => x.name === m.key); rec.loaded = ps ? { sizeMb: Math.round(ps.sizeBytes / 1048576), vramMb: Math.round((ps.sizeVramBytes || 0) / 1048576) } : null;
      rec.freeWhileLoadedMb = free();
      if (rec.freeWhileLoadedMb < FLOOR) rec.warning = 'free memory fell below the floor while loaded';
      const t1 = Date.now(); const r = await o.chat({ model: m.key, messages: PROMPT, options: { num_predict: 160, temperature: 0, seed: 7 }, think: m.think, keepAlive: '2m' }, { timeoutMs: 300000 });
      const ms = Date.now() - t1; rec.warm = { ms, evalTokens: r.evalCount, tokensPerSecond: r.evalCount ? Math.round(1000 * r.evalCount / ms * 10) / 10 : null, thinkingChars: r.thinkingChars, answerChars: r.content.length };
    } catch (e) { rec.error = (e.code || 'ERROR') + ': ' + String(e.message).slice(0, 160); }
    rec.unloadConfirmed = await o.unload(m.key, 15000); await sleep(1500);
    rec.usage = sm.stop(); rec.freeAfterUnloadMb = free(); out.models.push(rec);
    console.log(m.key, JSON.stringify({ loaded: rec.loaded, tps: rec.warm && rec.warm.tokensPerSecond, minFree: rec.usage.minFreeMb, unload: rec.unloadConfirmed }));
  }
  // one sequential Dual-Brain cycle: planner, unload (confirmed), coder, unload — the only way two models share this machine
  const seq = { order: ['qwen2.5:7b-instruct', 'qwen3.5:9b'], steps: [] }; const smS = sampler(); const tS = Date.now();
  for (const key of seq.order) {
    if (!installed.includes(key)) continue;
    const t = Date.now();
    try { await o.chat({ model: key, messages: PROMPT, options: { num_predict: 80, temperature: 0, seed: 7 }, think: key === 'qwen3.5:9b' ? false : undefined, keepAlive: '2m' }, { timeoutMs: 300000 }); } catch (e) { seq.steps.push({ model: key, error: e.code || 'ERROR' }); continue; }
    const loadedTogether = (await o.ps()).map((m) => m.name);
    const un = await o.unload(key, 15000); seq.steps.push({ model: key, ms: Date.now() - t, loadedAtTheSameTime: loadedTogether, unloadConfirmed: un, freeAfterMb: free() });
  }
  seq.totalMs = Date.now() - tS; seq.usage = smS.stop(); out.sequential = seq;
  // what the memory check says about the 20B model, at the free memory measured now (not loaded, not bypassed)
  const need = REGISTERED['gpt-oss:20b'] + FLOOR; const f = free();
  out.gptOss20b = { loaded: false, registeredEstimateMb: REGISTERED['gpt-oss:20b'], neededFreeMb: need, freeNowMb: f, verdict: f >= need ? 'would be admitted' : 'refused by the memory check (short by ' + (need - f) + ' MB); sequential operation does not change this because the model alone does not fit', realFootprintMeasured: false };
  out.loadedAfter = (await o.ps()).map((m) => m.name); out.freeMbAfter = free(); out.endedAt = new Date().toISOString();
  fs.writeFileSync(process.argv[2], JSON.stringify(out, null, 1)); console.log('written', process.argv[2]);
})().catch((e) => { console.error(e); process.exit(1); });

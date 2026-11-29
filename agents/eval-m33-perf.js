'use strict';
/* M3.3 CPU / residency measurements for memory retrieval (no scoring; accuracy is measured in eval-m33.js and is never traded for speed here).
 *   node agents/eval-m33-perf.js     env: M33_EMBED  M33_CHAT  M33_QUERIES (default 12)  M33_IDLE_S (idle wait for the unload test, default 330, 0 skips)
 * Sections: (1) embedding keep_alive: cold vs warm embed latency and residency for  default | 30m | -1
 *           (2) idle unload: after M33_IDLE_S seconds is the embedding model still resident, and what does the next query cost
 *           (3) strict retrieval alone vs while another chat generation runs on the same Ollama server (concurrent workload)
 *           (4) resident memory of both models (/api/ps), system free memory, node RSS. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const lib = require('./m33-lib');
const { createVerifier } = require('./sovereignmind/verifier');
const { ollamaEmbedder } = require('./sovereignmind/embed');
const { digestTree } = require('./verify-evidence');

const EMBED = process.env.M33_EMBED || 'nomic-embed-text';
const CHAT = process.env.M33_CHAT || 'qwen2.5:7b-instruct';
const NQ = Number(process.env.M33_QUERIES || 12);
const IDLE = process.env.M33_IDLE_S === undefined ? 330 : Number(process.env.M33_IDLE_S);
const OLLAMA = 'http://127.0.0.1:11434';
const OUT = path.join(__dirname, '..', 'docs', 'evidence', 'agents', 'm33-cpu-performance' + (process.env.M33_OUT || '') + '.json');
const log = (s) => process.stdout.write(s + '\n');
const j = async (p, body) => (await fetch(OLLAMA + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const avg = (a) => a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null;
const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const p95 = (a) => a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.ceil(a.length * 0.95) - 1)] : null;
const gitHead = () => { try { return cp.execSync('git rev-parse --short HEAD', { cwd: path.join(__dirname, '..') }).toString().trim(); } catch (_) { return null; } };
const resident = async () => ((await j('/api/ps')).models || []).map((m) => ({ name: m.name, sizeMB: Math.round(m.size / 1048576), expiresAt: m.expires_at }));
const isLoaded = async (name) => (await resident()).some((m) => m.name === name || m.name === name + ':latest');
const unloadEmbed = async () => { await j('/api/embed', { model: EMBED, input: ['x'], keep_alive: 0 }); for (let i = 0; i < 20 && await isLoaded(EMBED); i++) await sleep(500); };
const time = async (fn) => { const t = Date.now(); await fn(); return Date.now() - t; };

(async () => {
  const data = lib.loadData(); const split = lib.asSplit(data);
  const qs = split.queries.filter((q) => q.gold.length).slice(0, NQ);
  const report = { milestone: 'M3.3 CPU', startedAt: new Date().toISOString(), embedModel: EMBED, chatModel: CHAT, git: { head: gitHead() }, sourceDigest: { sha256: digestTree(__dirname).sha256, scope: 'agents/**' }, dataset: { sha256: lib.dataDigest(), queries: qs.length },
    environment: { node: process.version, platform: process.platform + ' ' + os.release(), cpu: os.cpus()[0].model, cpus: os.cpus().length, totalMemMB: Math.round(os.totalmem() / 1048576) }, sections: {} };

  // (1) keep_alive: cold vs warm embedding latency
  log('== (1) embedding keep_alive: cold vs warm');
  const ka = [];
  for (const keep of [undefined, '30m', -1]) {
    const e = ollamaEmbedder({ baseUrl: OLLAMA, model: EMBED, timeoutMs: 300000, keepAlive: keep });
    await unloadEmbed();
    const cold = await time(() => e.embed(['when is the van serviced']));
    const warm = []; for (let i = 0; i < 8; i++) warm.push(await time(() => e.embed(['which person pays for the supplies ' + i])));
    const res = (await resident()).find((m) => m.name.indexOf(EMBED) === 0);
    ka.push({ keepAlive: keep === undefined ? 'not sent (server default 5m)' : keep, coldMs: cold, warmMedianMs: med(warm), warmP95Ms: p95(warm), residentAfter: res || null });
    log('  ' + String(ka[ka.length - 1].keepAlive).padEnd(30) + ' cold ' + cold + ' ms, warm median ' + med(warm) + ' ms, expires ' + (res ? res.expiresAt : 'n/a'));
  }
  report.sections.keepAlive = ka;
  await unloadEmbed();

  // (2) idle unload
  if (IDLE > 0) {
    log('== (2) idle unload after ' + IDLE + ' s');
    const idle = [];
    for (const keep of [undefined, '30m']) {
      const e = ollamaEmbedder({ baseUrl: OLLAMA, model: EMBED, timeoutMs: 300000, keepAlive: keep });
      await e.embed(['prime']);
      await sleep(IDLE * 1000);
      const still = await isLoaded(EMBED);
      const next = await time(() => e.embed(['first question after idle']));
      idle.push({ keepAlive: keep === undefined ? 'not sent (server default 5m)' : keep, idleSeconds: IDLE, residentAfterIdle: still, nextEmbedMs: next });
      log('  ' + String(idle[idle.length - 1].keepAlive).padEnd(30) + ' resident after idle: ' + still + ', next embed ' + next + ' ms');
    }
    report.sections.idle = idle;
  }

  // (3) strict retrieval alone vs concurrent chat load
  log('== (3) strict retrieval: alone vs during a concurrent generation');
  const vf = createVerifier({ baseUrl: OLLAMA, model: CHAT });
  const world = async () => lib.buildWorld(split, ollamaEmbedder({ baseUrl: OLLAMA, model: EMBED, timeoutMs: 300000, keepAlive: '30m' }));
  const w = await world();
  const runQs = async () => { const lat = [], calls = []; for (const q of qs) { const t = Date.now(); const f = await w.mem.adaptive(q.q, { namespaces: q.ns, strict: true, verifier: vf }); lat.push(Date.now() - t); calls.push(f.calls); } return { mean: avg(lat), median: med(lat), p95: p95(lat), callsPerQuery: Number((calls.reduce((a, b) => a + b, 0) / calls.length).toFixed(2)) }; };
  await runQs(); // warm both models, discarded
  const alone = await runQs();
  let stop = false; let bgDone = 0;
  const bg = (async () => { while (!stop) { await j('/api/chat', { model: CHAT, messages: [{ role: 'user', content: 'Write a detailed paragraph about the history of bread making.' }], stream: false, keep_alive: '10m', options: { temperature: 0, num_predict: 120, num_ctx: 2048 } }); bgDone++; } })();
  const loaded = await runQs();
  stop = true; await bg;
  report.sections.concurrency = { alone, withConcurrentGeneration: loaded, inflation: alone.mean ? Number((loaded.mean / alone.mean).toFixed(2)) : null, backgroundGenerations: bgDone, note: 'same Ollama server and chat model; the background loop generates 120 tokens back to back while the retrieval queries run' };
  log('  alone mean ' + alone.mean + ' p95 ' + alone.p95 + ' ms | with concurrent generation mean ' + loaded.mean + ' p95 ' + loaded.p95 + ' ms (x' + report.sections.concurrency.inflation + ')');

  // (4) residency
  report.sections.residency = { ollama: await resident(), nodeRssMB: Math.round(process.memoryUsage().rss / 1048576), systemFreeMemMB: Math.round(os.freemem() / 1048576) };
  log('== (4) resident: ' + report.sections.residency.ollama.map((m) => m.name + ' ' + m.sizeMB + ' MB').join(', ') + '; free system memory ' + report.sections.residency.systemFreeMemMB + ' MB');
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(OUT, JSON.stringify(report, null, 1) + '\n');
  log('evidence: ' + OUT);
})().catch((e) => { console.error(e); process.exit(1); });

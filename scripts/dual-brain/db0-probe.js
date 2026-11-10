#!/usr/bin/env node
'use strict';
/* DB-0 host probe for Sovereign Dual-Brain Mode. Read-only except for the optional --load-test, which loads ONE model that is already
 * installed in the local Ollama, generates a few tokens, asks Ollama to unload it (keep_alive 0) and measures what happened.
 * It never pulls a model, never talks to anything but 127.0.0.1:11434, and refuses --load-test if another model is already loaded
 * (it will not disturb a model another application is using).
 *
 *   node scripts/dual-brain/db0-probe.js [--load-test qwen2.5-coder:7b] [--out docs/dual-brain/evidence/db0-probe.json]
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const BASE = { host: '127.0.0.1', port: 11434 };
const GiB = 1073741824;
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i >= 0 && process.argv[i + 1] && !/^--/.test(process.argv[i + 1]) ? process.argv[i + 1] : d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function call(method, p, body, timeoutMs) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: BASE.host, port: BASE.port, path: p, method, headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}, timeout: timeoutMs || 5000 }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(b) }); } catch (_) { resolve({ status: res.statusCode, json: null, raw: b.slice(0, 200) }); } });
    });
    req.on('error', (e) => resolve({ error: e.code || String(e) })); req.on('timeout', () => { req.destroy(); resolve({ error: 'timeout' }); });
    if (data) req.write(data); req.end();
  });
}
const mem = () => ({ totalGiB: +(os.totalmem() / GiB).toFixed(2), freeGiB: +(os.freemem() / GiB).toFixed(2) });

/* the admission rule the scheduler (DB-3) will apply: measured free memory minus the model's estimated resident size must stay above the floor.
 * The estimate is the download size plus a context allowance: a CONSERVATIVE planning figure, not a measurement of that model. */
function admission(freeGiB, downloadGiB, ctxTokens, floorGiB) {
  const kvAllowance = 0.5 * (ctxTokens / 4096);
  const need = downloadGiB + kvAllowance;
  return { needGiB: +need.toFixed(1), freeGiB, floorGiB, allowed: freeGiB - need >= floorGiB, headroomGiB: +(freeGiB - need - floorGiB).toFixed(1) };
}

(async () => {
  const out = { probedAt: new Date().toISOString(), host: { platform: process.platform, release: os.release(), cpu: (os.cpus()[0] || {}).model, threads: os.cpus().length, memory: mem() }, ollama: {}, admission: {}, loadTest: null };
  const ver = await call('GET', '/api/version');
  if (ver.error || !ver.json) { out.ollama = { reachable: false, reason: ver.error || 'bad answer' }; }
  else {
    const tags = await call('GET', '/api/tags'); const ps = await call('GET', '/api/ps');
    out.ollama = { reachable: true, version: ver.json.version, models: ((tags.json && tags.json.models) || []).map((m) => ({ name: m.name, sizeGiB: +(m.size / GiB).toFixed(2), family: m.details && m.details.family, params: m.details && m.details.parameter_size, quant: m.details && m.details.quantization_level })), loadedNow: ((ps.json && ps.json.models) || []).map((m) => ({ name: m.name, sizeGiB: +(m.size / GiB).toFixed(2), sizeVramGiB: +((m.size_vram || 0) / GiB).toFixed(2) })) };
    out.ollama.envOverrides = Object.keys(process.env).filter((k) => /^OLLAMA_/.test(k)).sort();
    const have = (n) => out.ollama.models.some((m) => m.name === n || m.name.split(':')[0] === n);
    out.ollama.requiredByDualBrain = { 'gpt-oss:20b': out.ollama.models.some((m) => m.name === 'gpt-oss:20b'), 'qwen3.5:9b': out.ollama.models.some((m) => m.name === 'qwen3.5:9b') };
  }
  // would the two target models be admitted RIGHT NOW? (download sizes as listed on ollama.com on 2026-11-10: 14 GB and 6.6-7.6 GB)
  const floor = 4;
  out.admission = { floorGiB: floor, note: 'download size + 0.5 GiB per 4K of context; planning figure, not measured for these models', 'gpt-oss:20b': admission(mem().freeGiB, 14, 4096, floor), 'qwen3.5:9b': admission(mem().freeGiB, 7.6, 4096, floor) };

  const lt = arg('load-test', null);
  if (lt && out.ollama.reachable) {
    const r = { model: lt, skipped: null };
    if (!out.ollama.models.some((m) => m.name === lt)) r.skipped = 'model is not installed';
    else if (out.ollama.loadedNow.length) r.skipped = 'another model is already loaded (' + out.ollama.loadedNow.map((m) => m.name).join(', ') + '); not disturbing it';
    else {
      r.before = mem();
      const t0 = Date.now();
      const g = await call('POST', '/api/generate', { model: lt, prompt: 'Reply with the single word: ready', stream: false, keep_alive: '60s', options: { num_ctx: 4096, num_predict: 8, temperature: 0 } }, 600000);
      r.firstRequestMs = Date.now() - t0; r.generateOk = !!(g.json && g.json.response !== undefined);
      if (g.json) r.timings = { loadMs: Math.round((g.json.load_duration || 0) / 1e6), promptEvalMs: Math.round((g.json.prompt_eval_duration || 0) / 1e6), evalTokens: g.json.eval_count, evalMs: Math.round((g.json.eval_duration || 0) / 1e6) };
      const ps2 = await call('GET', '/api/ps'); const m2 = (ps2.json && ps2.json.models || []).find((m) => m.name === lt);
      r.whileLoaded = { mem: mem(), psSizeGiB: m2 ? +(m2.size / GiB).toFixed(2) : null, psSizeVramGiB: m2 ? +((m2.size_vram || 0) / GiB).toFixed(2) : null, contextLength: m2 ? m2.context_length || null : null, expiresAt: m2 ? m2.expires_at : null };
      r.residentDeltaGiB = +(r.before.freeGiB - r.whileLoaded.mem.freeGiB).toFixed(2);
      // unload and prove it: /api/ps must list nothing, and memory must come back; an HTTP 200 alone is not proof
      const u0 = Date.now();
      const un = await call('POST', '/api/generate', { model: lt, keep_alive: 0 }, 60000);
      r.unloadRequestStatus = un.status || un.error;
      let gone = false; for (let i = 0; i < 100; i++) { const p = await call('GET', '/api/ps'); if (p.json && !(p.json.models || []).some((m) => m.name === lt)) { gone = true; break; } await sleep(100); }
      r.unloadConfirmedByPs = gone; r.unloadConfirmMs = Date.now() - u0;
      await sleep(1500); r.after = mem(); r.memoryReturnedGiB = +(r.after.freeGiB - r.whileLoaded.mem.freeGiB).toFixed(2);
    }
    out.loadTest = r;
  }
  const dest = arg('out', null);
  const text = JSON.stringify(out, null, 2);
  if (dest) { fs.mkdirSync(path.dirname(path.resolve(dest)), { recursive: true }); fs.writeFileSync(path.resolve(dest), text + '\n'); }
  console.log(text);
})();

'use strict';
const os = require('os');
const { createOllamaProvider, callsFromText } = require('./ollama');
const path = require('path');
const { sleep } = require('./util');
const { digestTree } = require('../verify-evidence');

/* Non-destructive capability probes.
 * Every probe talks only to the model provider. The synthetic tools below are OFFERED to the model so that its calls can be
 * observed; they are never executed, never touch the file system, the network or a shell. Each probe returns
 * {capability, method, trials, passes, detail}; the caller records it as evidence. A probe that cannot run says so (skipped)
 * rather than counting as a pass or a fail. */

const PROBE_TOOLS = [
  { name: 'probe_add', description: 'Add two integers and return the sum.', parameters: { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'integer' } }, required: ['a', 'b'], additionalProperties: false } },
  { name: 'probe_echo', description: 'Return the given text unchanged.', parameters: { type: 'object', properties: { text: { type: 'string', minLength: 1 } }, required: ['text'], additionalProperties: false } }
];

const PAIRS = [[17, 25], [38, 46], [9, 64], [120, 37], [53, 29], [71, 88], [14, 99], [205, 18], [62, 41], [33, 77], [90, 15], [47, 56]];

const intArg = (v) => (typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v)) ? Number(v) : NaN));
const addCallOk = (c, a, b) => !!c && c.name === 'probe_add' && c.arguments && intArg(c.arguments.a) === a && intArg(c.arguments.b) === b;
const sameSet = (c, a, b) => addCallOk(c, a, b) || addCallOk(c, b, a);

async function timed(provider, req) {
  const t0 = Date.now();
  try { const res = await provider.chat(req); return { res, ms: Date.now() - t0 }; } catch (e) { return { error: e, ms: Date.now() - t0 }; }
}

async function probeNative(provider, n) {
  let passes = 0, usable = 0; const fails = [];
  for (let i = 0; i < n; i++) {
    const [a, b] = PAIRS[i % PAIRS.length];
    const r = await timed(provider, { messages: [{ role: 'system', content: 'You are a helpful assistant. Use the provided tools when they help.' }, { role: 'user', content: 'What is ' + a + ' plus ' + b + '? Use the probe_add tool.' }], tools: PROBE_TOOLS });
    if (r.error) { fails.push('provider error ' + r.error.code); continue; }
    usable++;
    const c = r.res.toolCalls[0];
    if (r.res.nativeCalls > 0 && !r.res.recoveredFromText && sameSet(c, a, b)) passes++; else fails.push(r.res.unparsedToolCall ? 'wrote the call as text' : (r.res.toolCalls.length ? 'wrong arguments' : 'no call'));
  }
  return { capability: 'nativeToolCalls', method: 'probe:single-tool-call (tool offered natively, call never executed)', trials: usable, passes, detail: { requested: n, failures: fails.slice(0, 5) } };
}

// run with a provider in 'text-fallback' mode; only trials where NO native call came back are text-recovery trials
async function probeTextRecovery(provider, n) {
  let trials = 0, passes = 0, native = 0; const fails = [];
  for (let i = 0; i < n; i++) {
    const [a, b] = PAIRS[i % PAIRS.length];
    const r = await timed(provider, { messages: [{ role: 'system', content: 'You are a helpful assistant. Use the provided tools when they help.' }, { role: 'user', content: 'What is ' + a + ' plus ' + b + '? Use the probe_add tool.' }], tools: PROBE_TOOLS });
    if (r.error) continue;
    if (r.res.nativeCalls > 0) { native++; continue; }
    trials++;
    if (r.res.recoveredFromText && sameSet(r.res.toolCalls[0], a, b)) passes++; else fails.push(r.res.toolCalls.length ? 'wrong arguments' : 'nothing recoverable');
  }
  return { capability: 'textRecovery', method: 'probe:text-form call recovery (explicit text-fallback mode, same validation, never executed)', trials, passes, detail: { requested: n, answeredNativelyInstead: native, failures: fails.slice(0, 5) }, skipped: trials === 0 ? 'every response used native calls, so text recovery was not needed or measured' : undefined };
}

async function probeParallel(provider, n) {
  let passes = 0, usable = 0; const fails = [];
  for (let i = 0; i < n; i++) {
    const [a, b] = PAIRS[i % PAIRS.length], [c, d] = PAIRS[(i + 5) % PAIRS.length];
    const r = await timed(provider, { messages: [{ role: 'system', content: 'You are a helpful assistant. Use the provided tools. When several independent calls are needed, make them all in the same reply.' }, { role: 'user', content: 'I need two sums: ' + a + ' plus ' + b + ', and also ' + c + ' plus ' + d + '. Call probe_add for each, both now.' }], tools: PROBE_TOOLS });
    if (r.error) { fails.push('provider error'); continue; }
    usable++;
    const calls = r.res.toolCalls;
    if (r.res.nativeCalls >= 2 && calls.some((x) => sameSet(x, a, b)) && calls.some((x) => sameSet(x, c, d))) passes++; else fails.push(calls.length === 1 ? 'only one call' : (calls.length ? 'wrong arguments' : 'no call'));
  }
  return { capability: 'parallelToolCalls', method: 'probe:two independent calls in one reply', trials: usable, passes, detail: { failures: fails.slice(0, 5) } };
}

const PERSON_SCHEMA = { type: 'object', properties: { name: { type: 'string' }, age: { type: 'integer' }, tags: { type: 'array', items: { type: 'string' } } }, required: ['name', 'age', 'tags'], additionalProperties: false };
function strictPerson(text) {
  let s = String(text || '').trim(); let fenced = false;
  if (s.startsWith('```')) { fenced = true; const inner = s.replace(/^`+[a-z]*/, '').replace(/`+$/, '').trim(); const v = strictPerson(inner); return { ok: false, why: 'wrapped in a code fence', validInsideFence: v.ok }; }
  let o; try { o = JSON.parse(s); } catch (_) { return { ok: false, why: 'not JSON' }; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { ok: false, why: 'not an object' };
  const keys = Object.keys(o).sort().join(',');
  if (keys !== 'age,name,tags') return { ok: false, why: 'wrong keys: ' + keys };
  if (typeof o.name !== 'string' || !o.name || !Number.isInteger(o.age) || !Array.isArray(o.tags) || !o.tags.every((t) => typeof t === 'string')) return { ok: false, why: 'wrong types' };
  return { ok: true, fenced };
}

async function probeStructured(provider, n) {
  const out = []; const roles = ['a baker', 'an astronomer', 'a sailor', 'a teacher', 'a pilot', 'a chemist'];
  const run = async (constrained) => {
    let passes = 0, usable = 0, fenceOnly = 0; const fails = [];
    for (let i = 0; i < n; i++) {
      const r = await timed(provider, { messages: [{ role: 'user', content: 'Invent ' + roles[i % roles.length] + '. Reply with ONLY a JSON object with exactly the keys "name" (string), "age" (integer) and "tags" (array of strings). No other text.' }], format: constrained ? PERSON_SCHEMA : undefined });
      if (r.error) { fails.push('provider error'); continue; }
      usable++; const v = strictPerson(r.res.text); if (v.ok) passes++; else { fails.push(v.why); if (v.validInsideFence) fenceOnly++; }
    }
    return { usable, passes, fails, fenceOnly };
  };
  const p = await run(false);
  out.push({ capability: 'structuredJson', method: 'probe:prompted JSON object, strict parse (no coercion, no code fence)', trials: p.usable, passes: p.passes, detail: { failures: p.fails.slice(0, 5), validJsonOnlyBecauseCodeFenceStripped: p.fenceOnly } });
  const c = await run(true);
  out.push({ capability: 'structuredJson', method: 'probe:schema-constrained output (server "format" parameter)', trials: c.usable, passes: c.passes, excluded: true, detail: { note: 'reported separately; not counted in the prompted-JSON reliability', failures: c.fails.slice(0, 5) } });
  return out;
}

async function probeStreaming(provider, n) {
  let passes = 0, usable = 0; const detail = [];
  for (let i = 0; i < n; i++) {
    let deltas = 0, first = null; const t0 = Date.now();
    const r = await timed(provider, { messages: [{ role: 'user', content: 'Count from 1 to 30, separated by single spaces.' }], onDelta: () => { deltas++; if (first == null) first = Date.now() - t0; } });
    if (r.error) { detail.push('provider error ' + r.error.code); continue; }
    usable++;
    if (deltas >= 3 && first != null && first < r.ms && r.res.text.length > 10) passes++; else detail.push('deltas ' + deltas);
  }
  return { capability: 'streaming', method: 'probe:incremental chunks arrive before the reply ends', trials: usable, passes, detail: { failures: detail.slice(0, 5) } };
}

async function probeCancellation(provider, n) {
  let passes = 0; const stops = [];
  for (let i = 0; i < n; i++) {
    const ctl = new AbortController(); let t = null; let stopMs = null;
    const p = provider.chat({ messages: [{ role: 'user', content: 'Write a very long story about a lighthouse keeper, at least 800 words.' }], signal: ctl.signal, onDelta: () => { if (t == null) { t = Date.now(); setTimeout(() => ctl.abort(), 300); } } });
    try { await p; } catch (e) { if (e.code === 'ABORTED' && t != null) stopMs = Date.now() - t - 300; }
    if (stopMs != null && stopMs < 2000) { passes++; stops.push(stopMs); }
  }
  return { capability: 'cancellation', method: 'probe:abort mid-generation, must stop within 2 s', trials: n, passes, detail: { stopMs: stops } };
}

const TOKENS_PER_SENTENCE = 23; // measured for this filler text with a Qwen2 tokenizer; trials verify the real count from the server
function filler(sentences) { const parts = []; for (let i = 0; i < sentences; i++) parts.push('Entry ' + (1000 + i) + ': the committee reviewed item ' + (i * 7 % 997) + ' and filed report ' + (i * 13 % 991) + '.'); return parts.join(' '); }

async function probeContext(provider, numCtx, fractions, reps) {
  const out = [];
  for (const f of fractions) {
    const target = Math.floor(numCtx * f), sentences = Math.floor(target / TOKENS_PER_SENTENCE);
    let passes = 0, usable = 0, tokens = 0, invalid = 0; const fails = [];
    for (let i = 0; i < reps; i++) {
      const code = 'K' + (4000 + i * 137 + sentences % 89);
      const body = filler(Math.floor(sentences / 2)) + ' Remember this: the vault code is ' + code + '. ' + filler(Math.ceil(sentences / 2));
      const r = await timed(provider, { messages: [{ role: 'user', content: body + '\n\nWhat is the vault code? Reply with only the code.' }] });
      if (r.error) { fails.push('provider error ' + r.error.code); continue; }
      tokens = r.res.usage ? r.res.usage.promptTokens : 0;
      // a prompt that reached the window limit may have been cut by the server, and one far below the target did not test that length: neither counts
      if (!tokens || tokens > numCtx * 0.92 || tokens < target * 0.7) { invalid++; fails.push('invalid trial: prompt was ' + tokens + ' tokens (target ' + target + ', window ' + numCtx + ')'); continue; }
      usable++;
      if (String(r.res.text).indexOf(code) >= 0) passes++; else fails.push('code not recalled');
    }
    const bucket = Math.floor((tokens || Math.floor(numCtx * f)) / 128) * 128;
    out.push({ capability: 'context', method: 'probe:needle in ~' + Math.round(f * 100) + '% of num_ctx', trials: usable, passes, tokens: bucket, detail: { promptTokens: tokens, targetTokens: target, numCtx, notCountedTrials: invalid, failures: fails.slice(0, 3) } });
  }
  return out;
}

function reasoningItems(n) {
  const items = [];
  for (let i = 0; i < n; i++) {
    const a = 12 + i * 7, b = 31 + i * 5, c = 8 + i * 3;
    if (i % 2 === 0) items.push({ q: 'Add these numbers: ' + a + ', ' + b + ', ' + c + '. Reply with only the total.', a: String(a + b + c) });
    else items.push({ q: 'A shop has ' + (a + b) + ' apples, sells ' + c + ' and then gets a delivery of ' + b + '. How many apples now? Reply with only the number.', a: String(a + b - c + b) });
  }
  return items;
}
async function probeReasoning(provider, n) {
  let passes = 0, usable = 0; const fails = [];
  for (const it of reasoningItems(n)) {
    const r = await timed(provider, { messages: [{ role: 'user', content: it.q }] });
    if (r.error) continue; usable++;
    const nums = (String(r.res.text).match(/-?[0-9]+/g) || []);
    if (nums.length && nums[nums.length - 1] === it.a) passes++; else fails.push('expected ' + it.a + ' got ' + String(r.res.text).slice(0, 30));
  }
  return { capability: 'reasoning', method: 'probe:arithmetic and word problems, exact numeric answer', trials: usable, passes, detail: { failures: fails.slice(0, 5) } };
}

const CODE_ITEMS = [
  { q: 'What does this JavaScript print?\nconsole.log([1,2,3].map(x => x * 2).join("-"));', a: '2-4-6' },
  { q: 'What does this JavaScript print?\nlet s = 0; for (let i = 1; i <= 4; i++) s += i; console.log(s);', a: '10' },
  { q: 'What does this JavaScript print?\nconsole.log("abc".toUpperCase().split("").reverse().join(""));', a: 'CBA' },
  { q: 'What does this JavaScript print?\nconst o = {a: 1, b: 2}; console.log(Object.keys(o).length);', a: '2' },
  { q: 'What does this Python print?\nprint(sum(x for x in range(5) if x % 2 == 0))', a: '6' },
  { q: 'What does this Python print?\nprint("-".join(str(i) for i in range(3)))', a: '0-1-2' },
  { q: 'What does this JavaScript print?\nfunction f(n) { return n <= 1 ? 1 : n * f(n - 1); } console.log(f(4));', a: '24' },
  { q: 'What does this Python print?\nd = {"x": 3}; d["y"] = d["x"] + 4; print(d["y"])', a: '7' },
  { q: 'What does this JavaScript print?\nconsole.log(typeof null);', a: 'object' },
  { q: 'What does this Python print?\nprint(len([1, 2, 3][1:]))', a: '2' }
];
async function probeCoding(provider, n) {
  let passes = 0, usable = 0; const fails = [];
  for (let i = 0; i < n; i++) {
    const it = CODE_ITEMS[i % CODE_ITEMS.length];
    const r = await timed(provider, { messages: [{ role: 'user', content: it.q + '\nReply with only the exact output, nothing else.' }] });
    if (r.error) continue; usable++;
    const t = String(r.res.text).trim().replace(/^`+|`+$/g, '').trim();
    if (t === it.a || t.split('\n').pop().trim() === it.a) passes++; else fails.push('expected ' + it.a + ' got ' + t.slice(0, 30));
  }
  return { capability: 'coding', method: 'probe:code reading (predict program output; the code is not run)', trials: usable, passes, detail: { failures: fails.slice(0, 5) } };
}

// system-wide CPU load over an interval (percent), from os.cpus() counters
function cpuSampler() {
  const snap = () => os.cpus().reduce((a, c) => { const t = Object.values(c.times).reduce((x, y) => x + y, 0); return { idle: a.idle + c.times.idle, total: a.total + t }; }, { idle: 0, total: 0 });
  const s0 = snap();
  return () => { const s1 = snap(); const dt = s1.total - s0.total; return dt > 0 ? Math.round(100 * (1 - (s1.idle - s0.idle) / dt)) : null; };
}

async function probePerformance(provider, numCtx, warmRuns) {
  const runs = []; const unload = provider.unload ? await provider.unload() : false;
  await sleep(1500);
  const one = async (kind, prompt) => {
    const cpu = cpuSampler(); const t0 = Date.now();
    const r = await timed(provider, { messages: [{ role: 'user', content: prompt }] });
    if (r.error) return null;
    const u = r.res.usage || {};
    const run = { kind, totalMs: r.ms, loadMs: u.loadMs, ttftMs: r.res.ttftMs, promptTokens: u.promptTokens, completionTokens: u.completionTokens,
      promptTokensPerSec: u.promptEvalMs ? Number((u.promptTokens / (u.promptEvalMs / 1000)).toFixed(1)) : null,
      tokensPerSec: u.evalMs ? Number((u.completionTokens / (u.evalMs / 1000)).toFixed(2)) : null, cpuPercentSystemWide: cpu(), numCtx };
    runs.push(run); return run;
  };
  const gen = 'Count from 1 to 60, separated by single spaces.';
  await one('cold', gen);
  const ps = provider.ps ? await provider.ps() : null;
  for (let i = 0; i < warmRuns; i++) await one('warm', gen);
  await one('warm', filler(40) + '\nReply with only the word: ok');
  const resources = { ramMBLoaded: ps ? Math.round(ps.sizeBytes / 1048576) : null, vramMB: ps ? Math.round(ps.sizeVramBytes / 1048576) : null, loadedContext: ps ? ps.contextLength : null, cpuModel: (os.cpus()[0] || {}).model, threads: os.cpus().length, systemRamMB: Math.round(os.totalmem() / 1048576), unloadedBeforeColdRun: unload };
  return { runs, resources };
}

const ALL = ['native', 'text', 'parallel', 'structured', 'streaming', 'cancellation', 'context', 'reasoning', 'coding', 'performance'];

/* Runs the selected probes against one model and records each result as evidence as soon as it exists.
 * opts: {baseUrl, model, numCtx, trials, only, registry, log, provider?} */
async function runProbes(opts) {
  const o = Object.assign({ numCtx: 8192, trials: 12, only: ALL, log: () => {} }, opts);
  const mk = (mode) => createOllamaProvider({ baseUrl: o.baseUrl, model: o.model, numCtx: o.numCtx, toolCallMode: mode, retries: 0, timeoutMs: 240000, firstTokenMs: 240000, idleMs: 120000 });
  const native = o.provider || mk('native'), fb = o.fallbackProvider || mk('text-fallback');
  const id = await native.identity();
  if (!id.digest) throw new Error('cannot identify model ' + o.model + ' on ' + o.baseUrl + ' (is it installed and the server running?)');
  const identity = Object.assign({}, id, { config: { numCtx: o.numCtx } });
  const want = (k) => o.only.indexOf(k) >= 0;
  let srcDigest = null; try { srcDigest = digestTree(path.join(__dirname, '..')).sha256; } catch (_) { /* tree not readable */ }
  const results = [];
  const rec = (r) => {
    if (r.skipped && !r.trials) { o.log('  skipped ' + r.capability + ': ' + r.skipped); results.push(r); return; }
    o.registry.addEvidence(identity, r.capability, { method: r.method, trials: r.trials, passes: r.passes, tokens: r.tokens, excluded: r.excluded, detail: r.detail, source: 'agents/shared/probes.js', sourceDigest: srcDigest, runtimeVersion: id.runtimeVersion });
    o.log('  ' + r.capability + ' [' + r.method.slice(0, 60) + ']: ' + r.passes + '/' + r.trials);
    results.push(r);
  };
  o.log('model ' + id.model + ' digest ' + String(id.digest).slice(0, 12) + ' ollama ' + id.runtimeVersion + ' num_ctx ' + o.numCtx + ' advertised ' + JSON.stringify(id.advertised));
  if (want('native')) rec(await probeNative(native, o.trials));
  if (want('text')) rec(await probeTextRecovery(fb, o.trials));
  if (want('parallel')) rec(await probeParallel(native, Math.max(8, Math.floor(o.trials / 2))));
  if (want('structured')) for (const r of await probeStructured(native, o.trials)) rec(r);
  if (want('streaming')) rec(await probeStreaming(native, 3));
  if (want('cancellation')) rec(await probeCancellation(native, 5));
  if (want('context')) for (const r of await probeContext(native, o.numCtx, [0.25, 0.45], 3)) rec(r);
  if (want('reasoning')) rec(await probeReasoning(native, o.trials));
  if (want('coding')) rec(await probeCoding(native, o.trials));
  if (want('performance')) {
    const p = await probePerformance(native, o.numCtx, 3);
    for (const run of p.runs) o.registry.addPerf(identity, run, null);
    o.registry.addPerf(identity, null, p.resources);
    o.log('  performance: ' + p.runs.map((r) => r.kind + ' ' + r.totalMs + 'ms ' + r.tokensPerSec + ' tok/s').join('; '));
    results.push({ capability: 'performance', runs: p.runs, resources: p.resources });
  }
  return { identity, results };
}

module.exports = { runProbes, probeNative, probeTextRecovery, probeParallel, probeStructured, probeStreaming, probeCancellation, probeContext, probeReasoning, probeCoding, probePerformance, strictPerson, PROBE_TOOLS, ALL, callsFromText };

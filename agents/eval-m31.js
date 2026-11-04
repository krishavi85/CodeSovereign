'use strict';
/* M3.1 memory-reliability evaluation. Real embedding model (installed Ollama model), real chat model for the optional verifier. Nothing is downloaded.
 *   node agents/eval-m31.js     env: M31_EMBED (default nomic-embed-text), M31_VERIFIER (default qwen2.5:7b-instruct), M31_SKIP_VERIFIER=1, M31_SKIP_PERF=1
 * Thresholds come from agents/sovereignmind/gate.json, tuned on the DEV split only (agents/tune-m31.js). The held-out split is scored here and
 * nowhere else. Writes docs/evidence/agents/m31-memory-reliability.json. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const lib = require('./m31-lib');
const { createVerifier } = require('./sovereignmind/verifier');
const { digestTree } = require('./verify-evidence');

const EMBED = process.env.M31_EMBED || 'nomic-embed-text';
const CHAT = process.env.M31_VERIFIER || 'qwen2.5:7b-instruct';
const OLLAMA = 'http://127.0.0.1:11434';
const OUT = path.join(__dirname, '..', 'docs', 'evidence', 'agents', 'm31-memory-reliability.json');
const log = (s) => process.stdout.write(s + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const j = async (p, body) => (await fetch(OLLAMA + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
const gitHead = () => { try { return cp.execSync('git rev-parse --short HEAD', { cwd: path.join(__dirname, '..') }).toString().trim(); } catch (_) { return null; } };

async function runMethod(label, split, emb, mode, extra) {
  const w = await lib.buildWorld(split, emb, extra);
  const scores = [], lat = [], vlat = [], rows = [];
  for (const q of split.queries) {
    const t0 = Date.now(); let res;
    if (mode === 'legacy') {
      const f = await w.mem.search(q.q, { namespaces: q.ns, limit: 3 });
      res = { outcome: f.results.length ? 'supported' : 'unsupported', ids: f.results.map((r) => w.logical[r.item.id]) };
    } else {
      const f = await w.mem.retrieve(q.q, { namespaces: q.ns, limit: 4 });
      res = { outcome: f.outcome, ids: f.evidence.map((e) => w.logical[e.item.id]), verified: f.verified, vetoed: f.vetoed, verifyMs: f.verifyMs };
      if (f.verifyMs != null) vlat.push(f.verifyMs);
    }
    lat.push(Date.now() - t0);
    const s = lib.scoreCase(q, res, q.ns, w.nsOf); scores.push(s);
    rows.push({ id: q.id, cat: q.cat, expect: q.expect, outcome: res.outcome, ids: res.ids, correct: !!s.correct, vetoed: res.vetoed ? res.vetoed.map((x) => w.logical[x]) : undefined, verified: res.verified });
  }
  const m = lib.summarize(scores);
  return { label, split: split.name, indexMs: w.indexMs, indexOk: w.indexOk, medianQueryMs: lib.med(lat), p90QueryMs: lib.p90(lat), medianVerifierMs: lib.med(vlat), summary: m, rows };
}

const line = (r) => '    ' + r.label.padEnd(44) + ' correct ' + String(r.summary.correct.k).padStart(2) + '/' + r.summary.correct.n + '  falseRetr ' + r.summary.falseRetrieval.k + '/' + r.summary.falseRetrieval.n + '  unsupportedAns ' + r.summary.unsupportedAnswer.k + '/' + r.summary.unsupportedAnswer.n + '  missed ' + r.summary.missedRelevant.k + '/' + r.summary.missedRelevant.n + '  leaks ' + r.summary.leaks + '  q ' + r.medianQueryMs + ' ms';

(async () => {
  const data = lib.loadData();
  const gatePath = path.join(__dirname, 'sovereignmind', 'gate.json');
  const gate = JSON.parse(fs.readFileSync(gatePath, 'utf8'));
  const dig = digestTree(__dirname);
  const tags = await j('/api/tags').catch(() => ({ models: [] }));
  const digestOf = (n) => { const m = (tags.models || []).find((x) => x.name === n || x.name === n + ':latest'); return m ? m.digest : null; };
  const report = {
    milestone: 'M3.1', startedAt: new Date().toISOString(), embedModel: EMBED, embedDigest: digestOf(EMBED), verifierModel: CHAT, verifierDigest: digestOf(CHAT),
    environment: { node: process.version, platform: process.platform + ' ' + os.release(), cpu: os.cpus()[0].model, cpus: os.cpus().length, totalMemMB: Math.round(os.totalmem() / 1048576) },
    sourceDigest: { sha256: dig.sha256, files: dig.files, scope: 'agents/**' }, git: { head: gitHead() },
    dataset: { file: 'agents/eval-data/m31-memory.json', sha256: lib.dataDigest(), dev: { notes: data.splits.dev.notes.length, cases: data.splits.dev.queries.length }, heldout: { notes: data.splits.heldout.notes.length, cases: data.splits.heldout.queries.length } },
    gate: { file: 'agents/sovereignmind/gate.json', tunedOn: gate.tunedOn, byEmbedder: gate.byEmbedder, devCost: gate.devCost },
    results: {}
  };
  for (const [name, split] of Object.entries(data.splits)) split.name = name;
  const nomic = () => lib.makeEmbedder(EMBED);
  const methods = [
    ['M3 baseline: keyword search', () => lib.makeEmbedder('keyword'), 'legacy'],
    ['M3 baseline: hashing + keyword search', () => lib.makeEmbedder('hash'), 'legacy'],
    ['M3 baseline: ' + EMBED + ' + keyword (RRF)', nomic, 'legacy'],
    ['M3.1 hashing, gate only', () => lib.makeEmbedder('hash'), 'new'],
    ['M3.1 ' + EMBED + ', gate only (strict)', nomic, 'new'],
    ['M3.1 ' + EMBED + ', lenient gate, no verifier', nomic, 'new', { gate: { profile: 'lenient' } }],
  ];
  if (!process.env.M31_SKIP_VERIFIER) methods.push(['M3.1 ' + EMBED + ' + verifier ' + CHAT, nomic, 'new', { verifier: createVerifier({ baseUrl: OLLAMA, model: CHAT }) }]);
  for (const splitName of ['heldout', 'dev']) {
    log('== ' + splitName.toUpperCase() + (splitName === 'dev' ? ' (the thresholds were tuned on this split: in-sample)' : ' (scored once)'));
    report.results[splitName] = [];
    for (const [label, mk, mode, extra] of methods) {
      const r = await runMethod(label, data.splits[splitName], mk(), mode, extra);
      report.results[splitName].push(r); log(line(r));
    }
  }
  /* ---- performance: embedding model next to the loaded chat model ---- */
  if (!process.env.M31_SKIP_PERF) {
    log('== performance');
    const ps = async () => ((await j('/api/ps')).models || []).map((m) => ({ name: m.name, sizeMB: Math.round(m.size / 1048576), vramMB: Math.round((m.size_vram || 0) / 1048576), expiresAt: m.expires_at }));
    const perf = { psBefore: await ps() };
    await j('/api/generate', { model: CHAT, prompt: 'Say ok.', stream: false, keep_alive: '10m', options: { num_predict: 4 } });
    perf.chatLoaded = await ps();
    const rss0 = process.memoryUsage().rss;
    const w = await lib.buildWorld(data.splits.heldout, nomic());
    perf.index = { notes: data.splits.heldout.notes.length, ms: w.indexMs, rssDeltaMB: Math.round((process.memoryUsage().rss - rss0) / 1048576) };
    perf.afterEmbedLoaded = await ps();
    const qs = data.splits.heldout.queries.slice(0, 10);
    const timeQ = async () => { const out = []; for (const q of qs) { const t0 = Date.now(); await w.mem.retrieve(q.q, { namespaces: q.ns, verifier: null }); out.push(Date.now() - t0); } return out; };
    const idle = await timeQ();
    const gen = j('/api/generate', { model: CHAT, prompt: 'Write a detailed paragraph about the history of tea.', stream: false, options: { num_predict: 120 } });
    await sleep(500);
    const busy = await timeQ();
    const t0 = Date.now(); await gen; perf.chatGenerationMsWhileQueried = Date.now() - t0;
    perf.queryMs = { idleChatLoaded: { median: lib.med(idle), p90: lib.p90(idle) }, duringChatGeneration: { median: lib.med(busy), p90: lib.p90(busy) } };
    perf.psAfter = await ps();
    perf.nodeRssMB = Math.round(process.memoryUsage().rss / 1048576);
    perf.note = 'queryMs include embedding the question with the embedding model (a separate small Ollama model) and scoring; the chat model stayed resident throughout when psAfter lists both.';
    report.performance = perf;
    log('    ' + JSON.stringify({ index: perf.index, queryMs: perf.queryMs, resident: perf.psAfter.map((m) => m.name + ' ' + m.sizeMB + 'MB') }));
  }
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(OUT, JSON.stringify(report, null, 1) + '\n');
  log('evidence: ' + OUT);
})().catch((e) => { console.error(e); process.exit(1); });

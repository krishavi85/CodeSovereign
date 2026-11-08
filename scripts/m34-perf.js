'use strict';
/* M3.4 performance of the trust layer vs the M3.3 memory code, same workload, same machine, no model and no network (hashing embedder).
 *   node scripts/m34-perf.js            (parent: extracts the M3.3 tree with git archive, runs both versions in child processes, writes the evidence)
 * Measures: ingestion per note, reopening a store (chain verification and migration), storage per note, resident memory with the store loaded,
 * search + render latency, and the extra characters a rendered result adds to the model's prompt. The chat model is NOT involved: M3.4 adds no model call. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const N = Number(process.env.M34_PERF_N || 1500), Q = 300, REPEATS = 5;
const ROOT = path.join(__dirname, '..');
const BASE_REV = '0f89f46';

function child(agentsDir) {
  const { createMemory } = require(path.join(agentsDir, 'sovereignmind', 'memory'));
  const { hashingEmbedder } = require(path.join(agentsDir, 'sovereignmind', 'embed'));
  const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const p95 = (a) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.ceil(a.length * 0.95) - 1)];
  const words = 'garden gate code boiler service october van garage march supplier delivery wednesday invoice priya friday library hours wifi network council tax lease pets deadline project report review backup router firmware kettle lunch printer parking permit cleaner'.split(' ');
  const text = (i) => { const r = (k) => words[(i * 7 + k * 13) % words.length]; return 'Note ' + i + ': the ' + r(1) + ' ' + r(2) + ' is handled by ' + r(3) + ' on ' + r(4) + ' and the ' + r(5) + ' follows the ' + r(6) + ' schedule'; };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm34p-'));
  const hasUser = (() => { try { const m = createMemory(fs.mkdtempSync(path.join(os.tmpdir(), 'm34q-')), { embedder: hashingEmbedder() }); return !!m.user; } catch (_) { return false; } })();
  const out = { version: hasUser ? 'M3.4' : 'M3.3', notes: N };
  global.gc && global.gc();
  const rss0 = process.memoryUsage();
  const mem = createMemory(dir, { embedder: hashingEmbedder() });
  const lat = [];
  for (let i = 0; i < N; i++) {
    const t0 = process.hrtime.bigint();
    const it = hasUser ? mem.user.add(text(i), [], { namespace: 'general' }) : (() => { const x = mem.propose(text(i), [], { by: 'user' }, { namespace: 'general' }); return mem.decide(x.id, 'approved'); })();
    lat.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  out.ingestMsPerNote = { mean: Number((lat.reduce((a, b) => a + b, 0) / lat.length).toFixed(3)), median: Number(med(lat).toFixed(3)), p95: Number(p95(lat).toFixed(3)), note: 'propose + approve, includes writing items.json (whole file, as in M3.3) and, in M3.4, the provenance event appends' };
  const mdir = path.join(dir, 'memory');
  const size = (f) => { try { return fs.statSync(path.join(mdir, f)).size; } catch (_) { return 0; } };
  out.storageBytes = { itemsJson: size('items.json'), provenanceJsonl: size('provenance.jsonl'), total: size('items.json') + size('provenance.jsonl'), perNote: Math.round((size('items.json') + size('provenance.jsonl')) / N) };
  const reopen = [];
  let held;
  for (let r = 0; r < REPEATS; r++) { const t0 = process.hrtime.bigint(); held = createMemory(dir, { embedder: hashingEmbedder() }); reopen.push(Number(process.hrtime.bigint() - t0) / 1e6); }
  out.reopenMs = { median: Number(med(reopen).toFixed(1)), max: Number(Math.max.apply(null, reopen).toFixed(1)), note: 'open an existing store: parse, checksum, provenance chain verification (M3.4)' };
  global.gc && global.gc();
  const rss1 = process.memoryUsage();
  out.memoryMB = { heapUsedDelta: Number(((rss1.heapUsed - rss0.heapUsed) / 1048576).toFixed(1)), rssDelta: Number(((rss1.rss - rss0.rss) / 1048576).toFixed(1)), note: 'with the store loaded; gc forced when available' };
  return (async () => {
    const qs = []; for (let i = 0; i < Q; i++) qs.push('who handles the ' + words[(i * 5) % words.length] + ' ' + words[(i * 11 + 3) % words.length]);
    await held.ensureVectors();
    const sl = [], pl = [], sz = [], psz = [];
    const R = hasUser ? held : null;
    for (const q of qs) {
      const t0 = process.hrtime.bigint();
      const f = await held.search(q, { namespaces: ['general'], limit: 5 });
      sl.push(Number(process.hrtime.bigint() - t0) / 1e6);
      const t1 = process.hrtime.bigint();
      const plain = held.pack(f, 900);
      const dt1 = Number(process.hrtime.bigint() - t1) / 1e6;
      pl.push(dt1); sz.push(plain.length);
      if (R) { const t2 = process.hrtime.bigint(); const rendered = held.pack(f, 900, held.renderer()); pl.push(Number(process.hrtime.bigint() - t2) / 1e6); psz.push(rendered.length); }
    }
    out.searchMs = { median: Number(med(sl).toFixed(2)), p95: Number(p95(sl).toFixed(2)), pool: N, queries: Q, note: 'keyword + embedding search over the whole pool; M3.4 adds a per-note usage check (cached) to the pool filter' };
    out.packChars = { plainMedian: med(sz), renderedMedian: psz.length ? med(psz) : null, addedChars: psz.length ? med(psz) - med(sz) : 0 };
    return out;
  })();
}

if (process.argv[2] === '--child') {
  child(process.argv[3]).then((o) => process.stdout.write('RESULT ' + JSON.stringify(o) + '\n'));
} else {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'm34base-'));
  cp.execSync('git archive ' + BASE_REV + ' agents | tar -x -C "' + base.replace(/\\/g, '/') + '"', { cwd: ROOT, shell: 'bash' });
  const runs = [];
  for (const [label, dir] of [['M3.3 baseline (' + BASE_REV + ')', path.join(base, 'agents')], ['M3.4 (working tree)', path.join(ROOT, 'agents')]]) {
    const r = cp.spawnSync(process.execPath, ['--expose-gc', __filename, '--child', dir], { encoding: 'utf8', timeout: 600000 });
    const line = (r.stdout || '').split('\n').find((l) => l.indexOf('RESULT ') === 0);
    if (!line) throw new Error('child failed: ' + r.stderr);
    runs.push(Object.assign({ label }, JSON.parse(line.slice(7))));
    process.stdout.write(label + ': ' + line.slice(7, 400) + '\n');
  }
  const [a, b] = runs;
  const head = cp.execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim();
  const rep = { milestone: 'M3.4 trust-layer overhead', startedAt: new Date().toISOString(), git: { head, baseline: BASE_REV }, environment: { node: process.version, platform: process.platform + ' ' + os.release(), cpu: os.cpus()[0].model, cpus: os.cpus().length, totalMemMB: Math.round(os.totalmem() / 1048576) }, workload: { notes: N, queries: Q, embedder: 'hashing (no model)', repeatsForReopen: REPEATS }, runs,
    ratios: { ingestMeanMs: Number((b.ingestMsPerNote.mean / a.ingestMsPerNote.mean).toFixed(2)), storagePerNote: Number((b.storageBytes.perNote / a.storageBytes.perNote).toFixed(2)), reopenMedian: Number((b.reopenMs.median / a.reopenMs.median).toFixed(2)), searchMedian: Number((b.searchMs.median / a.searchMs.median).toFixed(2)) },
    modelCalls: 'M3.4 adds no model call to ingestion, retrieval or rendering (the verifier calls of Gated/Adaptive/Strict are unchanged)' };
  fs.writeFileSync(path.join(ROOT, 'docs', 'evidence', 'agents', 'm34-trust-performance.json'), JSON.stringify(rep, null, 1) + '\n');
  process.stdout.write(JSON.stringify(rep.ratios) + '\n');
  try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* a handle may linger */ }
}

'use strict';
/* Shared pieces of the M3.1 memory-reliability evaluation: building a benchmark world, collecting candidates once, scoring outcomes. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createMemory } = require('./sovereignmind/memory');
const { hashingEmbedder, ollamaEmbedder } = require('./sovereignmind/embed');

const DATA_FILE = path.join(__dirname, 'eval-data', 'm31-memory.json');
const loadData = () => JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
const dataDigest = () => crypto.createHash('sha256').update(fs.readFileSync(DATA_FILE)).digest('hex');
const DAY = 86400000;

const keywordOnly = () => ({ id: 'keyword-only', kind: 'none', defaultMinCosine: 2, embed: async (x) => x.map(() => new Float32Array(8)) });
const makeEmbedder = (name, ollama) => name === 'keyword' ? keywordOnly() : name === 'hash' ? hashingEmbedder() : ollamaEmbedder({ baseUrl: ollama || 'http://127.0.0.1:11434', model: name.replace(/^ollama:/, ''), timeoutMs: 300000 });

/* One world = one split loaded into a fresh memory. Notes are created in the past (clock = base - ageDays), superseded and expired as the data says. */
async function buildWorld(split, embedder, extra) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm31-'));
  const base = Date.now();
  let clock = base;
  const mem = createMemory(dir, Object.assign({ embedder, now: () => clock }, extra || {}));
  const real = {}, logical = {};
  for (const n of split.notes) {
    clock = base - (n.ageDays || 0) * DAY;
    const it = mem.propose(n.text, [], { by: 'bench' }, { namespace: n.ns, ttlDays: n.ttlDays, supersedes: n.supersedes ? real[n.supersedes] : undefined });
    mem.decide(it.id, 'approved'); real[n.id] = it.id; logical[it.id] = n.id;
  }
  clock = base;
  const t0 = Date.now();
  let ok = true; try { await mem.ensureVectors(); } catch (_) { ok = false; }
  return { mem, dir, real, logical, indexMs: Date.now() - t0, indexOk: ok && !mem.health().embedderError, nsOf: Object.fromEntries(split.notes.map((n) => [n.id, n.ns])) };
}

/* Score one answer. `res` = { outcome, ids } with logical note ids. expect/gold from the case. */
function scoreCase(c, res, allowedNs, nsOfLogical) {
  const gold = new Set(c.gold), ret = res.ids;
  const goldCovered = c.gold.every((g) => ret.indexOf(g) >= 0);
  const extras = ret.filter((i) => !gold.has(i)).length;
  const leaked = ret.some((i) => allowedNs.indexOf(nsOfLogical[i]) < 0);
  const asserted = res.outcome === 'supported';
  const out = { id: c.id, cat: c.cat, expect: c.expect, outcome: res.outcome, ids: ret, extras, leaked };
  if (c.expect === 'unsupported') {
    out.correct = res.outcome === 'unsupported' && !ret.length;
    out.falseRetrieval = ret.length > 0;
    out.unsupportedAnswer = res.outcome !== 'unsupported';          // anything presented as an answer where none exists
  } else if (c.expect === 'supported') {
    out.correct = asserted && goldCovered;
    out.missed = !goldCovered;                                       // a needed note never reached the model
    out.unsupportedAnswer = asserted && !c.gold.some((g) => ret[0] === g); // a single answer whose lead note is not a gold note
    out.hedged = res.outcome === 'multiple' && goldCovered;          // right notes, but presented as ambiguous
  } else {
    out.correct = res.outcome === 'multiple' && goldCovered;
    out.missed = !goldCovered;
    out.overconfident = asserted;                                    // one answer presented where the notes are ambiguous or conflict
    out.unsupportedAnswer = asserted;
  }
  return out;
}

const wilson = (k, n) => { if (!n) return [0, 0]; const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [Math.max(0, (c - m) / d), Math.min(1, (c + m) / d)].map((x) => Number(x.toFixed(2))); };

function summarize(scores) {
  const by = {}; for (const s of scores) (by[s.cat] = by[s.cat] || []).push(s);
  const uns = scores.filter((s) => s.expect === 'unsupported'), ans = scores.filter((s) => s.expect !== 'unsupported'), sup = scores.filter((s) => s.expect === 'supported'), mul = scores.filter((s) => s.expect === 'multiple');
  const cnt = (a, f) => a.filter(f).length;
  const r = (k, n) => ({ k, n, rate: n ? Number((k / n).toFixed(3)) : 0, ci95: wilson(k, n) });
  return {
    cases: scores.length,
    correct: r(cnt(scores, (s) => s.correct), scores.length),
    falseRetrieval: r(cnt(uns, (s) => s.falseRetrieval), uns.length),                      // something returned although nothing answers
    unsupportedAnswer: r(cnt(scores, (s) => s.unsupportedAnswer), scores.length),          // an answer presented without sufficient support
    missedRelevant: r(cnt(ans, (s) => s.missed), ans.length),                              // a needed note not returned
    hedged: r(cnt(sup, (s) => s.hedged), sup.length),
    overconfidentOnAmbiguous: r(cnt(mul, (s) => s.overconfident), mul.length),
    meanExtraNotes: Number((scores.reduce((a, s) => a + s.extras, 0) / scores.length).toFixed(2)),
    leaks: cnt(scores, (s) => s.leaked),
    byCategory: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, { n: v.length, correct: cnt(v, (s) => s.correct), falseRetrieval: cnt(v, (s) => s.falseRetrieval), missed: cnt(v, (s) => s.missed) }]))
  };
}

const cost = (scores, wFR) => scores.reduce((a, s) => a + (s.expect === 'unsupported' ? (s.falseRetrieval ? (wFR == null ? 2 : wFR) : 0) : (s.correct ? 0 : 1) + (s.overconfident ? 1 : 0)) + 0.1 * s.extras, 0);

const med = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const p90 = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * 0.9))]; };

module.exports = { loadData, dataDigest, buildWorld, makeEmbedder, scoreCase, summarize, cost, wilson, med, p90, DATA_FILE };

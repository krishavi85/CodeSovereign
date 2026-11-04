'use strict';
/* Chooses the answerability-gate thresholds (agents/sovereignmind/gate.json) from the DEVELOPMENT split only. The held-out split is never read here.
 *   node agents/tune-m31.js [hash] [nomic-embed-text] ...   (default: hash nomic-embed-text; the Ollama model must already be installed)
 * Stage A searches the support test (cov, cos, z, semMinCov, gap) with the competition rule off; stage B then searches the rule that tells a
 * multi-part question from an ambiguous or conflicting one (jac, noteCos). Cost = 2 per false retrieval + 1 per wrong outcome + 1 extra when one
 * answer is given for an ambiguous case + 0.1 per surplus note; ties go to the most conservative thresholds. */
const fs = require('fs');
const path = require('path');
const lib = require('./m31-lib');
const { splitQuery, decide } = require('./sovereignmind/answerability');

const names = process.argv.slice(2).length ? process.argv.slice(2) : ['hash', 'nomic-embed-text'];
const A = { cov: [0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.01], cos: [0.1, 0.2, 0.3, 0.4, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 9], z: [-9, 1, 1.5, 2, 2.5, 3, 3.5], semMinCov: [0, 0.1, 0.2, 0.3], gap: [0.05, 0.1, 0.2, 1] };
const B = { jac: [0.3, 0.5, 0.7, 1.01], noteCos: [0.6, 0.7, 0.8, 0.9, 1.01] };

(async () => {
  const data = lib.loadData();
  const dev = data.splits.dev;
  const out = { version: 1, tunedOn: { split: 'dev', dataset: 'agents/eval-data/m31-memory.json', datasetSha256: lib.dataDigest(), cases: dev.queries.length, notes: dev.notes.length, at: new Date().toISOString() }, byEmbedder: {}, devCost: {} };
  for (const name of names) {
    const emb = lib.makeEmbedder(name);
    const w = await lib.buildWorld(dev, emb);
    if (!w.indexOk) { console.log(name + ': embedder unavailable, skipped'); continue; }
    const cands = [], parts = [];
    for (const q of dev.queries) { const ps = splitQuery(q.q); parts.push(ps); const cs = []; for (const x of ps) cs.push(await w.mem.candidates(x, { namespaces: q.ns })); cands.push(cs); }
    const evalP = (P, wFR) => lib.cost(dev.queries.map((q, i) => { const r = decide(cands[i], parts[i], Object.assign({ embedderId: emb.id }, P), 4); return lib.scoreCase(q, { outcome: r.outcome, ids: r.evidence.map((e) => w.logical[e.item.id]) }, q.ns, w.nsOf); }), wFR);
    const profiles = {};
    for (const [profile, wFR] of [['strict', 2], ['lenient', 0.5]]) {
    let best = null, tried = 0;
    const conservative = (P) => P.cov + (P.cos > 5 ? 1 : P.cos) + (P.z < -5 ? 0 : P.z / 4) + P.semMinCov;
    for (const cov of A.cov) for (const cos of A.cos) for (const z of A.z) for (const semMinCov of A.semMinCov) for (const gap of A.gap) {
      const P = { cov, cos, z, semMinCov, gap, jac: 1.01, noteCos: 1.01 }; tried++;
      const c = evalP(P, wFR);
      if (!best || c < best.c - 1e-9 || (Math.abs(c - best.c) < 1e-9 && conservative(P) > conservative(best.P))) best = { P, c };
    }
    let bestB = null;
    for (const jac of B.jac) for (const noteCos of B.noteCos) { const P = Object.assign({}, best.P, { jac, noteCos }); const c = evalP(P, wFR); if (!bestB || c < bestB.c - 1e-9 || (Math.abs(c - bestB.c) < 1e-9 && jac + noteCos > bestB.P.jac + bestB.P.noteCos)) bestB = { P, c }; }
    profiles[profile] = bestB.P; (out.devCost[emb.id] = out.devCost[emb.id] || {})[profile] = { weightFalseRetrieval: wFR, cost: Number(bestB.c.toFixed(2)), combinationsTried: tried + B.jac.length * B.noteCos.length };
    console.log(emb.id, profile, JSON.stringify(bestB.P), 'dev cost', bestB.c.toFixed(2), 'of', dev.queries.length, 'cases');
    }
    out.byEmbedder[emb.id] = profiles;
  }
  fs.writeFileSync(path.join(__dirname, 'sovereignmind', 'gate.json'), JSON.stringify(out, null, 1) + '\n');
  console.log('wrote agents/sovereignmind/gate.json');
})().catch((e) => { console.error(e); process.exit(1); });

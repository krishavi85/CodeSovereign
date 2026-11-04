'use strict';
/* Sets the deterministic filter of the adaptive mode (agents/sovereignmind/adaptive.json) from the DEV split only, WITHOUT calling any chat model.
 *   node agents/tune-m32.js [hash] [nomic-embed-text]
 * Stage 1 (admit/accept): hard constraint, the deterministic "accept" may not accept a single note outside the gold list on dev (a wrongly accepted note
 *   skips the verifier); among settings that satisfy it, maximise candidate recall (every gold note is accepted or queued for the verifier), then
 *   minimise the number of verifier calls.
 * Stage 2 (conflict grouping): with an ORACLE verifier (a note passes iff it is in the gold list) choose the same-subject thresholds (jac, noteCos)
 *   that classify the dev conflict / ambiguous / supported cases best. The oracle only stands in for the model so that the grouping rule can be set
 *   without a model call; the real verifier is measured separately. */
const fs = require('fs');
const path = require('path');
const lib = require('./m32-lib');
const { splitQuery } = require('./sovereignmind/answerability');
const ad = require('./sovereignmind/adaptive');

const names = process.argv.slice(2).length ? process.argv.slice(2) : ['hash', 'nomic-embed-text'];
const G1 = { accept: [0.75, 0.85, 0.95, 1.0], covAdmit: [0.05, 0.1, 0.2, 0.3], zAdmit: [1, 1.5, 2, 2.5, 3, 99], k: [3, 4, 5, 6] };
const G2 = { jac: [0.2, 0.3, 0.4, 0.5, 0.6], noteCos: [0.7, 0.75, 0.8, 0.85, 0.9, 1.01] };

(async () => {
  const dev = lib.loadData().splits.dev;
  const out = { version: 1, tunedOn: { split: 'dev', dataset: 'agents/eval-data/m32-memory.json', datasetSha256: lib.dataDigest(), cases: dev.queries.length, notes: dev.notes.length, at: new Date().toISOString(), model: 'none (deterministic; oracle verifier for grouping)' }, byEmbedder: {}, devStats: {} };
  for (const name of names) {
    const emb = lib.makeEmbedder(name);
    const w = await lib.buildWorld(dev, emb);
    if (!w.indexOk) { console.log(name + ': embedder unavailable, skipped'); continue; }
    const prep = [];
    for (const q of dev.queries) { const ps = splitQuery(q.q); const cs = []; for (const x of ps) cs.push(await w.mem.candidates(x, { namespaces: q.ns })); prep.push({ q, ps, cs }); }
    const gold = (q) => new Set(q.gold.map((g) => w.real[g]));
    let best = null;
    for (const accept of G1.accept) for (const covAdmit of G1.covAdmit) for (const zAdmit of G1.zAdmit) for (const k of G1.k) {
      const P = Object.assign(ad.paramsFor('none'), { accept, covAdmit, zAdmit, k, maxCalls: 99 });
      let badAccept = 0, goldTotal = 0, goldQueued = 0, calls = 0;
      for (const { q, ps, cs } of prep) {
        const g = gold(q); const pl = ad.plan(cs, P); calls += pl.calls;
        const queued = new Set(); for (const p of pl.parts) for (const x of p.accepted.concat(p.toVerify)) queued.add(x.item.id);
        for (const p of pl.parts) for (const x of p.accepted) if (!g.has(x.item.id)) badAccept++;
        for (const id of g) { goldTotal++; if (queued.has(id)) goldQueued++; }
      }
      const cand = { P, badAccept, recall: goldQueued / goldTotal, calls: calls / prep.length };
      const better = !best || (cand.badAccept === 0 && best.badAccept > 0) || (cand.badAccept === best.badAccept && (cand.recall > best.recall + 1e-9 || (Math.abs(cand.recall - best.recall) < 1e-9 && cand.calls < best.calls - 1e-9)));
      if (better) best = cand;
    }
    // stage 2: conflict grouping with an oracle verifier
    let bestG = null;
    for (const jac of G2.jac) for (const noteCos of G2.noteCos) {
      const P = Object.assign({}, best.P, { jac, noteCos, maxCalls: 99 });
      let right = 0;
      for (const { q, ps, cs } of prep) {
        const g = gold(q); const pl = ad.plan(cs, P);
        const verdicts = {}; pl.parts.forEach((p, i) => p.toVerify.forEach((x) => { verdicts[x.item.id + '|' + i] = { answerable: g.has(x.item.id) }; }));
        const r = ad.finish(pl, verdicts, ps, P);
        const ids = r.evidence.map((e) => w.logical[e.item.id]);
        if (lib.scoreCase(q, { outcome: r.outcome, ids }, w.nsOf).correct) right++;
      }
      const c = { P, right };
      if (!bestG || right > bestG.right || (right === bestG.right && jac + noteCos > bestG.P.jac + bestG.P.noteCos)) bestG = c;
    }
    const keep = ['accept', 'covAdmit', 'zAdmit', 'k', 'jac', 'noteCos'];
    out.byEmbedder[emb.id] = Object.assign(Object.fromEntries(keep.map((k) => [k, bestG.P[k]])), { maxCalls: 6 });
    out.devStats[emb.id] = { wrongDeterministicAccepts: best.badAccept, candidateRecall: Number(best.recall.toFixed(3)), meanVerifierCalls: Number(best.calls.toFixed(2)), oracleCorrect: bestG.right + '/' + prep.length };
    console.log(emb.id, JSON.stringify(out.byEmbedder[emb.id]), JSON.stringify(out.devStats[emb.id]));
  }
  fs.writeFileSync(path.join(__dirname, 'sovereignmind', 'adaptive.json'), JSON.stringify(out, null, 1) + '\n');
  console.log('wrote agents/sovereignmind/adaptive.json');
})().catch((e) => { console.error(e); process.exit(1); });

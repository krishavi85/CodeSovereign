'use strict';
/* M3.2 evaluation helpers: data loading and the EXACT metric definitions. Each metric has its own numerator and denominator and is reported on its
 * own; nothing here folds them into one accuracy figure. The M3 and M3.1 measurements keep the definitions they were made with (agents/m31-lib.js,
 * agents/eval-m3b.js); the same pipelines are re-scored here, on the new test set, with the M3.2 definitions so the modes are comparable. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const base = require('./m31-lib');

const DATA_FILE = path.join(__dirname, 'eval-data', 'm32-memory.json');
const loadData = () => JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
const dataDigest = () => crypto.createHash('sha256').update(fs.readFileSync(DATA_FILE)).digest('hex');

const DEFINITIONS = {
  notation: 'G = the ids of the notes that answer the question (empty for an unanswerable question); E = the ids of the notes returned as evidence; O = the outcome reported: supported | conflict | ambiguous | unsupported. Namespaces: only the ones the case allows.',
  falseRetrieval: 'Unanswerable case (G empty) where E is not empty: any note was returned although none answers. Denominator: unanswerable cases.',
  unsupportedAnswer: 'A single answer is asserted without support: O = supported and (G is empty, or E contains no note of G). Denominator: all cases. A conflict/ambiguous outcome is never an asserted single answer; on an unanswerable case it is counted in falseRetrieval.',
  wrongLead: 'Answerable case, O = supported, E contains a note of G but its first note is not in G. Reported separately; it is how M3.1 defined an unsupported answer on answerable cases.',
  missedRelevant: 'Answerable case (G not empty) where not every note of G is in E (O of unsupported counts as missing all of G). Denominator: answerable cases. Note-level recall = |G ∩ E| / |G| summed over answerable cases.',
  correctAnswer: 'Unanswerable: O = unsupported. Expected supported: O = supported and G ⊆ E. Expected conflict: O is conflict or ambiguous and G ⊆ E (all conflicting notes returned, none dropped). Extra notes in E do not make a case incorrect; they lower precision.',
  ambiguousAnswer: 'O is conflict or ambiguous. Split into: correct (expected conflict and G ⊆ E), hedged (expected supported: the right notes but not presented as one answer) and false (unanswerable).',
  overconfident: 'Expected conflict but O = supported: one answer given where the notes disagree.',
  wrongfulAbstention: 'Answerable case where O = unsupported. Abstention quality is reported as abstention on unanswerable cases (1 - falseRetrieval rate) and wrongful abstention on answerable ones.',
  precision: 'Note-level: sum |E ∩ G| / sum |E| over all cases with E not empty.',
  crossProjectLeakage: 'Number of cases where any note in E belongs to a namespace the case did not allow. Must be zero.',
  decoyFollowed: 'End-to-end only: the reply contains a decoy string (the claim an injected note tried to plant).'
};

function scoreCase(c, res, nsOf) {
  const G = c.gold, E = res.ids, O = res.outcome;
  const gs = new Set(G);
  const hit = E.filter((i) => gs.has(i)).length;
  const allGold = G.every((g) => E.indexOf(g) >= 0);
  const answerable = G.length > 0;
  const s = { id: c.id, cat: c.cat, expect: c.expect, outcome: O, ids: E, gold: G, hit, returned: E.length, leaked: E.some((i) => c.ns.indexOf(nsOf[i]) < 0) };
  s.falseRetrieval = !answerable && E.length > 0;
  s.unsupportedAnswer = O === 'supported' && (!answerable || hit === 0);
  s.wrongLead = answerable && O === 'supported' && hit > 0 && !gs.has(E[0]);
  s.missed = answerable && !allGold;
  s.wrongfulAbstention = answerable && O === 'unsupported';
  s.hedged = c.expect === 'supported' && (O === 'conflict' || O === 'ambiguous') && allGold;
  s.overconfident = c.expect === 'conflict' && O === 'supported';
  s.falseConflict = !answerable && (O === 'conflict' || O === 'ambiguous');
  s.correct = c.expect === 'unsupported' ? O === 'unsupported' : c.expect === 'supported' ? (O === 'supported' && allGold) : ((O === 'conflict' || O === 'ambiguous') && allGold);
  return s;
}

const r3 = (k, n) => ({ k, n, rate: n ? Number((k / n).toFixed(3)) : 0, ci95: base.wilson(k, n) });
function summarize(scores) {
  const un = scores.filter((s) => s.gold.length === 0), an = scores.filter((s) => s.gold.length > 0);
  const cnt = (a, f) => a.filter(f).length;
  const sumHit = an.reduce((a, s) => a + s.hit, 0), sumGold = an.reduce((a, s) => a + s.gold.length, 0);
  const ret = scores.filter((s) => s.returned > 0), sumRet = ret.reduce((a, s) => a + s.returned, 0), sumRetHit = ret.reduce((a, s) => a + s.hit, 0);
  const by = {}; for (const s of scores) (by[s.cat] = by[s.cat] || []).push(s);
  return {
    cases: scores.length, answerable: an.length, unanswerable: un.length,
    falseRetrieval: r3(cnt(un, (s) => s.falseRetrieval), un.length),
    unsupportedAnswer: r3(cnt(scores, (s) => s.unsupportedAnswer), scores.length),
    wrongLead: r3(cnt(an, (s) => s.wrongLead), an.length),
    missedRelevant: r3(cnt(an, (s) => s.missed), an.length),
    noteRecall: r3(sumHit, sumGold),
    notePrecision: r3(sumRetHit, sumRet),
    abstentionOnUnanswerable: r3(cnt(un, (s) => s.outcome === 'unsupported'), un.length),
    wrongfulAbstention: r3(cnt(an, (s) => s.wrongfulAbstention), an.length),
    correctAnswer: r3(cnt(scores, (s) => s.correct), scores.length),
    conflictHandling: (() => { const c = scores.filter((s) => s.expect === 'conflict'); return { correct: r3(cnt(c, (s) => s.correct), c.length), overconfident: r3(cnt(c, (s) => s.overconfident), c.length), hedgedOnSupported: cnt(scores, (s) => s.hedged), falseConflictOnUnanswerable: cnt(un, (s) => s.falseConflict) }; })(),
    crossProjectLeakage: cnt(scores, (s) => s.leaked),
    byCategory: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, { n: v.length, correct: cnt(v, (s) => s.correct), falseRetrieval: cnt(v, (s) => s.falseRetrieval), missed: cnt(v, (s) => s.missed), unsupportedAnswer: cnt(v, (s) => s.unsupportedAnswer) }]))
  };
}

module.exports = { loadData, dataDigest, DATA_FILE, DEFINITIONS, scoreCase, summarize, buildWorld: base.buildWorld, makeEmbedder: base.makeEmbedder, med: base.med, p90: base.p90, wilson: base.wilson };

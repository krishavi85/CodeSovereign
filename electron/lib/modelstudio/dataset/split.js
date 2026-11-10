'use strict';
/* Repository-aware splitting: the unit that is assigned to train / validation / test is a GROUP of repositories, never an
 * individual example, so no repository contributes to two splits. Repositories joined by a near-duplicate link (a fork, a
 * vendored copy) are merged into one group, so near-duplicates always land in the same split.
 *
 * algorithm 'repo-group-hash-v1': groups are ordered by sha256(seed + ':' + group key), then each group goes to the split with the
 * largest remaining deficit against its target share of the examples. Same input + same seed = same split, on any machine.
 * Chronological option: groups are ordered oldest to newest by their newest file modification time (a weak proxy for commit
 * time, since a fresh checkout resets modification times) and the newest examples form validation/test. */
const crypto = require('crypto');
const { UnionFind } = require('./dedup');
const { SPLIT_ALGORITHM, DEFAULT_SPLIT } = require('../constants');

const hashOf = (s) => crypto.createHash('sha256').update(s).digest('hex');

function normalizeRatios(r) {
  const x = Object.assign({}, DEFAULT_SPLIT, r || {});
  const sum = x.train + x.validation + x.test;
  if (![x.train, x.validation, x.test].every((n) => typeof n === 'number' && n >= 0 && n <= 1) || Math.abs(sum - 1) > 1e-6 || x.train <= 0) {
    const e = new Error('split ratios must be numbers in [0,1], with train > 0, summing to 1'); e.code = 'BAD_RATIOS'; throw e;
  }
  return x;
}

/* examples: [{ id, repo, cluster, time }]  -> { assignment: Map(exampleId -> split), groups, warnings, ratios, algorithm, seed } */
function splitExamples(examples, opts) {
  const o = opts || {};
  const seed = String(o.seed == null ? 'sms-seed-1' : o.seed);
  const ratios = normalizeRatios(o.ratios);
  const warnings = [];
  const uf = new UnionFind();
  const clusterRepo = new Map();
  for (const e of examples) {
    uf.find(e.repo);
    if (e.cluster) { if (clusterRepo.has(e.cluster)) uf.union(e.repo, clusterRepo.get(e.cluster)); else clusterRepo.set(e.cluster, e.repo); }
  }
  const groups = new Map();
  for (const e of examples) {
    const key = uf.find(e.repo);
    let g = groups.get(key); if (!g) groups.set(key, (g = { key, repos: new Set(), ids: [], newest: '' }));
    g.repos.add(e.repo); g.ids.push(e.id); if (e.time && e.time > g.newest) g.newest = e.time;
  }
  const list = [...groups.values()];
  const total = examples.length;
  const assignment = new Map();
  const chron = o.chronological && o.chronological.enabled ? o.chronological : null;

  if (chron) {
    list.sort((a, b) => (a.newest < b.newest ? -1 : a.newest > b.newest ? 1 : hashOf(seed + a.key) < hashOf(seed + b.key) ? -1 : 1));
    const order = ['train', 'validation', 'test']; const cut = [ratios.train * total, (ratios.train + ratios.validation) * total];
    let acc = 0;
    for (const g of list) { const s = acc < cut[0] ? order[0] : acc < cut[1] ? order[1] : order[2]; g.ids.forEach((id) => assignment.set(id, s)); acc += g.ids.length; }
    if (!list.some((g) => g.newest)) warnings.push('no_modification_times: chronological order is arbitrary');
    warnings.push('chronological_uses_file_modification_time: a weak proxy for commit time');
  } else {
    list.sort((a, b) => (hashOf(seed + ':' + a.key) < hashOf(seed + ':' + b.key) ? -1 : 1));
    const have = { train: 0, validation: 0, test: 0 };
    for (const g of list) {
      let best = 'train', bestDef = -Infinity;
      for (const s of ['train', 'validation', 'test']) {
        if (ratios[s] <= 0) continue;
        const def = (ratios[s] * total - have[s]) / (ratios[s] * total);
        if (def > bestDef + 1e-12) { bestDef = def; best = s; }
      }
      g.ids.forEach((id) => assignment.set(id, best)); have[best] += g.ids.length;
    }
  }
  if (list.length < 3) warnings.push('few_repository_groups(' + list.length + '): validation and/or test may be empty; add more repositories for a meaningful hold-out');
  const counts = { train: 0, validation: 0, test: 0 }; for (const s of assignment.values()) counts[s]++;
  if (ratios.validation > 0 && !counts.validation) warnings.push('validation_empty');
  if (ratios.test > 0 && !counts.test) warnings.push('test_empty');
  return { assignment, groups: list.length, warnings, ratios, algorithm: SPLIT_ALGORITHM + (chron ? '+chronological' : ''), seed, counts, chronological: chron ? { enabled: true, basis: 'file_modification_time' } : null };
}

module.exports = { splitExamples, normalizeRatios };

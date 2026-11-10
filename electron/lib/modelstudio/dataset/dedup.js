'use strict';
/* Exact and near-duplicate detection.
 *   exact: equal content_hash (the hash of what a model would see).
 *   near : MinHash (128 permutations) over word 5-grams of the example text, banded 32 x 4 (LSH) for candidates, and a candidate
 *          counts as a near-duplicate when the estimated Jaccard similarity is >= 0.80 (standard error about 0.035).
 * Near-duplicates are NOT deleted here: the splitter keeps every repository that shares near-duplicate content in the same split,
 * so a fork or a vendored copy cannot sit in train while its twin sits in test. Buckets larger than 200 are skipped (boilerplate
 * shared by everything), a documented limit. */
const crypto = require('crypto');

const K = 128, BANDS = 32, ROWS = 4, SHINGLE = 5, THRESHOLD = 0.80, MAX_BUCKET = 200;

// fixed pseudo-random permutation parameters (deterministic across runs and machines)
const PERMS = (() => {
  let x = 0x9E3779B9; const next = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x; };
  const a = [], b = []; for (let i = 0; i < K; i++) { a.push(next() | 1); b.push(next()); } return { a, b };
})();

function fnv(str) { let h = 0x811C9DC5; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }

function shingles(text) {
  const words = String(text).toLowerCase().match(/[a-z0-9_]+|[^\sa-z0-9_]/g) || [];
  const n = Math.min(SHINGLE, Math.max(1, words.length));
  const set = new Set();
  for (let i = 0; i + n <= words.length; i++) set.add(fnv(words.slice(i, i + n).join(' ')));
  return set;
}

function signature(text) {
  const sig = new Array(K).fill(0xFFFFFFFF);
  const sh = shingles(text);
  if (!sh.size) return sig;
  for (const s of sh) for (let i = 0; i < K; i++) { const v = (Math.imul(PERMS.a[i], s) + PERMS.b[i]) >>> 0; if (v < sig[i]) sig[i] = v; }
  return sig;
}
const similarity = (a, b) => { let m = 0; for (let i = 0; i < K; i++) if (a[i] === b[i]) m++; return m / K; };
function bandKeys(sig) {
  const keys = [];
  for (let b = 0; b < BANDS; b++) keys.push(b + ':' + crypto.createHash('md5').update(sig.slice(b * ROWS, b * ROWS + ROWS).join(',')).digest('hex').slice(0, 12));
  return keys;
}

class UnionFind {
  constructor() { this.p = new Map(); }
  find(x) { if (!this.p.has(x)) this.p.set(x, x); let r = x; while (this.p.get(r) !== r) r = this.p.get(r); let c = x; while (this.p.get(c) !== r) { const n = this.p.get(c); this.p.set(c, r); c = n; } return r; }
  union(a, b) { const ra = this.find(a), rb = this.find(b); if (ra !== rb) this.p.set(ra > rb ? ra : rb, ra > rb ? rb : ra); }
}

/* items: [{ id, hash, text, repo }] in a deterministic order. Returns
 *   exactDuplicates: Map(id -> id of the kept first occurrence)
 *   clusters: Map(id -> cluster id) for near-duplicate groups of size > 1 (kept items only)
 *   links: [[idA, idB, similarity]] near-duplicate pairs
 *   sigs: Map(id -> signature) */
function dedup(items) {
  const exactDuplicates = new Map(); const firstByHash = new Map(); const kept = [];
  for (const it of items) {
    if (firstByHash.has(it.hash)) exactDuplicates.set(it.id, firstByHash.get(it.hash));
    else { firstByHash.set(it.hash, it.id); kept.push(it); }
  }
  const sigs = new Map(); const buckets = new Map();
  for (const it of kept) {
    const sig = signature(it.text); sigs.set(it.id, sig);
    for (const k of bandKeys(sig)) { let b = buckets.get(k); if (!b) buckets.set(k, (b = [])); b.push(it.id); }
  }
  const uf = new UnionFind(); const links = []; const seen = new Set();
  for (const ids of buckets.values()) {
    if (ids.length < 2 || ids.length > MAX_BUCKET) continue;
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const key = ids[i] + '|' + ids[j]; if (seen.has(key)) continue; seen.add(key);
      const s = similarity(sigs.get(ids[i]), sigs.get(ids[j]));
      if (s >= THRESHOLD) { uf.union(ids[i], ids[j]); links.push([ids[i], ids[j], Math.round(s * 1000) / 1000]); }
    }
  }
  const sizes = new Map(); for (const it of kept) { const r = uf.find(it.id); sizes.set(r, (sizes.get(r) || 0) + 1); }
  const clusters = new Map(); for (const it of kept) { const r = uf.find(it.id); if (sizes.get(r) > 1) clusters.set(it.id, 'cl_' + crypto.createHash('sha256').update(r).digest('hex').slice(0, 12)); }
  return { exactDuplicates, clusters, links, sigs };
}

module.exports = { dedup, signature, similarity, bandKeys, shingles, K, BANDS, ROWS, THRESHOLD, UnionFind };

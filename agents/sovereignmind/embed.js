'use strict';
/* Text embedders for SovereignMind's memory. Two exist:
 *   hashing  Built in, deterministic, no model, no network. It hashes word stems, word pairs and character trigrams into a fixed vector.
 *            This is FUZZY LEXICAL matching (it tolerates word forms and typos), NOT semantic understanding: two sentences with no
 *            words in common are not similar to it. It is the default because it needs nothing to be installed.
 *   ollama   Calls /api/embed of the local Ollama server with a model the user names (config memory.embedder). Real semantic vectors,
 *            but only as good as that model, and slow on CPU. SovereignMind never downloads a model for this.
 * Vectors are L2-normalized, so similarity is a dot product. Every stored vector records the embedder id; a different embedder re-indexes. */

const STOP = new Set('a an and are as at be but by for from has have he her his i if in into is it its me my no not of on or our she so than that the their them then there these they this to us was we were what when where which who why will with you your do does did can could should would about also just very'.split(' '));

function fnv(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }

function stem(w) {
  if (w.length <= 4) return w;
  return w.replace(/(ingly|edly|ing|ied|ies|ed|es|ly|s)$/, (m) => (m === 'ies' || m === 'ied' ? 'y' : ''));
}

function words(text) {
  return (String(text || '').toLowerCase().match(/[a-z0-9]{2,}|\d/g) || []).filter((w) => !STOP.has(w)).map(stem);
}

function normalize(v) { let n = 0; for (let i = 0; i < v.length; i++) n += v[i] * v[i]; n = Math.sqrt(n) || 1; for (let i = 0; i < v.length; i++) v[i] /= n; return v; }

function hashingEmbedder(opt) {
  const dim = (opt && opt.dim) || 512;
  const embedOne = (text) => {
    const counts = new Map();
    const add = (f, w) => counts.set(f, (counts.get(f) || 0) + w);
    const ws = words(text);
    ws.forEach((w, i) => {
      add('u:' + w, 1);
      if (i + 1 < ws.length) add('b:' + w + ' ' + ws[i + 1], 0.7);
      if (w.length >= 4) for (let k = 0; k + 3 <= w.length; k++) add('c:' + w.slice(k, k + 3), 0.3);
    });
    const v = new Float32Array(dim);
    for (const [f, c] of counts) { const h = fnv(f); v[h % dim] += ((h >>> 16) & 1 ? 1 : -1) * (1 + Math.log(c)); }
    return normalize(v);
  };
  return { id: 'hash-v1-' + dim, dim, kind: 'hashing', defaultMinCosine: 0.22, async embed(texts) { return texts.map(embedOne); } };
}

function ollamaEmbedder(opt) {
  const base = String(opt.baseUrl || 'http://127.0.0.1:11434').replace(/\/$/, '');
  const model = opt.model;
  if (!model) throw new Error('memory.embedder.model is required');
  return {
    id: 'ollama:' + model, kind: 'ollama', model, defaultMinCosine: opt.minCosine || 0.45,
    async embed(texts) {
      const out = [];
      for (let i = 0; i < texts.length; i += 16) {
        let res;
        try { res = await fetch(base + '/api/embed', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ model, input: texts.slice(i, i + 16) }, opt.keepAlive !== undefined && opt.keepAlive !== null ? { keep_alive: opt.keepAlive } : {})), signal: AbortSignal.timeout(opt.timeoutMs || 120000) }); } catch (e) { const x = new Error('embedding model unreachable: ' + e.message); x.code = 'EMBEDDER_UNAVAILABLE'; throw x; }
        if (!res.ok) { const x = new Error('embedding request failed (HTTP ' + res.status + ')'); x.code = 'EMBEDDER_UNAVAILABLE'; throw x; }
        const j = await res.json();
        if (!Array.isArray(j.embeddings) || j.embeddings.length !== Math.min(16, texts.length - i)) { const x = new Error('embedding response malformed'); x.code = 'EMBEDDER_UNAVAILABLE'; throw x; }
        for (const e of j.embeddings) out.push(normalize(Float32Array.from(e)));
      }
      return out;
    }
  };
}

const dot = (a, b) => { let s = 0; const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) s += a[i] * b[i]; return s; };
const toB64 = (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64');
const fromB64 = (s) => { const b = Buffer.from(s, 'base64'); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };

function createEmbedder(cfg, ollamaUrl) {
  const c = cfg || {};
  if (c.type === 'ollama') return ollamaEmbedder({ baseUrl: c.baseUrl || ollamaUrl, model: c.model, minCosine: c.minCosine, timeoutMs: c.timeoutMs, keepAlive: c.keepAlive });
  return hashingEmbedder({ dim: c.dim });
}

module.exports = { hashingEmbedder, ollamaEmbedder, createEmbedder, words, dot, toB64, fromB64, stem };

'use strict';
const path = require('path');
const { atomicWrite, readJson, uid, now, err } = require('../shared/util');

const MAX_ITEMS = 2000;
const MAX_TEXT = 500;

const words = (s) => String(s || '').toLowerCase().match(/[a-z0-9]{3,}/g) || [];

/* SovereignMind long-term memory. The model can only PROPOSE a note; it stays 'pending' and invisible to recall until the user approves it
 * through the authenticated API. Every note records where it came from. Recall is keyword scoring over approved notes only. */
function createMemory(home) {
  const file = path.join(home, 'memory', 'items.json');
  let items = readJson(file, []);
  const save = () => atomicWrite(file, JSON.stringify(items));
  const norm = (t) => words(t).join(' ');
  return {
    propose(text, tags, source) {
      text = String(text || '').trim();
      if (!text) throw err('BAD_REQUEST', 'text is required');
      if (text.length > MAX_TEXT) throw err('BAD_REQUEST', 'a note is limited to ' + MAX_TEXT + ' characters');
      if (items.length >= MAX_ITEMS) throw err('BAD_REQUEST', 'memory is full');
      const dup = items.find((i) => i.status !== 'rejected' && norm(i.text) === norm(text));
      if (dup) return dup;
      const it = { id: uid('mem'), text, tags: (tags || []).map((t) => String(t).slice(0, 30)).slice(0, 8), status: 'pending', source: source || null, createdAt: now() };
      items.push(it); save(); return it;
    },
    decide(id, status) {
      const it = items.find((i) => i.id === id);
      if (!it) throw err('NOT_FOUND', 'memory item not found');
      it.status = status; it.decidedAt = now(); save(); return it;
    },
    remove(id) { const n = items.length; items = items.filter((i) => i.id !== id); if (items.length === n) throw err('NOT_FOUND', 'memory item not found'); save(); return true; },
    list(status) { return items.filter((i) => !status || i.status === status); },
    search(query, limit) {
      const q = words(query);
      if (!q.length) return [];
      const approved = items.filter((i) => i.status === 'approved');
      const df = {};
      for (const i of approved) for (const w of new Set(words(i.text + ' ' + i.tags.join(' ')))) df[w] = (df[w] || 0) + 1;
      return approved.map((i) => {
        const ws = words(i.text + ' ' + i.tags.join(' '));
        let s = 0; for (const w of q) if (ws.indexOf(w) >= 0) s += 1 + 1 / df[w];
        return { item: i, score: s };
      }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit || 5).map((x) => x.item);
    }
  };
}

module.exports = { createMemory };

'use strict';
const fs = require('fs');
const path = require('path');
const { atomicWrite, readJson, uid, now } = require('../shared/util');

const MAX_QUEUE = 200;
const MAX_PAYLOAD = 8000;
const MAX_DEPTH = 2;

/* Durable event queue for SovereignClaw. An event (webhook, scheduler tick, inbound channel message) is stored first, then handled
 * by one worker, one at a time. After a crash, events that were 'running' go back to 'queued' (at-least-once: an event can be handled
 * twice if the crash came after its side effects, which in M2 are only session messages). */
function createEventQueue(home, handler, logger) {
  const file = path.join(home, 'events', 'queue.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let items = readJson(file, []);
  let working = false, stopped = false;
  const save = () => atomicWrite(file, JSON.stringify(items));

  function requeueInterrupted() { let n = 0; for (const e of items) if (e.status === 'running') { e.status = 'queued'; e.requeuedAt = now(); n++; } if (n) save(); return n; }

  async function pump() {
    if (working || stopped) return;
    working = true;
    try {
      for (;;) {
        const e = items.find((x) => x.status === 'queued');
        if (!e || stopped) break;
        e.status = 'running'; e.attempts = (e.attempts || 0) + 1; e.startedAt = now(); save();
        try {
          const r = await handler(e);
          e.status = r && r.status === 'done' ? 'done' : (e.attempts < 2 && !stopped ? 'queued' : 'failed');
          e.result = r ? { status: r.status, text: String(r.text || '').slice(0, 2000), error: r.error || null } : null;
          if (r && r.runId) e.runId = r.runId;
        } catch (ex) { e.status = e.attempts < 2 && !stopped ? 'queued' : 'failed'; e.error = String(ex.message).slice(0, 300); logger && logger.error('event failed', { id: e.id, message: ex.message }); }
        e.finishedAt = now(); save();
      }
    } finally { working = false; }
  }

  return {
    requeueInterrupted,
    enqueue(type, payload, prompt, source, opts) {
      opts = opts || {};
      if (opts.key) { const dup = items.find((x) => x.key === opts.key); if (dup) return Object.assign({}, dup, { duplicate: true }); }
      if ((opts.depth || 0) > MAX_DEPTH) { const e = new Error('events may not trigger events more than ' + MAX_DEPTH + ' levels deep'); e.code = 'BAD_REQUEST'; throw e; }
      if (!/^[a-z][a-z0-9._-]{1,40}$/.test(type || '')) { const e = new Error('event type must be 2-41 characters: letters, digits, . _ -'); e.code = 'BAD_REQUEST'; throw e; }
      const p = JSON.stringify(payload === undefined ? null : payload);
      if (p.length > MAX_PAYLOAD) { const e = new Error('payload larger than ' + MAX_PAYLOAD + ' characters'); e.code = 'BAD_REQUEST'; throw e; }
      if (items.filter((x) => x.status === 'queued' || x.status === 'running').length >= MAX_QUEUE) { const e = new Error('event queue is full'); e.status = 429; throw e; }
      const ev = { id: uid('evt'), type, payload: JSON.parse(p), prompt: prompt ? String(prompt).slice(0, 2000) : null, source: source || 'api', key: opts.key || undefined, tools: Array.isArray(opts.tools) ? opts.tools.slice(0, 20) : undefined, depth: opts.depth || 0, status: 'queued', attempts: 0, createdAt: now() };
      items.push(ev); if (items.length > 1000) items = items.filter((x) => x.status === 'queued' || x.status === 'running').concat(items.filter((x) => x.status !== 'queued' && x.status !== 'running').slice(-500));
      save(); setImmediate(pump);
      return ev;
    },
    list(n) { return items.slice(-(n || 50)).reverse(); },
    findByKey(k) { return items.find((x) => x.key === k) || null; },
    pending(source) { return items.filter((x) => (x.status === 'queued' || x.status === 'running') && x.source === source).length; },
    counts() { const c = {}; for (const x of items) c[x.status] = (c[x.status] || 0) + 1; return c; },
    get(id) { return items.find((x) => x.id === id) || null; },
    kick() { setImmediate(pump); },
    async stop() { stopped = true; for (let i = 0; i < 60 && working; i++) await new Promise((r) => setTimeout(r, 100)); }
  };
}

module.exports = { createEventQueue };

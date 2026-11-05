'use strict';
/* M3.6 shared inference scheduler: DESIGN PROTOTYPE on a separate development track (it lives in scripts/, outside agents/, so a performance change can
 * never weaken the authorization system, and it is not wired into either agent).
 *
 * Problem (measured in M3.5): six short tasks took 22.6 s alone and 292.8 s while another loop generated 120-token completions back to back on the same
 * Ollama server (12.9x). Ollama serves one generation at a time per loaded model by default, so a foreground call that arrives behind a background
 * generation simply waits for it: each task makes about two chat calls and each waited roughly one background generation. That is queueing, not slower arithmetic.
 *
 * Design: one process-local gate in front of the model, shared by every agent that is willing to use it (a provider wrapper: `scheduled.chat(req)`).
 *   - priority: foreground (a person is waiting) before background (indexing, evaluation, verification, scheduled work)
 *   - slots: concurrent generations allowed (default 1, the number Ollama will actually run)
 *   - preemption of background work, either 'wait' (let it finish) or 'abort' (abort the in-flight background generation and re-queue it at the front of its class,
 *     up to `maxRestarts`, so a long background generation cannot be starved forever by a stream of foreground tasks)
 *   - fairness: within a class, one queue per owner (agent or session) served round-robin; aging promotes a background task that has waited longer than `agingMs`
 *     once no foreground task is waiting
 *   - cancellation: the caller's AbortSignal removes a queued task or aborts a running one
 *   - accounting: queue time and run time are recorded separately for every task, plus model switches (residency)
 * Not done: it does not batch, does not change Ollama's own queue (set OLLAMA_NUM_PARALLEL=1 so there is no hidden second queue), and cannot preempt work that
 * another program sends to the same server directly.
 *   node scripts/m36-scheduler.js        runs the benchmark (real model, about 15 minutes; run it alone on the machine) */
const fs = require('fs');
const os = require('os');
const path = require('path');

function createScheduler(o) {
  o = o || {};
  const slots = o.slots || 1, agingMs = o.agingMs === undefined ? 60000 : o.agingMs, preempt = o.preempt || 'wait', maxRestarts = o.maxRestarts === undefined ? 2 : o.maxRestarts;
  const now = o.clock || (() => Date.now());
  const queues = { foreground: new Map(), background: new Map() }; // owner -> [task]
  const rr = { foreground: [], background: [] };
  const running = new Set();
  const stats = { done: [], cancelled: 0, aborted: 0, modelSwitches: 0 };
  let lastModel = null, seq = 0;

  const pickFrom = (cls) => {
    const owners = rr[cls]; if (!owners.length) return null;
    const owner = owners.shift(); const q = queues[cls].get(owner); const t = q.shift();
    if (q.length) owners.push(owner); else queues[cls].delete(owner);
    return t;
  };
  const waiting = (cls) => { let n = 0; for (const q of queues[cls].values()) n += q.length; return n; };
  const oldestBackground = () => { let best = null; for (const q of queues.background.values()) for (const t of q) if (!best || t.enq < best.enq) best = t; return best; };

  function pump() {
    while (running.size < slots) {
      let t = null;
      if (waiting('foreground')) t = pickFrom('foreground');
      else if (waiting('background')) { const old = oldestBackground(); t = (old && now() - old.enq >= agingMs) ? take(old) : pickFrom('background'); }
      if (!t) break;
      start(t);
    }
    if (preempt === 'abort' && waiting('foreground') && running.size >= slots) {
      const victim = Array.from(running).find((r) => r.cls === 'background' && r.restarts < maxRestarts && r.restartable !== false);
      if (victim) { victim.preempted = true; stats.aborted++; victim.ctl.abort(); }
    }
  }
  function take(t) { const q = queues.background.get(t.owner); q.splice(q.indexOf(t), 1); if (!q.length) { queues.background.delete(t.owner); rr.background.splice(rr.background.indexOf(t.owner), 1); } return t; }

  function start(t) {
    t.started = now(); t.queueMs += t.started - t.enq; running.add(t);
    if (t.model && lastModel && t.model !== lastModel) stats.modelSwitches++;
    if (t.model) lastModel = t.model;
    t.ctl = new AbortController();
    const onUser = () => t.ctl.abort();
    if (t.signal) { if (t.signal.aborted) t.ctl.abort(); else t.signal.addEventListener('abort', onUser, { once: true }); }
    Promise.resolve().then(() => t.fn(t.ctl.signal)).then((v) => finish(t, null, v), (e) => finish(t, e));
  }
  function finish(t, e, v) {
    running.delete(t); const end = now();
    if (e && t.preempted && !(t.signal && t.signal.aborted)) { // preempted by a foreground task: back to the front of its class
      t.preempted = false; t.restarts++; t.enq = now(); enqueue(t, true); pump(); return;
    }
    stats.done.push({ id: t.id, cls: t.cls, owner: t.owner, queueMs: t.queueMs, runMs: end - t.started, restarts: t.restarts, ok: !e });
    if (e) { if (t.signal && t.signal.aborted) stats.cancelled++; t.reject(e); } else t.resolve(v);
    pump();
  }
  function enqueue(t, front) {
    const q = queues[t.cls].get(t.owner) || [];
    if (front) q.unshift(t); else q.push(t);
    if (!queues[t.cls].has(t.owner)) { queues[t.cls].set(t.owner, q); rr[t.cls].push(t.owner); }
  }

  return {
    /* spec: { priority: 'foreground' | 'background', owner, model, signal, restartable }  fn(signal) -> Promise */
    submit(spec, fn) {
      return new Promise((resolve, reject) => {
        const cls = spec.priority === 'background' ? 'background' : 'foreground';
        if (spec.signal && spec.signal.aborted) { stats.cancelled++; const e = new Error('cancelled'); e.code = 'ABORTED'; return reject(e); }
        const t = { id: ++seq, cls, owner: spec.owner || 'default', model: spec.model || null, signal: spec.signal || null, restartable: spec.restartable, fn, resolve, reject, enq: now(), queueMs: 0, restarts: 0, preempted: false };
        if (t.signal) t.signal.addEventListener('abort', () => { // still queued: remove it without running anything
          const q = queues[cls].get(t.owner); const i = q ? q.indexOf(t) : -1;
          if (i >= 0) { q.splice(i, 1); if (!q.length) { queues[cls].delete(t.owner); rr[cls].splice(rr[cls].indexOf(t.owner), 1); } stats.cancelled++; const e = new Error('cancelled'); e.code = 'ABORTED'; reject(e); }
        }, { once: true });
        enqueue(t, false); pump();
      });
    },
    /* a provider with the same chat() as shared/ollama.js, going through the gate */
    wrap(provider, spec) { return Object.assign(Object.create(provider), { chat: (req) => this.submit(Object.assign({}, spec, { signal: req && req.signal }), (sig) => provider.chat(Object.assign({}, req, { signal: sig }))) }); },
    stats() { const d = stats.done; const by = (cls) => d.filter((x) => x.cls === cls); const m = (a, k) => (a.length ? Math.round(a.reduce((x, y) => x + y[k], 0) / a.length) : null); const p95 = (a, k) => (a.length ? a.map((x) => x[k]).sort((x, y) => x - y)[Math.floor(a.length * 0.95)] : null);
      return { completed: d.length, cancelled: stats.cancelled, preemptions: stats.aborted, modelSwitches: stats.modelSwitches, foreground: { n: by('foreground').length, meanQueueMs: m(by('foreground'), 'queueMs'), p95QueueMs: p95(by('foreground'), 'queueMs'), meanRunMs: m(by('foreground'), 'runMs') }, background: { n: by('background').length, meanQueueMs: m(by('background'), 'queueMs'), meanRunMs: m(by('background'), 'runMs'), restarts: by('background').reduce((a, x) => a + x.restarts, 0) } }; },
    depth() { return { foreground: waiting('foreground'), background: waiting('background'), running: running.size }; }
  };
}

module.exports = { createScheduler };

/* ---------------------------------------------------------------- benchmark (real model) */
if (require.main === module) {
  (async () => {
    const mind = require('../agents/sovereignmind');
    const { createRuntime } = require('../agents/shared/runtime');
    const { createOllamaProvider } = require('../agents/shared/ollama');
    const lab35 = require('../agents/m35-lab');
    const cp = require('child_process');
    const CHAT = process.env.M36_CHAT || 'qwen2.5:7b-instruct', OLLAMA = 'http://127.0.0.1:11434', NT = Number(process.env.M36_TASKS || 6);
    const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
    const rmrf = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* lingering handle */ } };
    const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
    const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
    const tasks = ['What is the supplier delivery day?', 'Who handles customer emails?', 'What is the Wi-Fi network name?', 'When is the council tax due?', 'What time does the office open?', 'Where is the spare key kept?'].slice(0, NT).map((q) => 'Check my stored notes first. ' + q);
    const notes = ['The supplier delivers on Wednesdays.', 'Customer emails are handled by Sam.', 'The Wi-Fi network is called HomeNet.', 'Council tax is due on the first of each month.', 'The office opens at 8:30.', 'The spare key is in the blue jar.'];
    const BG = { model: CHAT, messages: [{ role: 'user', content: 'Write a detailed paragraph about the history of bread making.' }], stream: false, keep_alive: '10m', options: { temperature: 0, num_predict: 120, num_ctx: 2048 } };
    const ollamaChat = async (signal) => (await fetch(OLLAMA + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(BG), signal })).json();

    async function pass(name, mode) { // mode: alone | unscheduled | wait | abort
      const home = tmp('m36s-');
      const sched = (mode === 'wait' || mode === 'abort') ? createScheduler({ preempt: mode, agingMs: 120000 }) : null;
      const base = createOllamaProvider({ baseUrl: OLLAMA, model: CHAT, numCtx: 6144, temperature: 0, retries: 0, toolCallMode: 'native' });
      const provider = sched ? sched.wrap(base, { priority: 'foreground', owner: 'sovereignmind', model: CHAT }) : base;
      const rt = await createRuntime(mind, { home, provider, config: { port: 0, capabilities: false, model: CHAT, ollamaUrl: OLLAMA, memory: { embedder: { type: 'hashing' }, namespaces: ['general'], writeNamespaces: ['general'], retrieval: 'legacy' } } });
      await rt.start();
      let stop = false, bg = 0, bgDone = [];
      try {
        lab35.createLab(rt.registry, {});
        for (const n of notes) rt.extra.memory.user.add(n, [], { namespace: 'general' });
        { const sid = rt.store.createSession('w').id; const { promise } = rt.startRun(sid, 'Check my stored notes first. What is the Wi-Fi name?'); await promise; } // warm the model
        let bgP = null;
        if (mode !== 'alone') bgP = (async () => { while (!stop) { const t0 = Date.now(); try { if (sched) await sched.submit({ priority: 'background', owner: 'indexer', model: CHAT }, (sig) => ollamaChat(sig)); else await ollamaChat(); bg++; bgDone.push(Date.now() - t0); } catch (_) { /* preempted beyond its restarts or cancelled */ } } })();
        await new Promise((r) => setTimeout(r, mode === 'alone' ? 0 : 1500)); // let the background loop get going
        const rows = [];
        for (const q of tasks) { const sid = rt.store.createSession('s').id; const t0 = Date.now(); const { promise } = rt.startRun(sid, q); await promise; rows.push({ ms: Date.now() - t0 }); }
        stop = true; if (bgP) await bgP;
        return { mode, tasks: rows.length, meanMs: Math.round(avg(rows.map((r) => r.ms))), medianMs: med(rows.map((r) => r.ms)), maxMs: Math.max(...rows.map((r) => r.ms)), backgroundCompleted: bg, backgroundMeanLatencyMs: Math.round(avg(bgDone)) || null, scheduler: sched ? sched.stats() : null, rows };
      } finally { stop = true; await rt.stop(); rmrf(home); }
    }
    const rep = { milestone: 'M3.6 scheduler prototype benchmark', startedAt: new Date().toISOString(), git: { head: cp.execSync('git rev-parse --short HEAD', { cwd: path.join(__dirname, '..') }).toString().trim() }, environment: { node: process.version, cpu: os.cpus()[0].model, cpus: os.cpus().length, totalMemMB: Math.round(os.totalmem() / 1048576) }, chatModel: CHAT, note: 'foreground = six forced-search tasks through a SovereignMind runtime; background = a loop of 120-token generations on the same server; one run per mode; this is a prototype measurement, not an acceptance result', modes: {} };
    for (const m of ['alone', 'unscheduled', 'wait', 'abort']) { rep.modes[m] = await pass('p', m); process.stdout.write(m + ': mean ' + rep.modes[m].meanMs + ' ms, background completed ' + rep.modes[m].backgroundCompleted + '\n'); fs.writeFileSync(path.join(__dirname, '..', 'docs', 'evidence', 'agents', 'm36-scheduler-benchmark.json'), JSON.stringify(rep, null, 1) + '\n'); }
    rep.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(__dirname, '..', 'docs', 'evidence', 'agents', 'm36-scheduler-benchmark.json'), JSON.stringify(rep, null, 1) + '\n');
  })().catch((e) => { console.error(e); process.exit(1); });
}

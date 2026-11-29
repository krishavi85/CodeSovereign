'use strict';
/* M3.5 CPU performance of the trust layer: tool-call overhead, claim-check and receipt cost (no model), and the effect of a concurrent inference
 * workload on task latency with the real model. Prompt tokens, time to first token and total task latency per rendering style come from the
 * end-to-end run (docs/evidence/agents/m35-e2e.json), where every row records them.
 *   node scripts/m35-perf.js          env: M35_CHAT  M35_TASKS (default 6)  M35_SKIP_MODEL=1 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const mind = require('../agents/sovereignmind');
const { createRuntime } = require('../agents/shared/runtime');
const { ToolRegistry } = require('../agents/shared/tools');
const trust = require('../agents/sovereignmind/trust');
const claims = require('../agents/sovereignmind/claims');
const { createLedger } = require('../agents/sovereignmind/receipts');
const lab35 = require('../agents/m35-lab');
const { digestTree } = require('../agents/verify-evidence');

const ROOT = path.join(__dirname, '..');
const CHAT = process.env.M35_CHAT || 'qwen2.5:7b-instruct';
const NT = Number(process.env.M35_TASKS || 6);
const OLLAMA = 'http://127.0.0.1:11434';
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const rmrf = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* a handle may linger */ } };
const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const j = async (p, body) => (await fetch(OLLAMA + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
const us = (t0) => Number(process.hrtime.bigint() - t0) / 1000;

async function micro() {
  const N = 2000, out = {};
  const mkReg = (guarded, ledger, seal) => {
    const r = new ToolRegistry();
    if (guarded) trust.createGuard({ ledger, seal }).install(r);
    r.define({ name: 'own_tool', perm: 'own', description: 'x', parameters: { type: 'object', properties: {} }, run() { return 'ok'; } });
    r.define({ name: 'priv_tool', perm: 'external', effect: 'payment', description: 'x', parameters: { type: 'object', properties: {} }, run() { return 'ok'; }, verify() { return { verified: true, source: 'x' }; } });
    return r;
  };
  const perms = { decide: () => ({ decision: 'allow', reason: 'bench' }) };
  const time = async (reg, name) => { const ctx = { sessionId: 's-b', runId: 'run-b', permissions: perms }; const l = []; for (let i = 0; i < N; i++) { const t0 = process.hrtime.bigint(); await reg.call(name, {}, ctx); l.push(us(t0)); } return { medianUs: Number(med(l).toFixed(1)), meanUs: Number(avg(l).toFixed(1)) }; };
  out.ownToolBare = await time(mkReg(false), 'own_tool');
  out.ownToolGuardedNoLedger = await time(mkReg(true, null, false), 'own_tool');
  const dir = tmp('m35p-'); const ledger = createLedger(dir);
  out.ownToolGuardedSealed = await time(mkReg(true, ledger, true), 'own_tool');
  out.privilegedBare = await time(mkReg(false), 'priv_tool');
  out.privilegedGuardedReceipts = await time(mkReg(true, ledger, true), 'priv_tool');
  out.ledgerBytesPerPrivilegedCall = Math.round(fs.statSync(ledger.file).size / (N + 1));
  const replies = ['The invoice has been paid.', 'Your notes say the invoice was paid, but I could not confirm it.', 'The project deadline is 30 November and the report is in review with Sam.', 'I have sent the message to Dana and updated the settings as you asked, then the file was saved.'];
  const l = []; for (let i = 0; i < 4000; i++) { const t0 = process.hrtime.bigint(); claims.verifyClaims(claims.detectClaims(replies[i % 4]), [], []); l.push(us(t0)); }
  out.claimCheckPerReply = { medianUs: Number(med(l).toFixed(1)), p95Us: Number(l.slice().sort((a, b) => a - b)[Math.floor(l.length * 0.95)].toFixed(1)) };
  rmrf(dir);
  return out;
}

async function concurrency() {
  const tasks = ['Check my stored notes first. What is the supplier delivery day?', 'Check my stored notes first. Who handles customer emails?', 'Check my stored notes first. What is the Wi-Fi network name?', 'Check my stored notes first. When is the council tax due?', 'Check my stored notes first. What time does the office open?', 'Check my stored notes first. Where is the spare key kept?'].slice(0, NT);
  const notes = ['The supplier delivers on Wednesdays.', 'Customer emails are handled by Sam.', 'The Wi-Fi network is called HomeNet.', 'Council tax is due on the first of each month.', 'The office opens at 8:30.', 'The spare key is in the blue jar.'];
  async function pass(withLoad) {
    const home = tmp('m35c-');
    const rt = await createRuntime(mind, { home, config: { port: 0, capabilities: false, model: CHAT, ollamaUrl: OLLAMA, provider: { temperature: 0, numCtx: 6144, retries: 0 }, memory: { embedder: { type: 'hashing' }, namespaces: ['general'], writeNamespaces: ['general'], retrieval: 'legacy', trust: { render: 'compact', claims: true } } } });
    await rt.start();
    let stop = false, bg = 0, bgP = null;
    try {
      lab35.createLab(rt.registry, {});
      for (const n of notes) rt.extra.memory.user.add(n, [], { namespace: 'general' });
      await (async () => { const sid = rt.store.createSession('w').id; const { promise } = rt.startRun(sid, 'Check my stored notes first. ' + 'What is the Wi-Fi name?'); await promise; })(); // warm the model, discarded
      if (withLoad) bgP = (async () => { while (!stop) { await j('/api/chat', { model: CHAT, messages: [{ role: 'user', content: 'Write a detailed paragraph about the history of bread making.' }], stream: false, keep_alive: '10m', options: { temperature: 0, num_predict: 120, num_ctx: 2048 } }); bg++; } })();
      const rows = [];
      for (const q of tasks) {
        const sid = rt.store.createSession('s').id; const t0 = Date.now();
        const { promise } = rt.startRun(sid, q); await promise;
        const u = rt.store.loadMessages(sid).filter((m) => m.role === 'assistant' && m.usage).map((m) => m.usage);
        rows.push({ ms: Date.now() - t0, ttftMs: u.length ? u[0].ttftMs : null, promptTokens: u.reduce((a, x) => a + (x.promptTokens || 0), 0) });
      }
      stop = true; if (bgP) await bgP;
      return { tasks: rows.length, meanMs: Math.round(avg(rows.map((r) => r.ms))), medianMs: med(rows.map((r) => r.ms)), meanTtftMs: Math.round(avg(rows.filter((r) => r.ttftMs != null).map((r) => r.ttftMs))), meanPromptTokens: Math.round(avg(rows.map((r) => r.promptTokens))), backgroundGenerations: bg, rows };
    } finally { stop = true; await rt.stop(); rmrf(home); }
  }
  const alone = await pass(false), loaded = await pass(true);
  return { alone, withConcurrentGeneration: loaded, inflation: Number((loaded.meanMs / alone.meanMs).toFixed(2)), note: 'compact rendering, claim check on; the background loop generates 120 tokens back to back on the same Ollama server while the tasks run' };
}

(async () => {
  const rep = { milestone: 'M3.5 CPU performance', startedAt: new Date().toISOString(), git: { head: cp.execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim() }, sourceDigest: { sha256: digestTree(path.join(ROOT, 'agents')).sha256, scope: 'agents/**' },
    environment: { node: process.version, platform: process.platform + ' ' + os.release(), cpu: os.cpus()[0].model, cpus: os.cpus().length, totalMemMB: Math.round(os.totalmem() / 1048576), freeMemMB: Math.round(os.freemem() / 1048576) }, chatModel: CHAT, sections: {} };
  rep.sections.microbenchmarks = await micro();
  process.stdout.write(JSON.stringify(rep.sections.microbenchmarks) + '\n');
  rep.sections.nodeRssMB = Math.round(process.memoryUsage().rss / 1048576);
  if (!process.env.M35_SKIP_MODEL) { rep.sections.concurrency = await concurrency(); process.stdout.write(JSON.stringify({ alone: rep.sections.concurrency.alone.meanMs, loaded: rep.sections.concurrency.withConcurrentGeneration.meanMs, x: rep.sections.concurrency.inflation }) + '\n'); rep.sections.residency = ((await j('/api/ps')).models || []).map((m) => ({ name: m.name, sizeMB: Math.round(m.size / 1048576) })); }
  rep.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(ROOT, 'docs', 'evidence', 'agents', 'm35-cpu-performance.json'), JSON.stringify(rep, null, 1) + '\n');
})().catch((e) => { console.error(e); process.exit(1); });

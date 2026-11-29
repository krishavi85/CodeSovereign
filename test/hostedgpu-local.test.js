'use strict';
const fs = require('fs');
const { setup, code, fail } = require('./hostedgpu-common');

const DIGEST = '56671c2ab938';
function fakeOllama(over) {
  const o = Object.assign({ models: [{ name: 'qwen3.5:9b', digest: DIGEST + 'f'.repeat(52) }], chats: [], unloaded: [], hang: false, boomAt: null, evalCount: 5 }, over || {});
  return {
    isTestDouble: true, state: o,
    tags: async () => o.models,
    ps: async () => [],
    chat: (req, io) => {
      o.chats.push(req);
      const n = o.chats.length;
      if (o.boomAt === n) return Promise.reject(fail('OLLAMA_MODEL_ERROR'));
      if (o.hang && n > 1) return new Promise((_res, rej) => io.signal.addEventListener('abort', () => rej(fail('CANCELLED')), { once: true }));
      return Promise.resolve({ content: 'local answer ' + n, evalCount: o.evalCount, totalMs: 1500 });
    },
    unload: async (m) => { o.unloaded.push(m); return true; }
  };
}
function fakeLeases(refuse) {
  const log = [];
  return { log, acquire: async (r) => { log.push(['acquire', r.kind, r.modelKey, r.estMb]); if (refuse) { const e = fail(refuse); e.message = 'only 3000 MB is free'; throw e; } return { leaseId: 'lease_1' }; }, release: (id) => log.push(['release', id]) };
}
function make(ollamaOver, leaseRefuse, extra) {
  const ollama = fakeOllama(ollamaOver); const leases = fakeLeases(leaseRefuse);
  const s = setup(Object.assign({ deps: { ollama, getLeases: () => leases } }, extra || {}));
  return Object.assign(s, { ollama, leases });
}
const run = async (s, id) => { const r = await s.gpu.runLocal(id); await s.gpu.internal.waitLocal(); return r.jobId; };

module.exports = async (t) => {
  const a = make({ evalCount: 64 });
  const id = await a.prepare();
  const ran = await run(a, id);
  const job = a.gpu.job(ran).job;
  t.deepEqual('hosted-gpu local: runs the prepared job here', [ran, job.state, job.target, job.testDouble, job.partial], [id, 'COMPLETED', 'local', true, false]);
  const res = a.gpu.results(ran).results;
  t.deepEqual('hosted-gpu local: warm-up excluded, answers in order', [a.ollama.state.chats.length, res.answers.map((x) => x.text), res.gpus], [3, ['local answer 2', 'local answer 3'], []]);
  t.deepEqual('hosted-gpu local: settings match the upload', [a.ollama.state.chats[1].options, a.ollama.state.chats[1].think, a.ollama.state.chats[1].messages[0].content], [{ temperature: 0, seed: 7, num_ctx: 8192, num_predict: 64 }, false, a.prompts[0]]);
  t.ok('hosted-gpu local: answers at the limit are marked cut off', res.answers.every((x) => x.cutOff === true && x.seconds === 1.5));
  t.deepEqual('hosted-gpu local: lease taken, model unloaded, lease released', [a.leases.log, a.ollama.state.unloaded], [[['acquire', 'inference', 'qwen3.5:9b', 7000], ['release', 'lease_1']], ['qwen3.5:9b']]);
  t.deepEqual('hosted-gpu local: no CLI call and no approval', [a.cli.calls.length, a.dialogs.length], [0, 0]);

  // running a finished job again makes a copy with the same prompts and settings
  const copy = await run(a, id);
  const c = a.gpu.job(copy).job;
  t.ok('hosted-gpu local: a finished job is copied, not reused', copy !== id && c.state === 'COMPLETED' && a.gpu.job(id).job.state === 'COMPLETED');
  t.deepEqual('hosted-gpu local: same prompts and settings', [c.prompts, c.model, c.maxOutputTokens, c.minutes, c.sourceName], [job.prompts, job.model, job.maxOutputTokens, job.minutes, job.sourceName]);
  a.done();

  for (const [label, over, lease, expected] of [
    ['missing model', { models: [] }, null, 'MODEL_NOT_INSTALLED'],
    ['wrong digest', { models: [{ name: 'qwen3.5:9b', digest: '0'.repeat(64) }] }, null, 'MISMATCH'],
    ['not enough memory', {}, 'BLOCKED_RESOURCE', 'BLOCKED_RESOURCE']
  ]) {
    const s = make(over, lease); const j = await s.prepare(); await run(s, j);
    t.deepEqual('hosted-gpu local: ' + label, [s.gpu.job(j).job.state, s.gpu.job(j).job.error.split(':')[0], s.ollama.state.chats.length], ['FAILED', expected, 0]);
    if (lease) t.match('hosted-gpu local: the lease reason is kept', s.gpu.job(j).job.error, /3000 MB/);
    else t.equal('hosted-gpu local: the lease is released after ' + label, s.leases.log.filter((l) => l[0] === 'release').length, s.leases.log.filter((l) => l[0] === 'acquire').length);
    s.done();
  }
  const boom = make({ boomAt: 3 }); const bj = await boom.prepare(); await run(boom, bj);
  t.deepEqual('hosted-gpu local: an error keeps earlier answers', [boom.gpu.job(bj).job.state, boom.gpu.job(bj).job.partial, boom.gpu.results(bj).results.answers.length, boom.leases.log.slice(-1)[0][0]], ['FAILED', true, 1, 'release']);
  boom.done();

  const h = make({ hang: true }); const hj = await h.prepare();
  await h.gpu.runLocal(hj);
  await new Promise((r) => setTimeout(r, 20));
  t.equal('hosted-gpu local: running', h.gpu.job(hj).job.state, 'RUNNING');
  const other = await h.prepare();
  t.equal('hosted-gpu local: one local run at a time', await code(() => h.gpu.runLocal(other)), 'JOB_ACTIVE');
  h.gpu.cancelLocal(hj); await h.gpu.internal.waitLocal();
  t.deepEqual('hosted-gpu local: cancelled', [h.gpu.job(hj).job.state, h.leases.log.slice(-1)[0][0]], ['DISCARDED', 'release']);
  t.equal('hosted-gpu local: cancel only a running local job', await code(async () => h.gpu.cancelLocal(hj)), 'ILLEGAL_STATE');
  await h.gpu.runLocal(other);
  h.gpu.setEnabled(false); await h.gpu.internal.waitLocal();
  h.gpu.setEnabled(true);
  t.equal('hosted-gpu local: switching the feature off stops a local run', h.gpu.job(other).job.state, 'DISCARDED');
  h.done();

  const k = make(); const kj = await k.prepare();
  k.gpu.internal.store().transition(kj, 'RUNNING', { target: 'local' });
  k.gpu.internal.close();
  const next = setup({ root: k.root, flag: k.flag, keep: true, deps: { ollama: fakeOllama(), getLeases: () => fakeLeases() } });
  t.deepEqual('hosted-gpu local: left running by a crash is marked interrupted', [next.gpu.job(kj).job.state, next.gpu.job(kj).job.error], ['FAILED', 'INTERRUPTED']);
  next.done(); k.done();
};

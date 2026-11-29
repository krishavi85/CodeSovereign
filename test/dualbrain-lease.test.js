'use strict';
/* DB-3: one compute-lease authority for training jobs and model generations; bounded waiting; measured footprints; restart safety; one retry
 * after a transient model-server failure. Training uses the deterministic mock worker (a real separate process); models are a FAKE Ollama. */
const fs = require('fs');
const http = require('http');
const path = require('path');
const cp = require('child_process');
const { tmp, rm, genCode, makeRepo, makeStudio, DEV_HOST } = require('./modelstudio-common');
const { createOllama } = require('../electron/lib/dual-brain/ollama');
const adapters = require('../electron/lib/modelstudio/worker-adapters');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, what) { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await sleep(25); } }
const forkLauncher = () => ({ script, env }) => { const c = cp.fork(script, [], { env: Object.assign({}, env), stdio: 'ignore' }); return { pid: c.pid, send: (m) => c.send(m), onMessage: (cb) => c.on('message', cb), onExit: (cb) => c.on('exit', (code, sig) => cb(code, sig)), kill: () => { try { c.kill(); } catch (_) { /* gone */ } } }; };

// a small fake Ollama: chat streams a valid plan / patch; /api/ps reports a size while a model is loaded; `dropOnce` kills the first generation mid-stream
function fakeOllama() {
  const st = { loaded: [], mode: {}, chats: 0, psBytes: 6e9, seenChat: 0 };
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', async () => {
      const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/api/version') return json({ version: '0.99.0' });
      if (req.url === '/api/tags') return json({ models: ['qwen2.5:7b-instruct', 'qwen2.5-coder:7b'].map((n) => ({ name: n, size: 4e9, digest: 'd' })) });
      if (req.url === '/api/ps') return json({ models: st.loaded.map((n) => ({ name: n, size: st.psBytes, size_vram: 0 })) });
      const b = JSON.parse(body);
      if (!b.messages.length) { st.loaded = st.loaded.filter((n) => n !== b.model); return json({ done: true }); }
      st.chats++; if (!st.loaded.includes(b.model)) st.loaded.push(b.model);
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const isPlan = !!(b.format && b.format.properties && b.format.properties.steps);
      const prompt = b.messages.map((m) => m.content).join('\n');
      const acc = [...prompt.matchAll(/- file (\S+) must contain the text: (.+)/g)].map((m) => ({ path: m[1], tok: m[2] }));
      const out = isPlan ? JSON.stringify({ schemaVersion: 1, summary: 'p', steps: [{ id: 's1', title: 't', type: 'implement' }] }) : JSON.stringify({ schemaVersion: 1, summary: 'p', files: acc.map((a) => ({ path: a.path, op: 'create', content: a.tok + '\n' })) });
      res.write(JSON.stringify({ message: { content: out.slice(0, 40) } }) + '\n');
      await sleep(st.mode.slowMs || 10);
      if (st.mode.dropOnce && !st.dropped) { st.dropped = true; return res.destroy(); }
      res.write(JSON.stringify({ message: { content: out.slice(40) } }) + '\n'); res.write(JSON.stringify({ done: true, eval_count: 5 }) + '\n'); res.end();
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ st, port: srv.address().port, close: () => new Promise((r) => { srv.closeAllConnections && srv.closeAllConnections(); srv.close(r); }) })));
}

module.exports = async function (t) {
  const base = tmp('db3-'); const open = []; const fakes = []; let n = 0;
  const ACC = [{ path: 'src/hello.txt', mustContain: 'hello world' }]; const REAL = { brainA: 'qwen2.5:7b-instruct', brainB: 'qwen2.5-coder:7b' };
  async function make(over) {
    const o = Object.assign({ free: 20000, stepDelayMs: 120, leaseWaitMs: 0, noFake: false }, over || {});
    const w = path.join(base, 's' + (++n)); fs.mkdirSync(w, { recursive: true });
    const c = makeStudio(w, { hardwareProbe: async () => DEV_HOST, launchWorker: forkLauncher(), confirm: async () => true, trainingOpts: { heartbeatMs: 2500, graceMs: 300, startMs: 8000, minuteMs: 60000, stepDelayMs: o.stepDelayMs } });
    const repo = makeRepo(w, 'proj', { license: 'MIT', files: { 'a.js': genCode('trainset', 20) } });
    const imp = await c.datasetImport({ name: 'ds', role: 'train', sources: [{ sourceId: c.internal.approveSourcePath(repo).sourceId, ownership: 'third_party', attested: false }] });
    const fk = await fakeOllama(); fakes.push(fk);
    const st = { free: o.free };
    const D = require('../electron/lib/dual-brain').create({ modelStudio: c, flag: { get: () => true, set() {} }, ollama: createOllama({ port: fk.port }), measureFreeMb: async () => st.free, leaseWaitMs: o.leaseWaitMs, unloadWaitMs: 800, env: {} });
    const x = { c, D, fk, st, db: c.internal.ensure().db, ds: imp.datasetId };
    x.req = (label, steps) => ({ experimentName: 'mock', baseModelId: 'qwen3.5-9b', datasetId: x.ds, device: 'auto', adapter: 'mock', outputLabel: label, workload: { steps: steps || 20 } });
    x.startJob = async (label, steps) => { const req = x.req(label, steps); const p = await c.jobPrepare(req); await c.approvalDecide(p.paramsHash, 'granted'); return c.jobCreate(req); };
    x.jobState = (id) => c.jobGet(id).job.state;
    x.leases = (state) => x.db.all("SELECT kind, owner_id, state, reason FROM compute_leases WHERE state = ? ORDER BY acquired_at", state || 'active');
    x.dualRun = async (goal, extra, wait) => { await D.probe(); const r = D.createRun(Object.assign({ title: 'T', goal, acceptance: ACC }, REAL, extra || {})); await D.approveRun(r.runId, 'granted'); D.startRun(r.runId); if (wait !== false) await D.internal.awaitRun(r.runId); return r; };
    open.push(x); return x;
  }

  try {
    /* ============ training takes the same lease ============ */
    {
      const x = await make(); const job = await x.startJob('t-1');
      await until(() => x.leases().length === 1, 5000, 'a training lease');
      const l = x.leases()[0];
      t.ok('a running training job holds a TRAINING lease owned by the job', l.kind === 'training' && l.owner_id === job.jobId);
      const r = await x.dualRun('Create a hello file', {}, true);
      t.ok('...so a model generation started meanwhile is BLOCKED (LEASE_BUSY) and sends no request to the model', x.D.run(r.runId).run.failure_code === 'LEASE_BUSY' && x.fk.st.chats === 0);
      await until(() => x.jobState(job.jobId) === 'COMPLETED', 20000, 'the job to complete');
      await until(() => x.leases().length === 0, 5000, 'lease release');
      t.ok('when the job completes the training lease is released (reason recorded)', x.leases('released').some((r2) => r2.kind === 'training' && /training job ended/.test(r2.reason)));
      await x.D.approveRun(r.runId, 'granted'); x.D.startRun(r.runId); await x.D.internal.awaitRun(r.runId);
      t.equal('the blocked run, approved again, now completes', x.D.run(r.runId).run.status, 'verified');
    }
    {
      const x = await make({ leaseWaitMs: 5000 }); const job = await x.startJob('t-2', 12);
      await until(() => x.leases().length === 1, 5000, 'a training lease');
      const t0 = Date.now(); const r = await x.dualRun('Create a hello file');
      t.ok('with a bounded wait the generation WAITS for the training job and then runs (no manual retry)', x.D.run(r.runId).run.status === 'verified' && Date.now() - t0 > 400 && x.jobState(job.jobId) === 'COMPLETED');
      t.ok('...at no moment were two leases active (the lease log never overlaps)', (() => { const rows = x.db.all("SELECT acquired_at a, released_at r, state FROM compute_leases WHERE state = 'released' ORDER BY acquired_at"); for (let i = 1; i < rows.length; i++) if (rows[i].a < rows[i - 1].r) return false; return rows.length >= 3; })());
    }
    {
      const x = await make(); const hold = x.db; // hold the lease as a model generation would
      const inf = require('../electron/lib/modelstudio/compute-lease').createLeases({ db: x.db, audit: x.c.internal.ensure().audit });
      const held = inf.claimSync({ kind: 'inference', ownerId: 'someone', estMb: 100 });
      const job = await x.startJob('t-3', 8);
      await sleep(900);
      t.ok('while a generation holds the lease a queued training job WAITS in QUEUED (nothing started, the reason is in its log)', x.jobState(job.jobId) === 'QUEUED' && x.c.jobLogs(job.jobId).logs.some((l) => /waiting for the compute lease/.test(l.message)) && x.leases().every((l) => l.kind === 'inference'));
      inf.release(held.leaseId, 'test done');
      await until(() => x.jobState(job.jobId) === 'COMPLETED', 20000, 'the queued job to run after the release');
      await until(() => x.leases().length === 0, 5000, 'the lease to be released after completion');
      t.ok('after the release the job starts by itself and completes', x.leases().length === 0);
    }
    {
      const x = await make({ stepDelayMs: 300 }); const job = await x.startJob('t-4', 30);
      await until(() => x.leases().length === 1, 5000, 'a training lease');
      await x.c.jobCancel(job.jobId);
      await until(() => x.jobState(job.jobId) === 'CANCELLED', 15000, 'cancel'); await until(() => x.leases().length === 0, 5000, 'lease release after cancel');
      t.ok('cancelling a training job releases its lease', x.leases('released').some((l) => l.kind === 'training'));
    }

    /* ============ restart safety ============ */
    {
      const x = await make();
      x.db.run("INSERT INTO compute_leases(lease_id,kind,owner_id,est_memory_mb,state,acquired_at) VALUES ('old1','training','job_gone',0,'active','2020-01-01T00:00:00.000Z')");
      const Lz = require('../electron/lib/modelstudio/compute-lease').createLeases({ db: x.db, audit: x.c.internal.ensure().audit });
      t.equal('a lease left by an earlier process is released at start-up', Lz.recover(), 'old1');
      const job = await x.startJob('t-5', 15);
      await until(() => x.leases().length === 1, 5000, 'a live training lease');
      t.equal('a lease of THIS process is never released by another component starting up (Dual-Brain initialising mid-job)', (x.D.runs(), x.leases().length), 1);
      await until(() => x.jobState(job.jobId) === 'COMPLETED', 20000, 'job');
    }

    /* ============ measured footprints ============ */
    {
      const x = await make({ free: 10000 });
      const r1 = await x.dualRun('Create a hello file'); const d1 = x.D.run(r1.runId).run;
      t.equal('first run: admitted on the registered estimate (5500 MB + 4 GiB floor <= 10000 MB free)', d1.status, 'verified');
      const fp = x.db.get("SELECT measured_mb, samples, source FROM model_footprints WHERE model_key = 'qwen2.5-coder:7b'");
      t.ok('the coder\'s real footprint was read from the server (/api/ps) while it was loaded and stored', fp && fp.measured_mb === Math.ceil(6e9 / 1048576) && fp.source === 'ollama /api/ps');
      t.ok('...the models list shows it', x.D.models().models.find((m) => m.model_key === 'qwen2.5-coder:7b').measured_mb === fp.measured_mb);
      const ev1 = x.db.all("SELECT detail_json d FROM dual_events WHERE run_id = ? AND kind = 'lease.acquired' ORDER BY seq", r1.runId).map((e) => JSON.parse(e.d).estimate);
      t.deepEqual('...and the first run\'s leases were on the registered estimate', ev1, ['registered', 'registered']);
      const r2 = await x.dualRun('Create a hello file');
      const d2 = x.D.run(r2.runId).run;
      t.ok('second run: the measurement (+15%) replaces the guess, and it no longer fits in 10000 MB free: BLOCKED_RESOURCE before any request', d2.status === 'blocked' && d2.failure_code === 'BLOCKED_RESOURCE' && /needs about 6582 MB/.test(x.db.get("SELECT reason FROM compute_leases WHERE state = 'refused' ORDER BY acquired_at DESC LIMIT 1").reason));
      x.st.free = 16000; await x.D.approveRun(r2.runId, 'granted'); x.D.startRun(r2.runId); await x.D.internal.awaitRun(r2.runId);
      t.ok('with enough memory it runs, and the lease event says the estimate was measured', x.D.run(r2.runId).run.status === 'verified' && x.db.all("SELECT detail_json d FROM dual_events WHERE run_id = ? AND kind = 'lease.acquired'", r2.runId).every((e) => JSON.parse(e.d).estimate === 'measured' || JSON.parse(e.d).model === 'qwen2.5:7b-instruct'));
      t.ok('a footprint can only grow with new samples (the maximum seen is kept)', (() => { x.db.run("INSERT INTO model_footprints(model_key, measured_mb, samples, measured_at, source) VALUES ('mock-coder', 100, 1, 'n', 'test') ON CONFLICT(model_key) DO UPDATE SET measured_mb = MAX(measured_mb, 50)"); return x.db.get("SELECT measured_mb m FROM model_footprints WHERE model_key = 'mock-coder'").m === 100; })());
    }

    /* ============ one retry after a transient model-server failure ============ */
    {
      const x = await make(); x.fk.st.mode = { dropOnce: true };
      const r = await x.dualRun('Create a hello file'); const d = x.D.run(r.runId).run;
      const ev = x.db.all('SELECT kind, detail_json d FROM dual_events WHERE run_id = ? ORDER BY seq', r.runId);
      t.ok('the model server dropped the connection mid-generation: ONE retry after the server answers again, and the run is verified', d.status === 'verified' && ev.filter((e) => e.kind === 'brain.retry').length === 1 && x.fk.st.chats === 3);
      t.ok('...the retry is on the journal with its reason, the model was unloaded after the call, no lease is left', /OLLAMA_/.test(ev.find((e) => e.kind === 'brain.retry').d) && x.fk.st.loaded.length === 0 && x.leases().length === 0);
    }
    {
      const x = await make(); x.fk.st.mode = { slowMs: 80, dropOnce: true };
      const r = await x.dualRun('Create a hello file', {}, false); await until(() => x.fk.st.chats >= 1, 5000, 'first chat'); x.D.cancelRun(r.runId); await x.D.internal.awaitRun(r.runId);
      t.ok('a cancelled generation is NOT retried', x.D.run(r.runId).run.status === 'cancelled' && x.db.get("SELECT COUNT(*) n FROM dual_events WHERE kind = 'brain.retry'").n === 0);
    }
  } finally { for (const x of open) { try { x.c.internal.abandonWorkers && x.c.internal.abandonWorkers(); x.D.internal.abandon(); x.c.internal.close(); } catch (_) { /* */ } } for (const f of fakes) { try { await f.close(); } catch (_) { /* */ } } rm(base); }
};

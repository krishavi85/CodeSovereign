'use strict';
/* DB-5.6 (C2): the native agent's model requests take the shared compute lease. Real registry, real compute-lease module, no model server. */
const fs = require('fs');
const path = require('path');
const { tmp, rm, makeStudio } = require('./modelstudio-common');
const { createNativeLease, OWNER } = require('../electron/lib/modelstudio/native-lease');
const { createLeases } = require('../electron/lib/modelstudio/compute-lease');
const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHAT = { url: 'http://127.0.0.1:11434/api/chat', method: 'POST' };

module.exports = async function (t) {
  const base = tmp('native-lease-'); const open = [];
  try {
    function make(over) {
      const dir = path.join(base, 'h' + open.length); fs.mkdirSync(dir, { recursive: true });
      const ms = makeStudio(dir, { confirm: async () => true }); const b = ms.internal.ensure(); open.push(ms);
      const leases = createLeases({ db: b.db, audit: b.audit, measureFreeMb: async () => 20000, foreignModels: async () => [] });
      let opened = 0; let on = true;
      const nl = createNativeLease(Object.assign({ enabled: () => on, getLeases: () => { opened++; return leases; }, waitMs: 400, pollMs: 20 }, over || {}));
      return { ms, b, leases, nl, opened: () => opened, setOn: (v) => { on = v; } };
    }
    const active = (x) => x.b.db.all("SELECT kind, owner_id FROM compute_leases WHERE state = 'active'");

    /* ---------------- which requests are leased ---------------- */
    {
      const x = make();
      const yes = ['http://127.0.0.1:11434/api/chat', 'http://localhost:11434/api/generate', 'http://127.0.0.1:11434/api/embeddings', 'http://127.0.0.1:11434/v1/chat/completions', 'http://127.0.0.1:1234/v1/chat/completions', 'http://127.0.0.1:8080/v1/completions', 'http://[::1]:11434/api/chat'];
      const no = [['GET', 'http://127.0.0.1:11434/api/tags'], ['GET', 'http://127.0.0.1:11434/api/version'], ['GET', 'http://127.0.0.1:11434/api/ps'], ['GET', 'http://127.0.0.1:1234/v1/models'], ['POST', 'http://127.0.0.1:11434/api/pull'], ['POST', 'http://127.0.0.1:11434/api/delete'], ['POST', 'http://127.0.0.1:20128/v1/chat/completions'], ['POST', 'https://api.openai.com/v1/chat/completions'], ['POST', 'http://192.168.1.5:11434/api/chat'], ['POST', 'not a url']];
      t.ok('inference calls to a local model runtime are leased', yes.every((u) => x.nl.applies({ url: u, method: 'POST' })));
      t.ok('everything else passes straight through: listing/probing, pull/delete, the OmniRoute gateway, cloud providers, other machines, GET', no.every(([m, u]) => !x.nl.applies({ url: u, method: m })));
      t.ok('the method defaults to GET (not leased) and is case-insensitive for POST', !x.nl.applies({ url: yes[0] }) && x.nl.applies({ url: yes[0], method: 'post' }));
    }
    /* ---------------- flags off: nothing is touched ---------------- */
    {
      const x = make(); x.setOn(false); let ran = 0;
      const r = await x.nl.run(CHAT, async () => { ran++; return { ok: true, body: 'hi' }; });
      t.ok('with Dual-Brain and Model Studio off the request runs untouched: the registry is never opened and no lease exists', r.ok && ran === 1 && x.opened() === 0 && active(x).length === 0 && x.nl.stats.passedThrough === 1);
    }
    /* ---------------- the lease is held for the request, on every exit path ---------------- */
    {
      const x = make(); let during = null;
      const r = await x.nl.run(CHAT, async () => { during = active(x); return { ok: true }; });
      t.ok('a leased request holds ONE active inference lease owned by the native agent for its whole duration, and it is gone afterwards', r.ok && during.length === 1 && during[0].owner_id === OWNER && during[0].kind === 'inference' && active(x).length === 0 && !x.nl.holding());
      let threw = null; try { await x.nl.run(CHAT, async () => { throw new Error('boom'); }); } catch (e) { threw = e.message; }
      t.ok('a request that throws still releases the lease', threw === 'boom' && active(x).length === 0 && x.nl.count() === 0);
      const rr = await x.nl.run(CHAT, async () => ({ ok: false, error: 'timeout' }));
      t.ok('a request that returns an error result releases it too', rr.ok === false && active(x).length === 0);
      const audit = x.b.db.all("SELECT action FROM audit_events WHERE action LIKE 'compute.lease.%'").map((e) => e.action);
      t.ok('acquisition and release are audited by the shared lease module (hash-chained)', audit.filter((a) => a === 'compute.lease.acquired').length === 3 && audit.filter((a) => a === 'compute.lease.released').length === 3 && x.b.audit.verify().ok);
    }
    /* ---------------- several native requests share one lease ---------------- */
    {
      const x = make(); let gateA; const a = new Promise((r) => (gateA = r)); let seen = [];
      const p1 = x.nl.run(CHAT, async () => { await a; return { ok: true, n: 1 }; });
      await sleep(30);
      const p2 = x.nl.run({ url: 'http://127.0.0.1:11434/api/embeddings', method: 'POST' }, async () => { seen = active(x); return { ok: true, n: 2 }; });
      const r2 = await p2;
      t.ok('a second native request while one is running shares the lease (still exactly one active lease), and the first one still holds it after the second ends', r2.ok && seen.length === 1 && active(x).length === 1 && x.nl.count() === 1);
      gateA(); const r1 = await p1;
      t.ok('the lease is released only when the LAST native request ends', r1.ok && active(x).length === 0 && x.nl.count() === 0);
    }
    /* ---------------- exclusivity against Dual-Brain and training ---------------- */
    {
      const x = make(); let gate; const g = new Promise((r) => (gate = r));
      const p = x.nl.run(CHAT, async () => { await g; return { ok: true }; });
      await sleep(30);
      let dbErr = null; try { await x.leases.acquire({ kind: 'inference', ownerId: 'drun_0123456789abcdef', modelKey: 'qwen3.5:9b', estMb: 7000, waitMs: 0 }); } catch (e) { dbErr = e.code; }
      let trErr = null; try { x.leases.claimSync({ kind: 'training', ownerId: 'job_0123456789abcdef', estMb: 0 }); } catch (e) { trErr = e.code; }
      t.ok('while the native agent is generating, a Dual-Brain generation is refused (LEASE_BUSY) and a training job cannot start', dbErr === 'LEASE_BUSY' && trErr === 'LEASE_BUSY');
      // a Dual-Brain generation that is allowed to wait gets the lease right after the native request ends
      const waiting = x.leases.acquire({ kind: 'inference', ownerId: 'drun_1123456789abcdef', modelKey: 'qwen3.5:9b', estMb: 7000, waitMs: 3000 });
      await sleep(60); gate(); const got = await waiting; await p;
      t.ok('...and one that waits is admitted as soon as the native request is done (no deadlock, no lost lease)', !!got.leaseId && active(x).length === 1 && active(x)[0].owner_id === 'drun_1123456789abcdef');
      x.leases.release(got.leaseId, 'done');
    }
    {
      const x = make(); const held = x.leases.claimSync({ kind: 'inference', ownerId: 'drun_2123456789abcdef', estMb: 0 }); let ran = 0;
      const r = await x.nl.run(CHAT, async () => { ran++; return { ok: true }; });
      t.ok('while Dual-Brain (or a training job) holds the lease, a native request waits a bounded time and then gets a plain error, never a hang and never a silent run', r.ok === false && r.code === 'LEASE_BUSY' && /Dual-Brain or training/.test(r.error) && ran === 0 && x.nl.stats.refused === 1 && x.nl.count() === 0);
      const later = x.nl.run(CHAT, async () => ({ ok: true, n: 'later' }));
      await sleep(40); x.leases.release(held.leaseId, 'done');
      const r2 = await later;
      t.ok('if the other job finishes while the native request is waiting, it runs by itself afterwards', r2.ok === true && r2.n === 'later' && active(x).length === 0);
    }
    /* ---------------- Stop while waiting ---------------- */
    {
      const x = make({ waitMs: 5000 }); const held = x.leases.claimSync({ kind: 'inference', ownerId: 'drun_3123456789abcdef', estMb: 0 });
      let stopped = false; let ran = 0; const t0 = Date.now();
      const p = x.nl.run(CHAT, async () => { ran++; return { ok: true }; }, { cancelled: () => stopped });
      await sleep(60); stopped = true; const r = await p;
      t.ok('pressing Stop while a request waits for the lease cancels the wait at once (aborted result, the request is never sent)', r.ok === false && r.error === 'aborted' && ran === 0 && Date.now() - t0 < 1500 && x.nl.count() === 0);
      x.leases.release(held.leaseId, 'done');
    }
    /* ---------------- a lease error never blocks with an obscure failure ---------------- */
    {
      const x = make({ getLeases: () => ({ claimSync: () => { const e = new Error('registry closed'); e.code = 'SQLITE'; throw e; }, release() {} }) });
      const r = await x.nl.run(CHAT, async () => ({ ok: true }));
      t.ok('an unexpected lease failure is reported as a plain error result (the request is not sent)', r.ok === false && r.code === 'LEASE_ERROR' && /registry closed/.test(r.error));
    }

    /* ---------------- wiring and "no new privilege" ---------------- */
    const main = fs.readFileSync(path.join(ROOT, 'electron/main.js'), 'utf8');
    const src = fs.readFileSync(path.join(ROOT, 'electron/lib/modelstudio/native-lease.js'), 'utf8');
    t.ok('both main-process model handlers (ai:stream, ai:request) send their request through nativeLease.run', /ipcMain\.handle\('ai:stream'[\s\S]*?nativeLease\.run\([\s\S]*?aihost\.request\(/.test(main) && /ipcMain\.handle\('ai:request'[\s\S]*?nativeLease\.run\([\s\S]*?aihost\.request\(/.test(main));
    t.ok('the broker is created once, after Dual-Brain, enabled only while Dual-Brain or Model Studio is on, over the shared registry and the shared lease module', main.indexOf('createNativeLease') > main.indexOf("require('./lib/dual-brain').create(") && /enabled: \(\) => store\.get\('dualBrainEnabled'\) === true \|\| store\.get\('modelStudioEnabled'\) === true/.test(main) && /compute-lease'\)\.createLeases\(\{ db: b\.db, audit: b\.audit \}\)/.test(main));
    t.ok('every main-process route that can reach a local model runtime is wrapped: ai:request, ai:stream AND net:fetch (the generic fetch also allows loopback); there is no other aihost.request or net.fetchUrl call site', (main.match(/aihost\.request\(/g) || []).length === 2 && (main.match(/net\.fetchUrl\(/g) || []).length === 1 && /nativeLease\.run\([^\n]*\n?[^\n]*net\.fetchUrl\(/.test(main));
    t.ok('no new IPC channel and no new bridge method: the preload has nothing about leases', !/lease/i.test(fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8')));
    t.ok('the module has no file, process or network access of its own and no way to unload or swap a model', !/require\('(fs|http|https|net|child_process)'\)/.test(src) && !/unload|keep_alive|\/api\/(pull|delete|ps)/.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')));
  } finally { for (const m of open) { try { m.internal.close(); } catch (_) { /* */ } } rm(base); }
};

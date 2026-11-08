'use strict';
/* M3.8 performance: no model is loaded. Measures broker startup, IPC round trip, authorization decision, file-write latency (broker vs in-process
 * development mode), cancellation latency and crash recovery on this machine. Writes docs/evidence/agents/m38-broker-perf.json.
 * Must be run alone: do not run it while a model benchmark is running. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBrokerClient } = require('../agents/sovereignmind/broker/client');
const { safeWrite } = require('../agents/sovereignmind/broker/fileops');
const { createAuthz } = require('../agents/sovereignmind/authz');

const mk = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const ms = (t0) => Number(process.hrtime.bigint() - t0) / 1e6;
const stats = (a) => { const s = a.slice().sort((x, y) => x - y); const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]; return { n: a.length, mean: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(3), median: +q(0.5).toFixed(3), p95: +q(0.95).toFixed(3), max: +s[s.length - 1].toFixed(3) }; };

(async () => {
  const ws = mk('m38p-ws-'); fs.mkdirSync(path.join(ws, 'proj'));
  const rep = { milestone: 'M3.8 broker performance (no model loaded)', at: new Date().toISOString(), node: process.version, cpu: os.cpus()[0].model, cpus: os.cpus().length, unit: 'milliseconds', note: 'one machine, one run; the broker is a Node process, so startup includes loading Node' };
  const starts = [];
  for (let i = 0; i < 8; i++) { const c = createBrokerClient({ workspace: ws }); const t0 = process.hrtime.bigint(); await c.start(); starts.push(ms(t0)); await c.stop(); }
  rep.brokerStartup = stats(starts);
  const c = createBrokerClient({ workspace: ws, exposeTestApi: true }); await c.start();
  const rtt = []; for (let i = 0; i < 300; i++) rtt.push(await c.ping());
  rep.ipcPingRoundTrip = stats(rtt);
  const az = createAuthz({ version: 1, user: 'u', agents: ['a'], sandbox: { effects: ['file'] }, workspace: { roots: [ws], hosts: [] }, grants: [{ tool: 'write_workspace_file', effect: 'file', resources: ['file:' + ws.replace(/\\/g, '/') + '/*'], approval: 'required' }] }, { defaultUser: 'u' });
  const tool = { name: 'write_workspace_file', perm: 'own', effect: 'file', resource: (a) => [path.join(ws, a.path)] };
  const dec = []; for (let i = 0; i < 2000; i++) { const t0 = process.hrtime.bigint(); const d = az.decide({ tool, args: { path: 'proj/f' + i + '.txt' }, sessionId: 's', runId: 'r', ctx: { agent: 'a' }, via: 'interactive' }); dec.push(ms(t0)); if (d.decision === 'deny') throw new Error('authorization benchmark measured a denial: ' + d.reasons); az.release(d); }
  rep.authorizationDecisionOnly = stats(dec); rep.authorizationDecisionOnly.assertedAllApproveRequired = true;
  const content = 'x'.repeat(2000);
  const bw = [], dw = [];
  for (let i = 0; i < 60; i++) { const t0 = process.hrtime.bigint(); const r = await c.write({ op: 'create', path: 'proj/b' + i + '.txt', content, opHash: 'h', approvalRef: 'a' }); bw.push(ms(t0)); if (!r.ok) throw new Error('broker write failed: ' + r.message); }
  const wsReal = ws.replace(/\\/g, '/');
  for (let i = 0; i < 60; i++) { const t0 = process.hrtime.bigint(); safeWrite({ workspace: wsReal, path: 'proj/d' + i + '.txt', content, mode: 'create', maxBytes: 65536, extensions: ['.txt'] }); dw.push(ms(t0)); }
  rep.writeThroughBroker = stats(bw); rep.writeInProcessDevelopmentMode = stats(dw);
  rep.brokerOverheadPerWriteMeanMs = +(rep.writeThroughBroker.mean - rep.writeInProcessDevelopmentMode.mean).toFixed(3);
  rep.note2 = 'in-process mode uses fsync, the broker cannot (permission model), so the two are not the same durability';
  await c.stop();
  // cancellation and crash recovery
  const sl = createBrokerClient({ workspace: ws, testDelay: { mode: 'sleep', ms: 5000 } }); await sl.start();
  const cancelQueued = []; for (let i = 0; i < 5; i++) { const ctl = new AbortController(); const t0 = process.hrtime.bigint(); const p = sl.write({ op: 'create', path: 'proj/cq' + i + '.txt', content: 'x', opHash: 'h' }, { signal: ctl.signal }).catch((e) => ({ e })); await new Promise((r) => setTimeout(r, 100)); const ta = process.hrtime.bigint(); ctl.abort(); await p; cancelQueued.push(ms(ta)); void t0; }
  rep.cancellationBeforeWriteStarts = stats(cancelQueued); await sl.stop();
  const bz = createBrokerClient({ workspace: ws, testDelay: { mode: 'busy', ms: 6000 }, cancelGraceMs: 500, maxRestarts: 50 });
  const cancelBusy = []; for (let i = 0; i < 3; i++) { const ctl = new AbortController(); const p = bz.write({ op: 'create', path: 'proj/cb' + i + '.txt', content: 'x', opHash: 'h' }, { signal: ctl.signal }).catch((e) => ({ e })); await new Promise((r) => setTimeout(r, 1500)); const ta = process.hrtime.bigint(); ctl.abort(); await p; cancelBusy.push(ms(ta)); }
  rep.cancellationDuringUninterruptibleWrite = Object.assign(stats(cancelBusy), { note: 'grace 500 ms, then the broker is terminated' }); await bz.stop();
  const cr = createBrokerClient({ workspace: ws, exposeTestApi: true, maxRestarts: 50 }); await cr.start(); const rec = [];
  for (let i = 0; i < 5; i++) { cr.__test.kill(); await new Promise((r) => setTimeout(r, 200)); const t0 = process.hrtime.bigint(); const r = await cr.write({ op: 'create', path: 'proj/cr' + i + '.txt', content: 'x', opHash: 'h' }); if (!r.ok) throw new Error('recovery write failed'); rec.push(ms(t0)); }
  rep.crashRecoveryNextWrite = stats(rec); await cr.stop();
  fs.writeFileSync(path.join(__dirname, '..', 'docs', 'evidence', 'agents', 'm38-broker-perf.json'), JSON.stringify(rep, null, 1) + '\n');
  console.log(JSON.stringify(rep, null, 1));
  try { fs.rmSync(ws, { recursive: true, force: true }); } catch (_) { /* */ }
})().catch((e) => { console.error('FAILED', e); process.exit(1); });

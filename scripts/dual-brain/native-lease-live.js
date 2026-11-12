#!/usr/bin/env node
'use strict';
/* DB-5.6 live check of condition C2 in the REAL Electron app (source tree, throwaway profile) with the REAL Ollama model server. The page sends a native-agent
 * style request (window.desktop.ai.request / stream and the generic net.fetch) to a local model; while it is in flight the shared compute lease must be held by
 * the native agent (visible through Dual-Brain's own read-only resources view), and be free again afterwards. With Dual-Brain OFF nothing may be leased and the
 * request must still work. A Dual-Brain generation cannot be started here (its run approval is a native dialog nobody is pressing); exclusivity against it is
 * covered by test/native-lease.test.js with the real lease module.
 *   node scripts/dual-brain/native-lease-live.js <out.json> */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..', '..');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'native-lease-live-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (u) => new Promise((res, rej) => http.get(u, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => res(b)); }).on('error', rej));
const out = { startedAt: new Date().toISOString(), checks: [] };
const check = (name, pass, detail) => { out.checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name); };
const MODEL = 'qwen2.5:7b-instruct'; const free = () => Math.floor(os.freemem() / 1048576);
async function launch() {
  const port = 9950;
  const child = spawn(require(path.join(root, 'node_modules', 'electron')), ['.', '--remote-debugging-port=' + port, '--user-data-dir=' + ud, '--disable-gpu', '--in-process-gpu'], { cwd: root, stdio: 'ignore' });
  let pages = null; for (let i = 0; i < 60; i++) { try { pages = JSON.parse(await get('http://127.0.0.1:' + port + '/json')).filter((p) => p.type === 'page'); if (pages.length) break; } catch (_) { /* wait */ } await sleep(1000); }
  const ws = new WebSocket(pages[0].webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const wait = new Map(); ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && wait.has(j.id)) { wait.get(j.id)(j); wait.delete(j.id); } };
  const ev = (expr) => new Promise((res) => { const i = ++id; wait.set(i, res); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); }).then((j) => (j.result && j.result.result ? j.result.result.value : { __error: JSON.stringify(j).slice(0, 300) }));
  for (let i = 0; i < 60; i++) { if (await ev('!!window.desktop && !!window.desktop.ai && !!window.desktop.dualBrain')) break; await sleep(500); }
  await sleep(2500);
  return { ev, stop: () => { try { ws.close(); } catch (_) { /* gone */ } spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } };
}
const BODY = (n) => JSON.stringify({ model: MODEL, stream: true, keep_alive: '10s', options: { temperature: 0, seed: 7, num_predict: n }, messages: [{ role: 'user', content: 'Count from 1 to 40, one number per line.' }] });
const lease = (a) => a.ev('window.desktop.dualBrain.resources().then(r => r.ok ? r.resources.activeLease : { error: r.code })');
(async () => {
  if (free() < 9000) { out.skipped = 'free memory ' + free() + ' MB is too low to load a 5 GB model safely'; fs.writeFileSync(process.argv[2], JSON.stringify(out, null, 1)); console.log(out.skipped); process.exit(2); }
  const a = await launch();
  // ---- 1. Dual-Brain and Model Studio OFF: a native request works and nothing is leased (the registry is not even opened)
  const off = await a.ev('window.desktop.ai.request({ url: "http://127.0.0.1:11434/api/chat", method: "POST", timeoutMs: 120000, body: ' + JSON.stringify(BODY(6)).replace(/"stream":true/, '"stream":false') + ' }).then(r => ({ ok: r.ok, status: r.status, len: (r.body || "").length }))');
  check('flags OFF: a native request to the real model server works, untouched by the lease', off.ok && off.status === 200 && off.len > 10, off);
  const reg = fs.existsSync(path.join(ud, 'modelstudio', 'registry.sqlite'));
  check('flags OFF: no registry was created by the request (the lease machinery is not even started)', reg === false, { registryExists: reg });

  // ---- 2. Dual-Brain ON: the lease is held by the native agent while the request is in flight
  await a.ev('window.desktop.dualBrain.setEnabled(true)');
  check('Dual-Brain ON, idle: the lease is free', (await lease(a)) === null);
  await a.ev('window.__nl = window.desktop.ai.request({ url: "http://127.0.0.1:11434/api/chat", method: "POST", timeoutMs: 120000, body: ' + JSON.stringify(BODY(60)).replace(/"stream":true/, '"stream":false') + ' }).then(r => { window.__nlDone = { ok: r.ok, status: r.status }; return window.__nlDone; }); true');
  let seen = null; const t0 = Date.now();
  while (Date.now() - t0 < 90000) { const l = await lease(a); if (l && l.owner) { seen = l; break; } if (await a.ev('!!window.__nlDone')) break; await sleep(200); }
  out.leaseDuring = seen; out.freeDuringMb = free();
  check('while the native request is in flight the shared compute lease is HELD by the native agent (inference, owner native-agent)', !!seen && seen.owner === 'native-agent' && seen.kind === 'inference', seen);
  const probe = await a.ev('window.desktop.dualBrain.status().then(r => r.enabled)');
  const done = await a.ev('window.__nl'); out.nativeResult = done;
  check('the request itself completed normally', done && done.ok && done.status === 200, done);
  await sleep(500);
  check('afterwards the lease is free again', (await lease(a)) === null);

  // ---- 3. the same through the streaming route and the generic fetch
  await a.ev('window.__ns = window.desktop.ai.stream({ url: "http://127.0.0.1:11434/api/chat", method: "POST", timeoutMs: 120000, body: ' + JSON.stringify(BODY(40)) + ' }, () => {}).done.then(r => { window.__nsDone = { ok: r.ok }; return window.__nsDone; }); true');
  let seen2 = null; const t1 = Date.now();
  while (Date.now() - t1 < 90000) { const l = await lease(a); if (l && l.owner) { seen2 = l; break; } if (await a.ev('!!window.__nsDone')) break; await sleep(200); }
  check('the streaming route leases it too', !!seen2 && seen2.owner === 'native-agent', seen2);
  await a.ev('window.__ns'); await sleep(500);
  check('...and releases it when the stream ends', (await lease(a)) === null);
  if (await a.ev('!!(window.desktop.net && window.desktop.net.fetch)')) {
    await a.ev('window.__nf = window.desktop.net.fetch({ url: "http://127.0.0.1:11434/api/chat", method: "POST", body: ' + JSON.stringify(BODY(30)).replace(/"stream":true/, '"stream":false') + ' }).then(r => { window.__nfDone = { ok: r.ok }; return window.__nfDone; }); true');
    let seen3 = null; const t2 = Date.now();
    while (Date.now() - t2 < 90000) { const l = await lease(a); if (l && l.owner) { seen3 = l; break; } if (await a.ev('!!window.__nfDone')) break; await sleep(200); }
    check('the generic net.fetch to a local model runtime is leased as well', !!seen3 && seen3.owner === 'native-agent', seen3);
    await a.ev('window.__nf'); await sleep(500);
    check('...and released', (await lease(a)) === null);
  } else check('net.fetch bridge present (skipped)', true, 'no window.desktop.net.fetch in this build');

  // ---- 4. a probe (GET /api/tags) is never leased
  const tagsLeased = await a.ev('(async () => { const p = window.desktop.ai.request({ url: "http://127.0.0.1:11434/api/tags", method: "GET" }); const l = await window.desktop.dualBrain.resources().then(r => r.resources.activeLease); await p; return l; })()');
  check('a listing/probe request (GET /api/tags) takes no lease', tagsLeased === null, tagsLeased);

  out.loadedAfter = JSON.parse(await get('http://127.0.0.1:11434/api/ps')).models.map((m) => m.name);
  a.stop(); out.endedAt = new Date().toISOString(); out.pass = out.checks.every((c) => c.pass);
  fs.writeFileSync(process.argv[2], JSON.stringify(out, null, 1)); console.log('\n' + out.checks.filter((c) => c.pass).length + '/' + out.checks.length + ' passed');
  try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_) { /* in use */ }
  process.exit(out.pass ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });

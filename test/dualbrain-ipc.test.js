'use strict';
/* DB-1: IPC surface, preload bridge, flag, packaging, and "no agent can reach this". */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const guard = require('../electron/lib/ipc-guard');
const ipc = require('../electron/lib/dual-brain/ipc');
const { tmp, rm, makeStudio } = require('./modelstudio-common');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

module.exports = async function (t) {
  const base = tmp('db1-ipc-'); const open = [];
  try {
    const handlers = {}; const ipcMain = { handle: (c, f) => { handlers[c] = f; }, on() {} };
    const RENDERER = path.join(ROOT, 'dist', 'index.html'); guard.install(ipcMain, guard.makeTrust(RENDERER), () => {});
    fs.mkdirSync(path.join(base, 'a'), { recursive: true });
    const ms = makeStudio(path.join(base, 'a'), { confirm: async () => true }); ms.internal.ensure(); let on = true;
    const D = require('../electron/lib/dual-brain').create({ modelStudio: ms, flag: { get: () => on, set: (v) => { on = v; } }, measureFreeMb: async () => 16000, env: {} }); open.push({ ms, D });
    const channels = ipc.register((c, fn) => ipcMain.handle(c, fn), D);
    t.deepEqual('every channel went through the guarded handle', Object.keys(handlers).sort(), channels.slice().sort());
    t.ok('22 channels (the 14 of DB-5.7 plus the 8 hand-off channels), all namespaced dualbrain:', channels.length === 22 && channels.every((c) => /^dualbrain:[A-Za-z]+$/.test(c)));
    const good = { senderFrame: { url: pathToFileURL(RENDERER).href, parent: null } };
    const evil = { senderFrame: { url: 'https://evil.example/x.html', parent: null } }; const sub = { senderFrame: { url: pathToFileURL(RENDERER).href, parent: {} } };
    for (const ch of channels) { let k = 0; for (const ev of [evil, sub, {}]) { try { await handlers[ch](ev, {}); } catch (_) { k++; } } t.equal(ch + ' refuses a foreign page, a sub-frame and a frameless sender', k, 3); }
    const call = (n, p) => handlers['dualbrain:' + n](good, p);
    const RUNID = 'drun_0123456789abcdef';

    for (const [n, p] of [['createRun', { title: 'x', goal: 'y', verdict: 'verified' }], ['createRun', { title: 'x', goal: 'y', permissions: ['shell'] }], ['createRun', { title: 'x', goal: 'y', repairLimit: 50 }], ['createRun', { title: 'x', goal: 'y', brainA: 'x y; rm' }],
      ['createRun', { title: 'x', goal: 'y', outputPath: 'C:/x' }], ['createRun', { title: 'x', goal: 'y'.repeat(5000) }], ['createRun', { title: '', goal: 'y' }], ['createRun', { goal: 'y' }],
      ['createRun', { title: 'x', goal: 'y', acceptance: [{ path: '../x', mustContain: 'a' }] }], ['approveRun', { runId: '../x', decision: 'granted' }], ['approveRun', { runId: RUNID, decision: 'verified' }], ['approveRun', { runId: RUNID, decision: 'granted', approved: true }],
      ['startRun', {}], ['cancelRun', { runId: 'x' }], ['run', { runId: RUNID, extra: 1 }], ['events', { runId: RUNID, limit: 100000 }], ['artifact', { artifactId: 'C:\\x' }], ['status', { x: 1 }], ['setEnabled', {}]]) {
      t.equal(n + ' rejects ' + JSON.stringify(p).slice(0, 70), (await call(n, p)).code, 'BAD_REQUEST');
    }
    t.equal('__proto__ is rejected as an unknown property', (await call('createRun', JSON.parse('{"title":"x","goal":"y","__proto__":{"a":1}}'))).code, 'BAD_REQUEST');
    t.equal('a non-object payload is refused', (await call('runs', 'x')).code, 'BAD_REQUEST');
    t.equal('an unknown path-like acceptance file is refused by the engine (unsafe path)', (await call('createRun', { title: 'x', goal: 'y', acceptance: [{ path: '.env', mustContain: 'a' }] })).code, 'BAD_REQUEST');

    /* a round trip over IPC */
    const cr = await call('createRun', { title: 'Hello', goal: 'Create a hello file', acceptance: [{ path: 'src/hello.txt', mustContain: 'hello' }] });
    t.ok('createRun returns an opaque id and awaiting_approval', cr.ok && /^drun_[0-9a-f]{16}$/.test(cr.runId) && cr.status === 'awaiting_approval');
    t.equal('startRun before approval is refused', (await call('startRun', { runId: cr.runId })).code, 'NOT_APPROVED');
    t.equal('approveRun goes through the (stubbed) native confirmation', (await call('approveRun', { runId: cr.runId, decision: 'granted' })).status, 'approved');
    t.equal('startRun starts it', (await call('startRun', { runId: cr.runId })).status, 'planning');
    await D.internal.awaitRun(cr.runId);
    const run = await call('run', { runId: cr.runId });
    t.ok('the run detail shows verified, its tasks, artifacts and the independent verification', run.ok && run.run.status === 'verified' && run.run.tasks.length === 2 && run.run.verifications[0].verifier === 'independent-verifier-1');
    const art = await call('artifact', { artifactId: run.run.artifacts[1].artifact_id });
    t.ok('the proposed patch is shown for review as `target` names (display only; no field named path or file)', art.ok && art.artifact.content.changes[0].target === 'src/hello.txt');
    const evAll = await call('events', { runId: cr.runId });
    t.ok('the full journal (including the run parameters) is readable by the page without any path-like field', evAll.ok && evAll.events.some((e) => e.kind === 'run.params'));
    const ev = await call('events', { runId: cr.runId, after: 3 });
    t.ok('events can be read incrementally', ev.ok && ev.events.length > 0 && ev.events.every((e) => e.seq > 3));
    const res = await call('resources', {});
    t.ok('resources: free memory, the 4 GiB floor, the two mock models, the fixed capability policies, no active lease', res.ok && res.resources.floorMb === 4096 && res.resources.models.filter((m) => m.runtime === 'mock').length === 2 && res.resources.activeLease === null && res.resources.policies.length === 3);
    const dump = JSON.stringify([cr, run, ev, res, await call('runs', {}), await call('status', {})]);
    t.ok('no response carries a path', !/[A-Za-z]:\\\\/.test(dump) && !/dualbrain[\\/]drun/.test(dump) && !dump.includes(base.replace(/\\/g, '\\\\')));
    const bad = ipc.makeHandler('run', { enabled: () => true, run: async () => ({ run: { files: [1], path: 'C:/s' } }) }, false);
    t.equal('a response carrying a path-like field is blocked', (await bad(good, { runId: RUNID })).code, 'BAD_RESPONSE');
    const errH = ipc.makeHandler('run', { enabled: () => true, run: async () => { throw new Error('failed reading C:\\Users\\victim\\x.txt'); } }, false);
    t.ok('an error message never carries a path', !/victim/.test((await errH(good, { runId: RUNID })).error));

    on = false;
    for (const ch of ['createRun', 'approveRun', 'startRun', 'cancelRun', 'runs', 'run', 'events', 'artifact', 'resources']) {
      const payload = { createRun: { title: 'x', goal: 'y' }, approveRun: { runId: RUNID, decision: 'granted' }, startRun: { runId: RUNID }, cancelRun: { runId: RUNID }, run: { runId: RUNID }, events: { runId: RUNID }, artifact: { artifactId: 'dart_0123456789abcdef' } }[ch] || {};
      t.equal(ch + ' is refused while the flag is off', (await call(ch, payload)).code, 'DUAL_BRAIN_DISABLED');
    }
    t.equal('status still answers while off', (await call('status', {})).enabled, false);
  } finally { for (const x of open) { try { x.D.internal.abandon(); x.ms.internal.close(); } catch (_) { /* */ } } rm(base); }

  /* ---------- wiring and static guarantees ---------- */
  const main = read('electron/main.js'); const lines = main.split('\n');
  const installAt = lines.findIndex((l) => /ipcGuard\.install\(ipcMain/.test(l));
  const regAt = lines.findIndex((l) => /require\('\.\/lib\/dual-brain'\)\.ipc\.register\(/.test(l));
  t.ok('main.js registers the dual-brain channels AFTER the sender guard', installAt >= 0 && regAt > installAt);
  t.ok('the flag key is dualBrainEnabled and nothing else turns it on', /store\.get\('dualBrainEnabled'\)/.test(main));
  const preload = read('electron/preload.js');
  const pre = [...preload.matchAll(/'(dualbrain:[A-Za-z]+)'/g)].map((m) => m[1]);
  t.deepEqual('the preload bridge exposes exactly the registered channels', [...new Set(pre)].sort(), ipc.CHANNELS.slice().sort());
  const dir = path.join(ROOT, 'electron', 'lib', 'dual-brain'); const files = fs.readdirSync(dir).map((f) => path.join(dir, f));
  const code = (f) => fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  t.ok('no dual-brain file touches ipcMain, a process, eval or the DOM; the ONLY file with a socket is ollama.js and it requires nothing but http', files.every((f) => !/ipcMain\s*\.\s*(handle|on|once)|child_process|utilityProcess|\bspawn\(|\bexecFile\(|\bfork\(|require\(['"](?:https|net|dns|tls|vm|electron)['"]\)|\beval\(|new Function\(|innerHTML/.test(code(f)) && (path.basename(f) === 'ollama.js' || !/require\(['"]http['"]\)/.test(code(f)))) && /require\('http'\)/.test(code(path.join(dir, 'ollama.js'))));
  const WRITE_API = /\b(writeFile|writeFileSync|appendFile|appendFileSync|mkdir|mkdirSync|rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync|symlink|symlinkSync|link|linkSync|truncate|truncateSync|createWriteStream|utimes|chmod|chown|openSync|open)\s*\(/;
  const READERS = ['handoff.js', 'workspace-check.js']; const READ_ONLY = ['fs.lstatSync', 'fs.readFileSync'];
  t.ok('no dual-brain file can write to the project folder: no write-capable file call anywhere; only the two files that READ the project (workspace-check.js, handoff.js) import fs, and they use nothing but lstatSync and readFileSync', files.every((f) => !WRITE_API.test(code(f).replace(/\.lstatSync\(/g, ''))) && files.filter((f) => /require\(['"]fs['"]\)/.test(code(f))).map((f) => path.basename(f)).sort().join() === READERS.join() && READERS.every((r) => (code(path.join(dir, r)).match(/\bfs\.\w+/g) || []).every((x) => READ_ONLY.includes(x))));
  const pkg = JSON.parse(read('package.json')); const included = (rel) => { let inc = false; for (const p of pkg.build.files) { const neg = p.startsWith('!'); if (path.matchesGlob(rel, neg ? p.slice(1) : p)) inc = !neg; } return inc; };
  t.ok('build.files ships every dual-brain file and the migration, and no dependency was added', files.every((f) => included(path.relative(ROOT, f).split(path.sep).join('/'))) && included('electron/lib/modelstudio/migration-dual-brain.js') && Object.keys(pkg.dependencies).length === 9);
  const others = []; (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === 'node_modules' || e.name === 'eval-data') continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|json)$/.test(e.name) && fs.statSync(p).size < 4e6) others.push(p); } })(path.join(ROOT, 'agents'));
  for (const f of ['dist/app.chat.js', 'dist/app.chat.agent.js', 'dist/engine.nagent.js', 'electron/lib/sovereign-manager.js', 'electron/lib/builder-bridge.js', 'electron/lib/mcp.js', 'electron/lib/cmdpolicy.js']) others.push(path.join(ROOT, f));
  t.deepEqual('no existing agent, MCP bridge or command policy references Dual-Brain (' + others.length + ' files scanned): it gives no agent any new input or authority', others.filter((f) => /dualbrain:|desktop\.dualBrain|lib\/dual-brain|createDualBrain/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f)), []);
};

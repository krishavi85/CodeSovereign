'use strict';
/* SALE-1: IPC surface, preload bridge, flag behaviour, packaging, and "no agent can reach this". */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const guard = require('../electron/lib/ipc-guard');
const ipc = require('../electron/lib/learning/ipc');
const { tmp, rm, server, FEED, makeLearning, proposal } = require('./sale-common');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

module.exports = async function (t) {
  const base = tmp('sale-ipc-'); const open = [];
  try {
    const handlers = {}; const ipcMain = { handle: (c, f) => { handlers[c] = f; }, on() {} };
    const RENDERER = path.join(ROOT, 'dist', 'index.html'); const refused = [];
    guard.install(ipcMain, guard.makeTrust(RENDERER), (c) => refused.push(c));
    const dir = path.join(base, 'a'); fs.mkdirSync(dir);
    const s = await server({});
    const h = makeLearning(dir); open.push(h);
    const channels = ipc.register((c, fn) => ipcMain.handle(c, fn), h.L);
    t.deepEqual('all learning channels were registered through the guarded handle', Object.keys(handlers).sort(), channels.slice().sort());
    t.ok('24 channels, all namespaced learning:', channels.length === 24 && channels.every((c) => /^learning:[A-Za-z]+$/.test(c)));
    const good = { senderFrame: { url: pathToFileURL(RENDERER).href, parent: null } };
    const evil = { senderFrame: { url: 'https://evil.example/x.html', parent: null } }; const sub = { senderFrame: { url: pathToFileURL(RENDERER).href, parent: {} } };
    for (const ch of channels) { let n = 0; for (const ev of [evil, sub, {}]) { try { await handlers[ch](ev, {}); } catch (_) { n++; } } t.equal(ch + ' refuses a foreign page, a sub-frame and a frameless sender', n, 3); }
    const call = (name, p) => handlers['learning:' + name](good, p);

    /* request validation */
    const prop = proposal(s.base);
    for (const [label, extra] of [['a header', { headers: { cookie: 'a=b' } }], ['an output path', { outputPath: 'C:/x' }], ['a program', { executable: 'curl.exe' }], ['an unknown field', { foo: 1 }]]) t.equal('proposeSource rejects ' + label, (await call('proposeSource', Object.assign({}, prop, extra))).code, 'BAD_REQUEST');
    t.equal('execute is not an allowed permission field', (await call('proposeSource', Object.assign({}, prop, { permissions: { fetch: true, execute: true } }))).code, 'BAD_REQUEST');
    t.equal('train:true is refused (by the engine, with a clear reason)', (await call('proposeSource', Object.assign({}, prop, { permissions: { fetch: true, train: true } }))).code, 'BAD_REQUEST');
    t.equal('a file: URL is refused by the schema', (await call('proposeSource', Object.assign({}, prop, { urls: ['file:///etc/passwd'] }))).code, 'BAD_REQUEST');
    t.equal('a non-http scheme in the license terms URL is refused', (await call('proposeSource', Object.assign({}, prop, { license: { id: 'MIT', termsUrl: 'javascript:alert(1)' } }))).code, 'BAD_REQUEST');
    t.equal('a bad source id is refused', (await call('approveSource', { sourceId: '../../x', decision: 'granted' })).code, 'BAD_REQUEST');
    t.equal('"approve" cannot be smuggled in as a field of proposeSource', (await call('proposeSource', Object.assign({}, prop, { approved: true }))).code, 'BAD_REQUEST');
    t.equal('setSchedule: automatic fine-tuning cannot be switched on', (await call('setSchedule', { autoFineTune: true })).code, 'BAD_REQUEST');
    t.equal('setSchedule: an absurd runtime is refused', (await call('setSchedule', { maxRuntimeMinutes: 100000 })).code, 'BAD_REQUEST');
    t.equal('__proto__ is rejected as an unknown property', (await call('setSchedule', JSON.parse('{"enabled":true,"__proto__":{"x":1}}'))).code, 'BAD_REQUEST');
    t.equal('a non-object payload is refused', (await call('jobs', 'x')).code, 'BAD_REQUEST');

    /* a full round trip over IPC */
    const pr = await call('proposeSource', prop);
    t.ok('proposeSource returns an opaque id', pr.ok && /^lsrc_[0-9a-f]{16}$/.test(pr.proposalId));
    const ap = await call('approveSource', { sourceId: pr.proposalId, decision: 'granted' });
    t.ok('approveSource goes through the (stubbed) native confirmation and approves', ap.ok && ap.decided === 'granted' && ap.status === 'approved');
    const sync0 = await call('startSync', {});
    t.ok('startSync before the egress approval: a normal answer with status "refused" (EGRESS_NOT_APPROVED), nothing requested', sync0.ok && sync0.status === 'refused' && s.seen.length === 0);
    t.equal('setEgress over IPC (native confirmation stubbed)', (await call('setEgress', { decision: 'granted' })).decided, 'granted');
    const everything = JSON.stringify([await call('status', {}), await call('sources', {}), await call('schedule', {}), await call('jobs', {}), await call('documents', {}), pr, ap]);
    t.equal('no response carries a path', /[A-Za-z]:\\\\/.test(everything) || everything.includes(dir.replace(/\\/g, '\\\\')) || /artifact_rel|learning\/raw/.test(everything), false);
    t.equal('status names the SALE-2 phase', /provenance validation/.test(JSON.parse(JSON.stringify((await call('status', {})))).phase), true);
    const bad = ipc.makeHandler('sources', { enabled: () => true, sources: async () => ({ sources: [{ name: 'x', path: 'C:/secret' }] }) }, false);
    t.equal('a response carrying a path-like field is blocked as BAD_RESPONSE', (await bad(good, {})).code, 'BAD_RESPONSE');
    const errH = ipc.makeHandler('job', { enabled: () => true, job: async () => { throw new Error('failed reading C:\\Users\\victim\\x.txt'); } }, false);
    t.ok('an error message never carries a path', !/victim/.test((await errH(good, { jobId: 'fjob_0123456789abcdef' })).error));

    /* flag off */
    h.setFlag(false);
    for (const ch of ['schedule', 'setSchedule', 'sources', 'proposeSource', 'approveSource', 'setSourceState', 'setEgress', 'startSync', 'retrySource', 'cancelSync', 'jobs', 'job', 'documents']) {
      const payload = { setSchedule: {}, proposeSource: prop, approveSource: { sourceId: 'lsrc_0123456789abcdef', decision: 'granted' }, setSourceState: { sourceId: 'lsrc_0123456789abcdef', action: 'pause' }, setEgress: { decision: 'granted' }, retrySource: { sourceId: 'lsrc_0123456789abcdef' }, cancelSync: { jobId: 'fjob_0123456789abcdef' }, job: { jobId: 'fjob_0123456789abcdef' } }[ch] || {};
      t.equal(ch + ' is refused while the flag is off', (await call(ch, payload)).code, 'LEARNING_DISABLED');
    }
    t.equal('status still answers while off', (await call('status', {})).enabled, false);
    t.equal('the scheduler does nothing while off', h.L.internal.tick().action, 'disabled');
    await s.close();

    /* off by default, nothing written */
    const offDir = path.join(base, 'off');
    const ms = require('../electron/lib/modelstudio').create({ dataDir: offDir, flag: { get: () => false, set() {} }, env: {} });
    const L = require('../electron/lib/learning').create({ modelStudio: ms, flag: { get: () => false, set() {} }, env: {} });
    t.ok('with the flag off by default nothing is created on disk and every operation refuses', !L.enabled() && !fs.existsSync(offDir) && (() => { try { L.sources(); return false; } catch (e) { return e.code === 'LEARNING_DISABLED'; } })());
    t.ok('the developer variable must be exactly "1" and only enables the FLAG (egress and sources still need the native approvals)', !require('../electron/lib/learning').create({ modelStudio: ms, flag: { get: () => false, set() {} }, env: { CODESOVEREIGN_LEARNING: 'true' } }).enabled() && require('../electron/lib/learning').create({ modelStudio: ms, flag: { get: () => false, set() {} }, env: { CODESOVEREIGN_LEARNING: '1' } }).enabled());
  } finally { for (const x of open) { try { x.L.internal.abandon(); x.ms.internal.close(); } catch (_) { /* */ } } rm(base); }

  /* ---------- wiring ---------- */
  const main = read('electron/main.js'); const lines = main.split('\n');
  const installAt = lines.findIndex((l) => /ipcGuard\.install\(ipcMain/.test(l));
  const regAt = lines.findIndex((l) => /ipc\.register\(\(channel, fn\) => ipcMain\.handle\(channel, fn\), learning\)/.test(l));
  t.ok('main.js registers the learning channels inside registerIpc AFTER the sender guard', installAt >= 0 && regAt > installAt);
  const preload = read('electron/preload.js');
  const pre = [...preload.matchAll(/'(learning:[A-Za-z]+)'/g)].map((m) => m[1]);
  t.deepEqual('the preload bridge exposes exactly the registered channels', [...new Set(pre)].sort(), ipc.CHANNELS.slice().sort());
  t.ok('window.desktop.learning has no method named like spawn/exec/write/download/path', !/learning: \{[\s\S]*?(spawn|exec|download|writeFile|setPath)[\s\S]*?\n  \},/.test(preload.slice(preload.indexOf('learning: {'), preload.indexOf('hermes: {'))));
  const files = fs.readdirSync(path.join(ROOT, 'electron', 'lib', 'learning')).map((f) => path.join(ROOT, 'electron', 'lib', 'learning', f));
  const code = (f) => fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  t.ok('no learning file touches ipcMain or starts a process', files.every((f) => !/ipcMain\s*\.\s*(handle|on|once)\s*\(/.test(code(f)) && !/child_process|utilityProcess|\bspawn\(|\bexecFile\(|\bfork\(/.test(code(f))));
  t.ok('the only network code is the fetcher (no other learning file requires http/https/net/dns)', files.filter((f) => /require\(['"](?:https?|dns|tls)['"]\)/.test(code(f))).map((f) => path.basename(f)).join() === 'fetcher.js');
  t.ok('nothing in the learning engine executes, evaluates or renders fetched content (no eval, Function, vm, innerHTML, require of a fetched path)', files.every((f) => !/\beval\(|new Function\(|require\(['"]vm['"]\)|innerHTML/.test(code(f))));
  const pkg = JSON.parse(read('package.json')); const included = (rel) => { let inc = false; for (const p of pkg.build.files) { const neg = p.startsWith('!'); if (path.matchesGlob(rel, neg ? p.slice(1) : p)) inc = !neg; } return inc; };
  t.ok('build.files ships every learning file and no dependency was added', files.every((f) => included(path.relative(ROOT, f).split(path.sep).join('/'))) && Object.keys(pkg.dependencies).length === 9);
  const agentFiles = []; (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === 'node_modules' || e.name === 'eval-data') continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|json)$/.test(e.name) && fs.statSync(p).size < 4e6) agentFiles.push(p); } })(path.join(ROOT, 'agents'));
  for (const f of ['dist/app.chat.js', 'dist/app.chat.agent.js', 'dist/engine.nagent.js', 'electron/lib/sovereign-manager.js', 'electron/lib/builder-bridge.js', 'electron/lib/mcp.js', 'electron/lib/cmdpolicy.js']) agentFiles.push(path.join(ROOT, f));
  t.deepEqual('no agent, MCP bridge or command policy references the learning engine (' + agentFiles.length + ' files scanned): SALE-1 gives no agent any new input or authority', agentFiles.filter((f) => /learning:|desktop\.learning|lib\/learning|createLearning/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f)), []);
};

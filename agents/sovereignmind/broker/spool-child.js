'use strict';
/* M3.9 spool-mode file broker (design B). Runs as the dedicated broker account from a scheduled task whose command line is fixed by an administrator:
 *   node --permission --allow-fs-read=<workspace> --allow-fs-write=<workspace> --allow-fs-read=<spool> --allow-fs-write=<spool>
 *        --allow-fs-read=<install dir> --disallow-code-generation-from-strings <install dir>\spool-child.js <install dir>\broker.config.json
 *
 * There is no pipe to the agent and no password anywhere: the agent drops signed work orders into <spool>\in and reads results from <spool>\out. The
 * spool folder's ACL (agent and broker account only) is the first authentication; the HMAC with a per-session key is the second.
 * LIMITS COME FROM broker.config.json, which only administrators can write. A work order cannot widen any limit, change the workspace or enable overwrite.
 *
 * Files: session.json (agent -> broker: { sessionId, key }), status.json (broker -> agent, signed heartbeat), in/<ord-id>.json (orders),
 * in/png-<hex>.json (pings), out/<same name> (signed results), ctl/cancel-<id> and ctl/stop (signed markers). Anything else in these folders is ignored. */
const fs = require('fs');
const path = require('path');
const { sign, verifyMac } = require('./protocol');
const { createEngine } = require('./engine');

const die = (why) => { try { process.stderr.write('fatal: ' + why + '\n'); } catch (_) { /* */ } process.exit(3); };
if (!process.permission || typeof process.permission.has !== 'function') die('the Node permission model is not active; refusing to start');
if (process.permission.has('child') || process.permission.has('worker')) die('the permission model allows child processes or workers; refusing to start');

const cfgPath = process.argv[2];
let cfg; try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch (e) { die('cannot read the broker configuration: ' + e.message); }
if (typeof cfg.workspace !== 'string' || typeof cfg.spool !== 'string') die('configuration needs workspace and spool');
let wsReal, spoolReal;
try { wsReal = fs.realpathSync.native(cfg.workspace).replace(/\\/g, '/'); spoolReal = fs.realpathSync.native(cfg.spool); } catch (_) { die('workspace or spool folder is missing'); }
const parentOf = (p) => path.dirname(p);
// confinement self-check: writable in the two folders, not above them
if (!process.permission.has('fs.write', path.join(wsReal, 'x')) || !process.permission.has('fs.write', path.join(spoolReal, 'x'))) die('workspace or spool is not writable under the permission model');
if (process.permission.has('fs.write', path.join(parentOf(wsReal), 'outside-probe')) || process.permission.has('fs.write', path.join(parentOf(spoolReal), 'outside-probe'))) die('write access reaches outside the workspace or spool');
const limits = { workspaceReal: wsReal, maxBytes: cfg.maxBytes || 65536, extensions: cfg.extensions || ['.txt', '.md', '.json', '.csv'], allowOverwrite: cfg.allowOverwrite === true, deadlineMs: cfg.deadlineMs || 5000, tempKey: typeof cfg.tempKey === 'string' && cfg.tempKey.length >= 32 ? cfg.tempKey : undefined }; // tempKey: administrator-owned config only; without it temp files are untagged and reconcile reports but removes nothing
const TEST = process.env.M38_TEST === '1';
if (TEST && cfg.testDelay) limits.testDelay = cfg.testDelay;

const dir = (n) => path.join(spoolReal, n);
for (const d of ['in', 'out', 'ctl']) { try { fs.mkdirSync(dir(d), { recursive: true }); } catch (_) { /* the agent may have made it */ } }
const NAME_ORDER = /^ord-[0-9a-f]{12}\.json$/, NAME_PING = /^png-[0-9a-f]{8}\.json$/, NAME_CANCEL = /^cancel-ord-[0-9a-f]{12}$/;
const MAX_FILE = 5 * 1024 * 1024;
const atomicWrite = (file, obj) => { const tmp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + process.pid + '.tmp'); fs.writeFileSync(tmp, JSON.stringify(obj)); fs.renameSync(tmp, file); };
const readJson = (file) => { try { const st = fs.statSync(file); if (!st.isFile() || st.size > MAX_FILE) return null; return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };

let session = null, engine = null, busy = false;
const startedAt = Date.now();
const heartbeat = () => { if (!session) return; try { atomicWrite(path.join(spoolReal, 'status.json'), sign(session.key, { type: 'ready', pid: process.pid, node: process.version, workspace: wsReal, sessionId: session.id, confined: true, ts: Date.now(), startedAt, limits: { maxBytes: limits.maxBytes, deadlineMs: limits.deadlineMs, extensions: limits.extensions, allowOverwrite: limits.allowOverwrite } })); } catch (_) { /* spool unavailable: the agent sees a stale heartbeat */ } };

function loadSession() {
  const s = readJson(path.join(spoolReal, 'session.json'));
  if (!s || typeof s.sessionId !== 'string' || typeof s.key !== 'string' || s.key.length < 40) return;
  if (session && session.id === s.sessionId) return;
  session = { id: s.sessionId, key: Buffer.from(s.key, 'base64') };
  engine = createEngine({ key: session.key, cfg: limits, test: TEST }); // a new session starts with an empty replay set
  heartbeat();
}

// cancel and stop markers are read on their own timer, so they are seen even while a slow order is being handled
function readCtl() {
  if (!engine) return;
  try {
    for (const name of fs.readdirSync(dir('ctl'))) {
      if (name === 'stop') { const m = readJson(path.join(dir('ctl'), 'stop')); if (m && verifyMac(session.key, m)) process.exit(0); continue; }
      if (NAME_CANCEL.test(name)) { const m = readJson(path.join(dir('ctl'), name)); if (m && verifyMac(session.key, m)) engine.cancel(m.id); try { fs.unlinkSync(path.join(dir('ctl'), name)); } catch (_) { /* */ } }
    }
  } catch (_) { /* transient */ }
}

async function processOrders() {
  if (busy || !engine) return; busy = true;
  try {
    readCtl();
    for (const name of fs.readdirSync(dir('in'))) {
      const file = path.join(dir('in'), name);
      if (NAME_PING.test(name)) { const m = readJson(file); try { fs.unlinkSync(file); } catch (_) { /* */ } if (m && m.type === 'ping' && verifyMac(session.key, m)) atomicWrite(path.join(dir('out'), name), sign(session.key, { type: 'pong', n: m.n })); continue; }
      if (!NAME_ORDER.test(name)) { continue; }
      const o = readJson(file);
      try { fs.unlinkSync(file); } catch (_) { /* the agent may have removed it */ }
      if (!o || o.type !== 'order' || o.id + '.json' !== name) continue;
      const r = await engine.handle(o);
      atomicWrite(path.join(dir('out'), name), sign(session.key, Object.assign({ type: 'result', id: o.id, orderMac: o.mac, pid: process.pid }, r)));
    }
  } catch (_) { /* a transient spool error must not stop the broker */ } finally { busy = false; }
}

setInterval(() => { loadSession(); }, 200);
setInterval(heartbeat, 1000);
setInterval(() => { processOrders(); }, 25);
setInterval(readCtl, 25);
loadSession();

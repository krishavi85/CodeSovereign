'use strict';
/* M3.8 file broker process. Started by client.js under the Node permission model:
 *   node --permission --allow-fs-read=<workspace> --allow-fs-write=<workspace> --allow-fs-read=<this folder> child.js
 * It can only (a) read and write inside the workspace and (b) read its own few source files. Child processes, worker threads, native addons and
 * writes or reads elsewhere are denied by the runtime. It runs NO shell, loads no agent module (only ./fileops and ./protocol) and holds no agent
 * data, memory, credentials or policy. Its only inputs are signed work orders on stdin. It refuses to run if the permission model is not active.
 *
 * Not claimed: the Node permission model is a seat belt, not an operating-system boundary (see the report). It does not stop network sockets and it
 * does not stop writes that reach outside the workspace through a junction or symlink located inside it; fileops.js refuses those itself. */
const fs = require('fs');
const path = require('path');
const { sign, verifyMac, sha, lineReader } = require('./protocol');
const { createEngine } = require('./engine');

const out = (m) => { try { process.stdout.write(JSON.stringify(m) + '\n'); } catch (_) { /* parent gone */ } };
const die = (why) => { out({ type: 'fatal', reason: why }); process.exit(3); };

// refuse to run unconfined: the flag must be on and must not allow writing beyond the workspace
if (!process.permission || typeof process.permission.has !== 'function') die('the Node permission model is not active; refusing to start');
if (process.permission.has('fs.write', path.parse(process.cwd()).root) || process.permission.has('child')) die('the permission model is active but too wide; refusing to start');

let key = null, cfg = null;
const TEST = process.env.M38_TEST === '1'; // set only by the test harness (the production launcher gives the child an empty environment)

const handleHello = (m) => {
  if (key) return die('duplicate hello');
  if (typeof m.key !== 'string' || m.key.length < 40 || !m.config || typeof m.config.workspace !== 'string') return die('bad hello');
  key = Buffer.from(m.key, 'base64'); cfg = m.config;
  let real; try { real = fs.realpathSync.native(cfg.workspace); } catch (_) { return die('workspace missing'); }
  if (!process.permission.has('fs.write', path.join(real, 'x'))) return die('the workspace is not writable under the permission model');
  if (process.permission.has('fs.write', path.join(path.dirname(real), 'x-outside-probe'))) return die('write access reaches outside the workspace');
  out(sign(key, { type: 'ready', pid: process.pid, node: process.version, workspace: real.replace(/\\/g, '/'), confined: true }));
};

let engine = null;
const handleOrder = async (o) => {
  const r = await engine.handle(o);
  out(sign(key, Object.assign({ type: 'result', id: o.id, orderMac: o.mac, pid: process.pid }, r)));
};

lineReader(process.stdin, (line) => {
  let m; try { m = JSON.parse(line); } catch (_) { return die('unparseable input'); }
  if (m.type === 'hello') { try { handleHello(m); cfg.workspaceReal = fs.realpathSync.native(cfg.workspace).replace(/\\/g, '/'); engine = createEngine({ key, cfg, test: TEST }); } catch (e) { die('hello failed: ' + e.message); } return; }
  if (!key) return die('no hello');
  if (m.type === 'cancel') { if (verifyMac(key, m)) engine.cancel(m.id); return; }
  if (m.type === 'ping') { if (verifyMac(key, m)) out(sign(key, { type: 'pong', n: m.n })); return; }
  if (m.type === 'order') { handleOrder(m).catch((e) => out({ type: 'fatal', reason: String(e.message) })); return; }
}, () => die('input frame too large'));
process.stdin.on('end', () => process.exit(0));

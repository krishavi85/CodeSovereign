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
const { safeWrite } = require('./fileops');

const out = (m) => { try { process.stdout.write(JSON.stringify(m) + '\n'); } catch (_) { /* parent gone */ } };
const die = (why) => { out({ type: 'fatal', reason: why }); process.exit(3); };

// refuse to run unconfined: the flag must be on and must not allow writing beyond the workspace
if (!process.permission || typeof process.permission.has !== 'function') die('the Node permission model is not active; refusing to start');
if (process.permission.has('fs.write', path.parse(process.cwd()).root) || process.permission.has('child')) die('the permission model is active but too wide; refusing to start');

let key = null, cfg = null;
const seen = new Set();
const cancelled = new Set();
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

const handleOrder = async (o) => {
  const reply = (r) => out(sign(key, Object.assign({ type: 'result', id: o.id, orderMac: o.mac, pid: process.pid }, r)));
  const t0 = Date.now();
  const fail = (code, message, stage) => reply({ ok: false, error: code, message, stage: stage || 'broker', ms: Date.now() - t0 });
  if (!verifyMac(key, o)) return fail('BAD_MAC', 'the work order is not authentic', 'auth');
  if (typeof o.id !== 'string' || typeof o.nonce !== 'string' || o.nonce.length < 16) return fail('BAD_ORDER', 'malformed work order', 'auth');
  if (seen.has(o.nonce)) return fail('REPLAY', 'this work order was already executed', 'auth');
  const now = Date.now();
  if (typeof o.expiresAt !== 'number' || typeof o.issuedAt !== 'number' || o.expiresAt < now || o.expiresAt - o.issuedAt > 120000 || o.issuedAt > now + 5000) return fail('EXPIRED', 'the work order has expired or has an invalid lifetime', 'auth');
  seen.add(o.nonce); if (seen.size > 10000) seen.delete(seen.values().next().value);
  if (o.op !== 'create' && o.op !== 'overwrite') return fail('BAD_OP', 'unsupported operation', 'auth');
  if (o.op === 'overwrite' && cfg.allowOverwrite !== true) return fail('OP_NOT_ALLOWED', 'overwrite is not enabled for this broker', 'auth');
  if (typeof o.content !== 'string' || sha(Buffer.from(o.content, 'utf8')) !== o.contentSha256) return fail('HASH_MISMATCH', 'the content does not match the approved hash', 'auth');
  if (cancelled.has(o.id)) { cancelled.delete(o.id); return fail('ABORTED', 'cancelled before it started', 'queue'); }
  try {
    const hooks = TEST && cfg.testDelay ? { beforeCommit: () => { if (cfg.testDelay.mode === 'busy') { const e = Date.now() + cfg.testDelay.ms; while (Date.now() < e) { /* uninterruptible work, as a slow disk would be */ } } } } : undefined;
    if (TEST && cfg.testDelay && cfg.testDelay.mode === 'sleep') { const end = Date.now() + cfg.testDelay.ms; while (Date.now() < end && !cancelled.has(o.id)) await new Promise((r) => setTimeout(r, 20)); }
    if (cancelled.has(o.id)) { cancelled.delete(o.id); return fail('ABORTED', 'cancelled before it started', 'queue'); }
    const res = safeWrite({ workspace: cfg.workspaceReal, path: o.path, content: o.content, mode: o.op, maxBytes: cfg.maxBytes, extensions: cfg.extensions, deadlineMs: cfg.deadlineMs, hooks, noFsync: true });
    reply({ ok: true, path: res.path, sha256: res.sha256, bytes: res.bytes, mode: res.mode, ms: Date.now() - t0 });
  } catch (e) { reply({ ok: false, error: String(e.code || 'ERROR'), message: String(e.message).slice(0, 300), stage: e.stage || 'write', ms: Date.now() - t0 }); }
};

lineReader(process.stdin, (line) => {
  let m; try { m = JSON.parse(line); } catch (_) { return die('unparseable input'); }
  if (m.type === 'hello') { try { handleHello(m); cfg.workspaceReal = fs.realpathSync.native(cfg.workspace).replace(/\\/g, '/'); } catch (e) { die('hello failed: ' + e.message); } return; }
  if (!key) return die('no hello');
  if (m.type === 'cancel') { if (verifyMac(key, m)) cancelled.add(String(m.id)); return; }
  if (m.type === 'ping') { if (verifyMac(key, m)) out(sign(key, { type: 'pong', n: m.n })); return; }
  if (m.type === 'order') { handleOrder(m).catch((e) => out({ type: 'fatal', reason: String(e.message) })); return; }
}, () => die('input frame too large'));
process.stdin.on('end', () => process.exit(0));

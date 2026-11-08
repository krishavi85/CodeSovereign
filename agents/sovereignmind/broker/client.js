'use strict';
const cp = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { sign, verifyMac, sha, lineReader } = require('./protocol');

/* M3.8 broker client (runs in the agent process). It starts the broker child confined by the Node permission model, authenticates every exchange, and
 * turns every failure into an error. THERE IS NO FALLBACK: if the broker cannot be started, is not confined, does not answer or crashes, the write is
 * reported as not done (code BROKER_UNAVAILABLE / BROKER_CRASHED / BROKER_TIMEOUT). The caller must never write the file itself.
 *
 * Deployment hook: `launcher({ command, args, options }) -> { command, args, options }` lets an installation wrap the child in a different operating-system
 * identity or sandbox (see docs/agents/M3_8_BROKER_IDENTITY_SETUP.md). Without a launcher the child runs as the same OS user as the agent, so the OS
 * boundary is NOT established; `status().isolation` says which case applies. */

const CHILD = path.join(__dirname, 'child.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function err(code, message, extra) { const e = new Error(message); e.code = code; return Object.assign(e, extra || {}); }

function createBrokerClient(o) {
  o = o || {};
  const workspace = o.workspace;
  const cfg = { workspace, maxBytes: o.maxBytes || 65536, extensions: o.extensions || ['.txt', '.md', '.json', '.csv'], allowOverwrite: o.allowOverwrite === true, deadlineMs: o.deadlineMs || 5000, tempKey: typeof o.tempKey === 'string' && o.tempKey.length >= 32 ? o.tempKey : undefined };
  const startTimeoutMs = o.startTimeoutMs || 8000, orderTtlMs = o.orderTtlMs || 30000, graceMs = o.cancelGraceMs || 500, maxRestarts = o.maxRestarts || 3;
  const nodePath = o.nodePath || process.execPath;
  const testEnv = o.testDelay ? { M38_TEST: '1' } : {};
  if (o.testDelay) cfg.testDelay = o.testDelay;
  let proc = null, key = null, ready = null, startedAt = null, starting = null, stopped = false;
  const pending = new Map(); // id -> { resolve, reject, timer }
  const restarts = []; const stats = { starts: 0, orders: 0, completed: 0, failed: 0, crashes: 0, lastStartMs: null, lastRttMs: null, lastError: null };
  let pongs = new Map();

  const fatal = (e) => { stats.lastError = String(e && e.message || e).slice(0, 200); };
  function failAll(e) { for (const [id, p] of pending) { clearTimeout(p.timer); p.reject(e); pending.delete(id); } for (const [, f] of pongs) f(null); pongs = new Map(); }

  async function start() {
    if (stopped) throw err('BROKER_UNAVAILABLE', 'the broker was stopped');
    if (ready && proc && proc.exitCode === null) return ready;
    if (starting) return starting;
    const now = Date.now();
    while (restarts.length && now - restarts[0] > 60000) restarts.shift();
    if (restarts.length >= maxRestarts) throw err('BROKER_UNAVAILABLE', 'the broker keeps failing to start (' + restarts.length + ' starts in the last minute); not retrying', { fatal: true });
    restarts.push(now);
    starting = new Promise((resolve, reject) => {
      const t0 = Date.now();
      let real; try { real = fs.realpathSync.native(workspace); } catch (_) { return reject(err('BROKER_UNAVAILABLE', 'the workspace does not exist')); }
      const args = ['--permission', '--allow-fs-read=' + real, '--allow-fs-write=' + real, '--allow-fs-read=' + __dirname, '--disallow-code-generation-from-strings', CHILD];
      let spec = { command: nodePath, args, options: { cwd: real, env: Object.assign({ SystemRoot: process.env.SystemRoot || '', windir: process.env.windir || '' }, testEnv), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true } };
      if (typeof o.launcher === 'function') spec = o.launcher(spec) || spec;
      let child;
      try { child = cp.spawn(spec.command, spec.args, spec.options); } catch (e) { return reject(err('BROKER_UNAVAILABLE', 'the broker could not be started: ' + e.message)); }
      proc = child; key = crypto.randomBytes(32); ready = null;
      let settled = false;
      const done = (e, v) => { if (settled) return; settled = true; clearTimeout(timer); e ? reject(e) : resolve(v); };
      const timer = setTimeout(() => { try { child.kill(); } catch (_) { /* */ } done(err('BROKER_UNAVAILABLE', 'the broker did not become ready in ' + startTimeoutMs + ' ms')); }, startTimeoutMs);
      let stderr = ''; child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-400); });
      child.on('error', (e) => { done(err('BROKER_UNAVAILABLE', 'the broker could not be started: ' + e.message)); });
      child.on('exit', (code, sig) => {
        if (proc === child) { proc = null; ready = null; }
        const e = err(settled ? 'BROKER_CRASHED' : 'BROKER_UNAVAILABLE', 'the broker process ended (' + (sig || 'exit ' + code) + ')' + (stderr ? ': ' + stderr.trim().slice(0, 160) : ''));
        if (settled) { stats.crashes++; failAll(e); } else done(e);
        fatal(e);
      });
      lineReader(child.stdout, (line) => {
        let m; try { m = JSON.parse(line); } catch (_) { return; }
        if (m.type === 'fatal') { fatal(m.reason); return done(err('BROKER_UNAVAILABLE', 'the broker refused to start: ' + m.reason)); }
        if (!verifyMac(key, m)) return; // anything not signed with this process's key is ignored
        if (m.type === 'ready') { if (!m.confined) return done(err('BROKER_UNAVAILABLE', 'the broker reports that it is not confined')); ready = m; stats.starts++; stats.lastStartMs = Date.now() - t0; startedAt = Date.now(); return done(null, m); }
        if (m.type === 'pong') { const f = pongs.get(m.n); if (f) { pongs.delete(m.n); f(m); } return; }
        if (m.type === 'result') { const p = pending.get(m.id); if (!p) return; pending.delete(m.id); clearTimeout(p.timer); p.resolve(m); }
      });
      child.stdin.on('error', () => { /* the exit handler reports it */ });
      child.stdin.write(JSON.stringify({ type: 'hello', key: key.toString('base64'), config: cfg }) + '\n');
    }).finally(() => { starting = null; });
    return starting;
  }

  /* spec: { op: 'create'|'overwrite', path (workspace-relative), content, opHash, approvalRef } -> broker result (verified) or throws */
  async function write(spec, opts) {
    opts = opts || {};
    if (opts.signal && opts.signal.aborted) throw err('ABORTED', 'cancelled before dispatch');
    await start(); // a failure here is a blocking error for the write
    const id = 'ord-' + crypto.randomBytes(6).toString('hex'), issuedAt = Date.now();
    const order = sign(key, { type: 'order', id, op: spec.op, path: spec.path, content: spec.content, contentSha256: sha(Buffer.from(spec.content, 'utf8')), opHash: String(spec.opHash || ''), bindingHash: String(spec.bindingHash || ''), approvalRef: spec.approvalRef || null, args: spec.args || null, issuedAt, expiresAt: issuedAt + orderTtlMs, nonce: crypto.randomBytes(16).toString('hex') });
    const isRec = spec.op === 'reconcile'; // maintenance orders are not counted as writes
    if (isRec) stats.reconciles = (stats.reconciles || 0) + 1; else stats.orders++;
    const proc0 = proc;
    return new Promise((resolve, reject) => {
      const hardMs = (cfg.deadlineMs || 5000) + 3000;
      const timer = setTimeout(() => { pending.delete(id); try { proc0 && proc0.kill(); } catch (_) { /* */ } if (!isRec) stats.failed++; reject(err('BROKER_TIMEOUT', 'the broker did not answer within ' + hardMs + ' ms and was terminated; the outcome is unknown', { outcomeUnknown: true })); }, hardMs);
      let abortTimer = null;
      const onAbort = () => {
        try { proc0.stdin.write(JSON.stringify(sign(key, { type: 'cancel', id })) + '\n'); } catch (_) { /* */ }
        abortTimer = setTimeout(() => { if (pending.has(id)) { pending.delete(id); clearTimeout(timer); try { proc0.kill(); } catch (_) { /* */ } if (!isRec) stats.failed++; reject(err('ABORTED', 'cancelled while the broker was writing; the broker was terminated and the outcome is unknown', { outcomeUnknown: true })); } }, graceMs);
      };
      if (opts.signal) opts.signal.addEventListener('abort', onAbort, { once: true });
      pending.set(id, { timer, reject: (e) => { clearTimeout(abortTimer); if (!isRec) stats.failed++; e.outcomeUnknown = true; reject(e); }, resolve: (m) => {
        clearTimeout(abortTimer);
        if (m.orderMac !== order.mac) { if (!isRec) stats.failed++; return reject(err('BROKER_PROTOCOL', 'the broker answered for a different order')); }
        if (!isRec) { if (m.ok) stats.completed++; else stats.failed++; }
        resolve(m);
      } });
      try { proc0.stdin.write(JSON.stringify(order) + '\n'); } catch (e) { pending.delete(id); clearTimeout(timer); if (!isRec) stats.failed++; reject(err('BROKER_CRASHED', 'the broker could not be reached: ' + e.message)); }
    });
  }

  /* M3.15: remove this installation's orphaned temp files (see fileops.reconcileTemps). args: { dryRun (default true), ageMs } -> the reconcile report */
  async function reconcile(args) {
    const r = await write({ op: 'reconcile', path: '.', content: '', args: Object.assign({ dryRun: !args || args.dryRun !== false }, args && Number.isFinite(Number(args.ageMs)) ? { ageMs: Number(args.ageMs) } : {}), opHash: '', bindingHash: '', approvalRef: '' });
    if (!r.ok) throw err(r.error || 'RECONCILE_FAILED', r.message || 'reconcile failed');
    return r.reconcile;
  }

  async function ping() {
    await start(); const n = 'p' + crypto.randomBytes(4).toString('hex'); const t0 = process.hrtime.bigint();
    const got = await new Promise((res) => { pongs.set(n, res); proc.stdin.write(JSON.stringify(sign(key, { type: 'ping', n })) + '\n'); setTimeout(() => res(null), 3000); });
    if (!got) throw err('BROKER_TIMEOUT', 'no answer to ping');
    stats.lastRttMs = Number(process.hrtime.bigint() - t0) / 1e6; return stats.lastRttMs;
  }

  async function stop() { stopped = true; const p = proc; if (p) { try { p.stdin.end(); } catch (_) { /* */ } await Promise.race([new Promise((r) => p.once('exit', r)), sleep(1500)]); try { if (p.exitCode === null) p.kill(); } catch (_) { /* */ } } proc = null; ready = null; }

  const api = {
    start, write, reconcile, ping, stop,
    status() { return { running: !!(proc && proc.exitCode === null && ready), pid: proc ? proc.pid : null, confined: !!(ready && ready.confined), isolation: typeof o.launcher === 'function' ? 'launcher-supplied (identity not verified by this module)' : 'process-separated, same OS identity, Node permission model (not an OS boundary)', workspace, limits: { maxBytes: cfg.maxBytes, deadlineMs: cfg.deadlineMs, extensions: cfg.extensions, allowOverwrite: cfg.allowOverwrite }, stats: Object.assign({}, stats), startedAt }; }
  };
  if (o.exposeTestApi === true) api.__test = { forge: (partial, signed) => { const base = Object.assign({ type: 'order', id: 'ord-' + crypto.randomBytes(6).toString('hex'), issuedAt: Date.now(), expiresAt: Date.now() + 30000, nonce: crypto.randomBytes(16).toString('hex'), opHash: 'x', approvalRef: null }, partial); if (base.content !== undefined && base.contentSha256 === undefined) base.contentSha256 = sha(Buffer.from(base.content, 'utf8')); return signed === false ? Object.assign({}, base, { mac: 'a'.repeat(64) }) : sign(key, base); }, send: (order) => new Promise((resolve) => { const p = { timer: setTimeout(() => { pending.delete(order.id); resolve({ timeout: true }); }, 4000), reject: (e) => resolve({ error: e.code }), resolve: (m) => resolve(m) }; pending.set(order.id, p); proc.stdin.write(JSON.stringify(order) + '\n'); }), pid: () => (proc ? proc.pid : null), kill: () => { if (proc) proc.kill(); }, proc: () => proc };
  return api;
}

module.exports = { createBrokerClient, CHILD };

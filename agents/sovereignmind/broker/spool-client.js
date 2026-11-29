'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { sign, verifyMac, sha } = require('./protocol');

/* M3.9 spool-mode broker client (design B), same interface as client.js. The broker runs as a different Windows account and is started by a scheduled task
 * the user may run but not edit; the agent never holds that account's password. Orders and results are files in a spool folder only the agent and the broker
 * account can reach (ACL), each additionally signed with a per-session key.
 *
 * `startTask()` / `stopTask()` are supplied by the deployment. Production (Windows): `schtasks /run /tn CodeSovereignBroker` and `schtasks /end /tn ...`.
 * Tests supply a same-user stand-in; `status().isolation` then says so. There is NO fallback: if the task cannot be started, or the broker does not
 * report ready, confined and fresh, the write fails (BROKER_UNAVAILABLE) and this process never writes the file itself.
 *
 * `requireDedicatedIdentity: true` (set it in production) additionally refuses a broker whose status does not carry `identity: 'dedicated'` as declared by
 * the deployment (see `identityCheck`); with it set, a same-user stand-in can never be used by accident. */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const err = (code, message, extra) => Object.assign(new Error(message), { code }, extra || {});
const ORD = /^ord-[0-9a-f]{12}$/;

function verifyManifest(installDir, manifestFile) {
  // manifestFile lines: "<sha256>  <name>"; every listed file in installDir must match, and nothing else executable may be listed as missing
  let lines; try { lines = fs.readFileSync(manifestFile, 'utf8').split(/\r?\n/).filter(Boolean); } catch (_) { return { ok: false, reason: 'the install manifest cannot be read' }; }
  if (!lines.length) return { ok: false, reason: 'the install manifest is empty' };
  for (const l of lines) {
    const m = l.match(/^([0-9a-f]{64})\s+(\S+)$/i); if (!m) return { ok: false, reason: 'malformed manifest line' };
    let h; try { h = sha(fs.readFileSync(path.join(installDir, m[2]))); } catch (_) { return { ok: false, reason: 'installed file missing: ' + m[2] }; }
    if (h !== m[1].toLowerCase()) return { ok: false, reason: 'installed file does not match the manifest: ' + m[2] };
  }
  return { ok: true };
}

function createSpoolBrokerClient(o) {
  o = o || {};
  const spool = o.spool;
  if (!spool || typeof o.startTask !== 'function') throw new Error('createSpoolBrokerClient needs a spool folder and a startTask function');
  const pollMs = o.pollMs || 20, readyTimeoutMs = o.readyTimeoutMs || 15000, orderTtlMs = o.orderTtlMs || 30000, graceMs = o.cancelGraceMs || 500, maxRestarts = o.maxRestarts || 3, staleMs = o.staleMs || 5000, deadlineHintMs = o.deadlineMs || 5000;
  const stats = { starts: 0, taskStarts: 0, orders: 0, completed: 0, failed: 0, crashes: 0, lastStartMs: null, lastRttMs: null, lastError: null };
  const restarts = [];
  let session = null, ready = null, stopped = false, starting = null;
  const p = (...a) => path.join(spool, ...a);
  const atomic = (file, obj) => { const tmp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + process.pid + '.' + crypto.randomBytes(3).toString('hex') + '.tmp'); fs.writeFileSync(tmp, JSON.stringify(obj)); fs.renameSync(tmp, file); };
  const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };
  const status = () => { if (!session) return null; const s = readJson(p('status.json')); return s && s.type === 'ready' && verifyMac(session.key, s) && s.sessionId === session.id ? s : null; };
  const fresh = (s) => !!s && Date.now() - s.ts < staleMs;

  async function start() {
    if (stopped) throw err('BROKER_UNAVAILABLE', 'the broker was stopped');
    if (session && ready && fresh(status())) return ready;
    if (starting) return starting;
    starting = (async () => {
      const t0 = Date.now();
      if (o.installDir && o.manifestFile) { const m = verifyManifest(o.installDir, o.manifestFile); if (!m.ok) throw err('BROKER_UNAVAILABLE', 'the installed broker failed its integrity check: ' + m.reason, { fatal: true }); }
      for (const d of ['in', 'out', 'ctl']) { try { fs.mkdirSync(p(d), { recursive: true }); } catch (e) { throw err('BROKER_UNAVAILABLE', 'the spool folder is not usable: ' + e.message); } }
      for (const d of ['in', 'out', 'ctl']) for (const f of fs.readdirSync(p(d))) { try { fs.unlinkSync(p(d, f)); } catch (_) { /* leftovers of an earlier session */ } }
      session = { id: 'ses-' + crypto.randomBytes(6).toString('hex'), key: crypto.randomBytes(32) };
      try { fs.unlinkSync(p('status.json')); } catch (_) { /* none */ }
      atomic(p('session.json'), { sessionId: session.id, key: session.key.toString('base64') });
      // a broker that is already running picks the new session up by itself; otherwise the deployment starts it
      let s = null;
      const wait = async (ms) => { const end = Date.now() + ms; while (Date.now() < end) { s = status(); if (fresh(s)) return true; await sleep(50); } return false; };
      if (!(await wait(700))) {
        const now = Date.now(); while (restarts.length && now - restarts[0] > 60000) restarts.shift();
        if (restarts.length >= maxRestarts) throw err('BROKER_UNAVAILABLE', 'the broker keeps failing to start (' + restarts.length + ' starts in the last minute); not retrying', { fatal: true });
        restarts.push(now);
        try { await o.startTask(); stats.taskStarts++; } catch (e) { throw err('BROKER_UNAVAILABLE', 'the broker task could not be started: ' + String(e && e.message || e).slice(0, 160)); }
        if (!(await wait(readyTimeoutMs))) throw err('BROKER_UNAVAILABLE', 'the broker did not report ready within ' + readyTimeoutMs + ' ms');
      }
      if (!s.confined) throw err('BROKER_UNAVAILABLE', 'the broker reports that it is not confined');
      if (o.requireDedicatedIdentity === true) {
        const idc = typeof o.identityCheck === 'function' ? await o.identityCheck(s) : { ok: false, reason: 'no identity check is configured' };
        if (!idc || idc.ok !== true) throw err('BROKER_UNAVAILABLE', 'a dedicated broker identity is required and could not be confirmed: ' + String(idc && idc.reason || 'unknown').slice(0, 160), { fatal: true });
      }
      ready = s; stats.starts++; stats.lastStartMs = Date.now() - t0; return s;
    })().finally(() => { starting = null; });
    return starting;
  }

  async function write(spec, opts) {
    opts = opts || {};
    if (opts.signal && opts.signal.aborted) throw err('ABORTED', 'cancelled before dispatch');
    for (let attempt = 0; ; attempt++) {
      await start();
      const id = 'ord-' + crypto.randomBytes(6).toString('hex'), issuedAt = Date.now();
      const order = build(spec, id, issuedAt);
      if (spec.op === 'reconcile') stats.reconciles = (stats.reconciles || 0) + 1; else stats.orders++; // maintenance orders are not counted as writes
      atomic(p('in', id + '.json'), order);
      try { return await waitResult(id, order, opts, deadlineHintMs + 3000); }
      catch (e) {
        // the order was still in the inbox when the broker was found dead: it was never read, so nothing happened and one restart-and-resubmit is safe
        if (e.code === 'BROKER_NOT_RUNNING' && attempt === 0) { ready = null; continue; }
        throw e.code === 'BROKER_NOT_RUNNING' ? err('BROKER_UNAVAILABLE', 'the broker is not running and could not be restarted; the order was not executed') : e;
      }
    }
  }

  function build(spec, id, issuedAt) {
    return sign(session.key, { type: 'order', id, op: spec.op, path: spec.path, content: spec.content, contentSha256: sha(Buffer.from(spec.content, 'utf8')), args: spec.args && typeof spec.args === 'object' ? spec.args : null, opHash: String(spec.opHash || ''), bindingHash: String(spec.bindingHash || ''), approvalRef: spec.approvalRef || null, issuedAt, expiresAt: issuedAt + orderTtlMs, nonce: crypto.randomBytes(16).toString('hex') });
  }

  function waitResult(id, order, opts, hardMs) {
    return new Promise((resolve, reject) => {
      const t0 = Date.now(); let aborted = false, abortAt = 0, done = false;
      const finish = (fn, v) => { if (done) return; done = true; clearInterval(iv); fn(v); };
      const onAbort = () => { aborted = true; abortAt = Date.now(); try { atomic(p('ctl', 'cancel-' + id), sign(session.key, { type: 'cancel', id })); } catch (_) { /* */ } };
      if (opts && opts.signal) opts.signal.addEventListener('abort', onAbort, { once: true });
      const iv = setInterval(async () => {
        const r = readJson(p('out', id + '.json'));
        if (r && r.type === 'result' && verifyMac(session.key, r)) {
          try { fs.unlinkSync(p('out', id + '.json')); } catch (_) { /* */ }
          if (r.orderMac !== order.mac) { stats.failed++; return finish(reject, err('BROKER_PROTOCOL', 'the broker answered for a different order')); }
          if (r.ok) stats.completed++; else stats.failed++;
          return finish(resolve, r);
        }
        const s = status();
        if (!fresh(s) && Date.now() - t0 > staleMs) { if (fs.existsSync(p('in', id + '.json'))) { try { fs.unlinkSync(p('in', id + '.json')); } catch (_) { /* */ } stats.crashes++; return finish(reject, err('BROKER_NOT_RUNNING', 'the broker stopped reporting before it read the order')); } stats.failed++; stats.crashes++; return finish(reject, err('BROKER_CRASHED', 'the broker stopped reporting while the write was in progress; the outcome is unknown', { outcomeUnknown: true })); }
        if (aborted && Date.now() - abortAt > graceMs) { stats.failed++; try { if (o.stopTask) await o.stopTask(); } catch (_) { /* */ } return finish(reject, err('ABORTED', 'cancelled while the broker was writing; the broker task was stopped and the outcome is unknown', { outcomeUnknown: true })); }
        if (Date.now() - t0 > hardMs) { stats.failed++; try { if (o.stopTask) await o.stopTask(); } catch (_) { /* */ } return finish(reject, err('BROKER_TIMEOUT', 'the broker did not answer within ' + hardMs + ' ms; the outcome is unknown', { outcomeUnknown: true })); }
      }, pollMs);
    });
  }

  async function ping() {
    await start(); const n = crypto.randomBytes(4).toString('hex'), name = 'png-' + n; const t0 = process.hrtime.bigint();
    atomic(p('in', name + '.json'), sign(session.key, { type: 'ping', n }));
    const end = Date.now() + 3000;
    while (Date.now() < end) { const r = readJson(p('out', name + '.json')); if (r && r.type === 'pong' && verifyMac(session.key, r) && r.n === n) { try { fs.unlinkSync(p('out', name + '.json')); } catch (_) { /* */ } stats.lastRttMs = Number(process.hrtime.bigint() - t0) / 1e6; return stats.lastRttMs; } await sleep(5); }
    throw err('BROKER_TIMEOUT', 'no answer to ping');
  }

  async function stop() {
    stopped = true;
    if (session) { try { atomic(p('ctl', 'stop'), sign(session.key, { type: 'stop' })); } catch (_) { /* */ } await sleep(150); try { if (o.stopTask) await o.stopTask(); } catch (_) { /* */ } }
    ready = null;
  }

  /* M3.15 follow-up: remove this installation's orphaned temp files through the broker (same order path as a write; limits and the temp key come from the broker's administrator-owned config, never from the order). args: { dryRun (default true), ageMs } */
  async function reconcile(args) {
    const r = await write({ op: 'reconcile', path: '.', content: '', args: Object.assign({ dryRun: !args || args.dryRun !== false }, args && Number.isFinite(Number(args.ageMs)) ? { ageMs: Number(args.ageMs) } : {}), opHash: '', bindingHash: '', approvalRef: '' });
    if (!r.ok) throw err(r.error || 'RECONCILE_FAILED', r.message || 'reconcile failed');
    return r.reconcile;
  }

  const api = {
    mode: 'spool',
    start, write, reconcile, ping, stop,
    status() { const s = session ? status() : null; return { running: !!(s && fresh(s)), pid: s ? s.pid : null, confined: !!(s && s.confined), isolation: o.requireDedicatedIdentity === true ? 'dedicated identity required (spool mode)' : (o.isolationLabel || 'spool mode; identity not verified by this module'), workspace: s ? s.workspace : null, limits: s ? s.limits : null, stats: Object.assign({}, stats), startedAt: s ? s.startedAt : null }; }
  };
  if (o.exposeTestApi === true) api.__test = { forge: (partial, signed) => { const base = Object.assign({ type: 'order', id: 'ord-' + crypto.randomBytes(6).toString('hex'), issuedAt: Date.now(), expiresAt: Date.now() + 30000, nonce: crypto.randomBytes(16).toString('hex'), opHash: 'x', approvalRef: null }, partial); if (base.content !== undefined && base.contentSha256 === undefined) base.contentSha256 = sha(Buffer.from(base.content, 'utf8')); return signed === false ? Object.assign({}, base, { mac: 'a'.repeat(64) }) : sign(session.key, base); }, send: (order) => { atomic(p('in', order.id + '.json'), order); return waitResult(order.id, order, {}, 6000).catch((e) => ({ error: e.code })); }, spool: () => spool, session: () => session };
  return api;
}

module.exports = { createSpoolBrokerClient, verifyManifest };

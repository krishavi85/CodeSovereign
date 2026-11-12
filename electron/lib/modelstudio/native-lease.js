'use strict';
/* The native coding agent and the shared compute lease (DB-5.6, condition C2 of the DB-5.4 review).
 *
 * All of the native agent's model traffic already passes through ONE place in the main process (the `ai:request` / `ai:stream` handlers, i.e. aihost.request).
 * This module wraps that call: a request that INFERS on a local model runtime takes the same exclusive compute lease that Dual-Brain generations and Model
 * Studio training jobs take, for the duration of the request. So the native agent cannot compute at the same time as either of them, and they cannot compute
 * while it does. Several native requests at once share ONE lease (reference counted); the lease is released when the last one ends, on every exit path.
 *
 * What it deliberately does NOT do: no memory admission and no refusal because of other loaded models (the native agent worked that way before and its
 * users must not be locked out of an ordinary chat); it adds exclusivity only. It never unloads or swaps anything. A caller that cannot get the lease waits a
 * bounded time, then gets a plain error object ({ ok:false, code:'LEASE_BUSY', error }), never a hang.
 * It applies only while Dual-Brain or Model Studio is turned on (nothing else uses the lease; the registry is not even opened otherwise), only to loopback
 * model runtimes (not to cloud providers, not to the OmniRoute gateway), and only to inference calls (not to /api/tags, /api/version, /api/ps...).
 * No new IPC, no new capability: it only delays or declines a request the agent was already allowed to make. */
const OWNER = 'native-agent';
const GATEWAY_PORTS = new Set(['20128']);                        // OmniRoute fans out to cloud providers: no local model memory is involved
const INFER_PATH = /^\/(api\/(chat|generate|embed|embeddings)|v1\/(chat\/completions|completions|embeddings))$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createNativeLease(o) {
  const enabled = o.enabled || (() => false);
  const getLeases = o.getLeases;                                  // () => a compute-lease instance over the shared registry (opened lazily, only when enabled)
  const waitMs = o.waitMs == null ? 60000 : o.waitMs;
  const pollMs = o.pollMs || 150;
  let held = null; let count = 0;                                 // the single native lease and how many native requests use it right now
  const stats = { leased: 0, waited: 0, refused: 0, passedThrough: 0 };

  function applies(req) {
    if (!enabled()) return false;
    let u; try { u = new URL(String(req && req.url)); } catch (_) { return false; }
    if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(u.hostname)) return false;
    if (GATEWAY_PORTS.has(u.port)) return false;
    if (String((req && req.method) || 'GET').toUpperCase() !== 'POST') return false;
    return INFER_PATH.test(u.pathname);
  }

  async function take(cancelled) {
    if (held) { count++; return true; }                            // another native request already holds it: share
    const leases = getLeases(); const end = Date.now() + waitMs; let waited = false;
    for (;;) {
      if (cancelled && cancelled()) { const e = new Error('aborted'); e.code = 'ABORTED'; throw e; }   // the person pressed Stop while it was waiting
      if (held) { count++; return true; }
      try { const l = leases.claimSync({ kind: 'inference', ownerId: OWNER, estMb: 0 }); held = { leases, leaseId: l.leaseId }; count = 1; stats.leased++; if (waited) stats.waited++; return true; }
      catch (e) {
        if (e && e.code === 'LEASE_BUSY' && Date.now() < end) { waited = true; await sleep(pollMs); continue; }
        throw e;
      }
    }
  }
  function give() {
    count = Math.max(0, count - 1);
    if (count === 0 && held) { const h = held; held = null; try { h.leases.release(h.leaseId, 'native request finished'); } catch (_) { /* registry closing */ } }
  }

  /* run(req, fn): fn() is the real request. Returns fn()'s result, or { ok:false, code:'LEASE_BUSY', error } when the lease could not be had in time. */
  async function run(req, fn, opts) {
    if (!applies(req)) { stats.passedThrough++; return fn(); }
    try { await take(opts && opts.cancelled); }
    catch (e) {
      if (e && e.code === 'ABORTED') return { ok: false, error: 'aborted' };       // same shape the proxy returns for an aborted request
      stats.refused++;
      if (e && e.code === 'LEASE_BUSY') return { ok: false, code: 'LEASE_BUSY', error: 'Another local model job (Dual-Brain or training) is using the machine right now, so this request was not sent. Try again when it has finished. (' + String(e.message).slice(0, 120) + ')' };
      return { ok: false, code: 'LEASE_ERROR', error: 'the compute lease could not be taken: ' + String(e && e.message).slice(0, 120) };
    }
    try { return await fn(); } finally { give(); }
  }
  return { applies, run, stats, holding: () => !!held, count: () => count, OWNER };
}

module.exports = { createNativeLease, OWNER, INFER_PATH };

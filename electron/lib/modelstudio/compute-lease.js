'use strict';
/* The compute-lease authority, shared by Model Studio (training jobs) and Dual-Brain (model generations). At most ONE heavy computation holds the
 * machine at a time: the database has a unique index over active leases, so two callers cannot both win even if this code were bypassed.
 * Admission for inference uses memory MEASURED at the moment of the request, a fixed floor that is always left to the rest of the computer, and
 * refuses (never silently downgrades, swaps or unloads someone else's model). A caller that cannot get the lease may WAIT a bounded time. */
const crypto = require('crypto');

const FLOOR_MB = 4096;
const BOOT = new Date().toISOString();                 // leases older than this process were left by a previous one
const err = (code, msg) => { const e = new Error(msg); e.code = code; return e; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createLeases({ db, audit, clock, measureFreeMb, foreignModels }) {
  const iso = () => new Date((clock || Date.now)()).toISOString();
  const id = () => 'lease_' + crypto.randomBytes(8).toString('hex');
  const active = () => db.get("SELECT * FROM compute_leases WHERE state = 'active'") || null;
  const refuse = (kind, owner, model, est, free, code, reason) => {
    db.run("INSERT INTO compute_leases(lease_id, kind, owner_id, model_key, est_memory_mb, measured_free_mb, state, reason, acquired_at, released_at) VALUES (?,?,?,?,?,?,?,?,?,?)", id(), kind, owner, model || null, est, free, 'refused', code + ': ' + reason, iso(), iso());
    audit.append('system', 'compute.lease.refused', 'lease', owner, { kind, code, model: model || null });
    throw err(code, reason);
  };
  function insertActive(kind, ownerId, modelKey, estMb, free) {
    const lid = id();
    try { db.run("INSERT INTO compute_leases(lease_id, kind, owner_id, model_key, est_memory_mb, measured_free_mb, state, acquired_at) VALUES (?,?,?,?,?,?,?,?)", lid, kind, ownerId, modelKey || null, estMb, free, 'active', iso()); }
    catch (e) { if (/UNIQUE/i.test(e.message)) { const cur = active(); throw err('LEASE_BUSY', 'the compute lease is held by ' + (cur ? cur.kind + ' ' + cur.owner_id : 'another job')); } throw e; }
    audit.append('system', 'compute.lease.acquired', 'lease', lid, { kind, owner: ownerId, model: modelKey || null, estMb, freeMb: free });
    return { leaseId: lid };
  }
  /* inference admission (async: measures memory, checks for models loaded by others); waitMs > 0 waits for a busy lease */
  async function acquire({ kind, ownerId, modelKey, estMb, waitMs }) {
    const end = Date.now() + (waitMs || 0);
    for (;;) {
      const free = await measureFreeMb();
      if (free == null) refuse(kind, ownerId, modelKey, estMb, null, 'BLOCKED_RESOURCE', 'free memory could not be measured');
      if (free - estMb < FLOOR_MB) refuse(kind, ownerId, modelKey, estMb, free, 'BLOCKED_RESOURCE', 'needs about ' + estMb + ' MB but only ' + free + ' MB is free (' + FLOOR_MB + ' MB are always kept for the rest of the computer)');
      if (active() && Date.now() < end) { await sleep(150); continue; }
      const foreign = foreignModels ? await foreignModels() : [];
      if (foreign.length) refuse(kind, ownerId, modelKey, estMb, free, 'FOREIGN_MODEL_LOADED', 'another program has a model loaded (' + foreign.slice(0, 3).join(', ') + '); nothing was unloaded');
      try { return insertActive(kind, ownerId, modelKey, estMb, free); }
      catch (e) { if (e.code === 'LEASE_BUSY' && Date.now() < end) { await sleep(150); continue; } throw e; }
    }
  }
  /* synchronous claim for a job whose worker is a fixed program (the mock training worker): no memory admission here, only exclusivity */
  const claimSync = ({ kind, ownerId, estMb }) => insertActive(kind, ownerId, null, estMb || 0, null);
  function release(leaseId, reason) {
    const r = db.get("SELECT state FROM compute_leases WHERE lease_id = ?", leaseId);
    if (!r || r.state !== 'active') return false;
    db.run("UPDATE compute_leases SET state = 'released', released_at = ?, reason = COALESCE(?, reason) WHERE lease_id = ?", iso(), reason || null, leaseId);
    audit.append('system', 'compute.lease.released', 'lease', leaseId, { reason: reason || 'done' });
    return true;
  }
  // after a restart nothing from the PREVIOUS process can still be computing: release only leases older than this process
  function recover() { const a = active(); if (a && a.acquired_at < BOOT) { release(a.lease_id, 'recovered after restart'); return a.lease_id; } return null; }
  return { acquire, claimSync, release, active, recover, FLOOR_MB };
}

module.exports = { createLeases, FLOOR_MB };

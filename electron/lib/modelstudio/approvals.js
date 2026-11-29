'use strict';
/* Approvals: every privileged operation of a training job (model download, training-data access, subprocess execution, resource
 * budget, output location) needs its own approval, and each approval is
 *   - BOUND to the exact job parameters (params_hash = sha256 of the canonical parameters), so changing any parameter invalidates it;
 *   - GRANTED only after a native confirmation dialog that the main process builds from the STORED parameters (the page cannot
 *     grant, and cannot choose what the dialog says);
 *   - SINGLE-USE (consumed when a job is created from it) and time-limited;
 *   - kept as evidence (the database refuses to edit its parameters or delete it).
 * Nothing here is inherited from SovereignMind or SovereignClaw: those agents have no path to this module. */
const crypto = require('crypto');
const { canonicalJson } = require('./dataset/normalize');
const { APPROVAL_SCOPES } = require('./constants');

const TTL_MS = 30 * 60 * 1000;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const rid = () => 'apr_' + crypto.randomBytes(8).toString('hex');

const paramsHashOf = (params) => sha(canonicalJson(params));

function summarize(scope, p) {
  const b = p.budget;
  switch (scope) {
    case 'model_download': return 'Download the weights of "' + p.baseModelId + '" (nothing is downloaded by this build).';
    case 'training_data_access': return 'Let the worker read dataset "' + p.datasetName + '" (' + p.datasetId + ', manifest ' + p.datasetManifestHash.slice(0, 12) + ', ' + p.datasetExamples + ' examples).';
    case 'subprocess_execution': return 'Start ONE worker process for the "' + p.adapter + '" adapter. The program is fixed inside the application; it is not chosen by the page.';
    case 'resource_budget': return 'Allow up to ' + b.maxSteps + ' steps, ' + b.maxMinutes + ' minutes, ' + b.maxDiskMB + ' MB of disk and ' + b.maxRamGB + ' GB of memory; the job is stopped if it goes over.';
    case 'output_location': return 'Let the worker write results ONLY inside "' + p.outputRel + '" in the Model Studio folder.';
    default: return (p.summaries && p.summaries[scope]) || scope;
  }
}

function createApprovals({ db, audit, confirm, ttlMs }) {
  const ttl = ttlMs == null ? TTL_MS : ttlMs;
  const nowIso = () => db.now();
  const inflight = new Set();            // one dialog per request at a time
  function record(hash, decision, source, ev, pending) {
    ev = ev || {};
    db.run('INSERT INTO approval_decisions(params_hash, decision, source, dialog_id, outcome, shown_at, answered_at, elapsed_ms, response, checkbox, scopes, approval_ids, decided_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', hash, decision, source, ev.dialogId || null, ev.outcome || null, ev.shownAt || null, ev.answeredAt || null, ev.elapsedMs == null ? null : ev.elapsedMs, ev.response == null ? null : ev.response, ev.checkbox == null ? null : (ev.checkbox ? 1 : 0), JSON.stringify(pending.map((r) => r.action)), JSON.stringify(pending.map((r) => r.approval_id)), nowIso());
  }

  // create (or return) the pending approvals for these exact parameters
  function prepare(params, scopes) {
    const hash = paramsHashOf(params);
    return db.tx(() => {
      const out = [];
      for (const scope of scopes) {
        let row = db.get("SELECT * FROM approvals WHERE params_hash = ? AND action = ? AND consumed_job_id IS NULL AND state IN ('pending','granted') ORDER BY requested_at DESC LIMIT 1", hash, scope);
        if (row && row.state === 'granted' && row.expires_at && row.expires_at <= nowIso()) row = null;
        if (!row) {
          const id = rid();
          db.run('INSERT INTO approvals(approval_id, subject_type, subject_id, action, state, requested_by, requested_at, params_hash, params_json) VALUES (?,?,?,?,?,?,?,?,?)', id, 'job_request', hash.slice(0, 16), scope, 'pending', 'user', nowIso(), hash, JSON.stringify(params));
          audit.append('user', 'approval.request', 'approval', id, { scope, params: hash.slice(0, 16) });
          row = db.get('SELECT * FROM approvals WHERE approval_id = ?', id);
        }
        out.push({ approvalId: row.approval_id, scope, state: row.state, summary: summarize(scope, params) });
      }
      return { paramsHash: hash, approvals: out };
    });
  }

  /* decision for ALL pending approvals of one request. A grant needs the native confirmation; a denial does not. */
  async function decide(paramsHash, decision) {
    const pending = db.all("SELECT * FROM approvals WHERE params_hash = ? AND state = 'pending'", paramsHash);
    if (!pending.length) { const e = new Error('nothing is waiting for approval for these parameters'); e.code = 'NO_PENDING_APPROVAL'; throw e; }
    const params = JSON.parse(pending[0].params_json);                      // built from what was STORED, never from the page
    if (decision === 'denied') {
      db.tx(() => { for (const r of pending) db.run("UPDATE approvals SET state = 'denied', decided_by = 'user', decided_at = ? WHERE approval_id = ?", nowIso(), r.approval_id); record(paramsHash, 'denied', 'user_denial', { outcome: 'denied_by_user' }, pending); audit.append('user', 'approval.denied', 'approval', paramsHash.slice(0, 16), { scopes: pending.map((r) => r.action) }); });
      return { decided: 'denied', scopes: pending.map((r) => r.action) };
    }
    if (typeof confirm !== 'function') { record(paramsHash, 'declined', 'no_confirmation', { outcome: 'no_confirmation_available' }, pending); const e = new Error('no native confirmation is available, so nothing can be approved'); e.code = 'NO_CONFIRMATION'; throw e; }
    if (inflight.has(paramsHash)) { const e = new Error('an approval dialog for these settings is already open'); e.code = 'DIALOG_ALREADY_OPEN'; throw e; }
    inflight.add(paramsHash);
    const detail = pending.map((r) => '• ' + r.action.replace(/_/g, ' ') + ': ' + summarize(r.action, params)).join('\n');
    let answer;
    const learning = pending.every((r) => /^learning_/.test(r.action));      // the wording must match what is being approved
    const dual = !learning && pending.every((r) => /^dual_/.test(r.action));
    const gpu = !learning && !dual && pending.every((r) => /^gpu_/.test(r.action));
    const copy = gpu ? { title: 'Approve Kaggle upload?', message: 'Approve this ONE upload with exactly these settings?' } : dual ? { title: 'Approve Dual-Brain request?', message: 'Approve this for ONE use with exactly these settings?' } : learning ? { title: 'Approve learning permission?', message: 'Approve this for ONE use with exactly these settings?' } : { title: 'Approve training job permissions?', message: 'Approve these permissions for ONE job with exactly these settings?' };
    try { answer = await confirm({ title: copy.title, message: copy.message, detail: detail + '\n\nEach approval works once, for these exact settings, for 30 minutes.' }); }
    catch (_) { answer = { granted: false, evidence: { source: 'native_dialog', outcome: 'error' } }; }
    finally { inflight.delete(paramsHash); }
    // a bare boolean can only come from a test double injected into create(); the native dialog returns { granted, evidence }
    const granted = typeof answer === 'boolean' ? answer === true : !!answer && answer.granted === true;
    const ev = typeof answer === 'boolean' ? { source: 'injected_confirm', outcome: answer ? 'approved' : 'denied_button' } : (answer && answer.evidence) || {};
    const source = ev.source === 'native_dialog' ? 'native_dialog' : 'injected_confirm';
    if (!granted) { record(paramsHash, 'declined', source, ev, pending); audit.append('user', 'approval.declined', 'approval', paramsHash.slice(0, 16), { outcome: ev.outcome || 'declined', dialog: ev.dialogId || null, response: ev.response === undefined ? null : ev.response, checkbox: ev.checkbox === undefined ? null : ev.checkbox, elapsedMs: ev.elapsedMs === undefined ? null : ev.elapsedMs }); return { decided: 'declined', scopes: pending.map((r) => r.action), outcome: ev.outcome || 'declined' }; }
    const expires = new Date(Date.parse(nowIso()) + ttl).toISOString();
    db.tx(() => { for (const r of pending) db.run("UPDATE approvals SET state = 'granted', decided_by = 'user', decided_at = ?, expires_at = ? WHERE approval_id = ? AND state = 'pending'", nowIso(), expires, r.approval_id); record(paramsHash, 'granted', source, ev, pending); audit.append('user', 'approval.granted', 'approval', paramsHash.slice(0, 16), { scopes: pending.map((r) => r.action), expires, source, dialog: ev.dialogId || null, elapsedMs: ev.elapsedMs == null ? null : ev.elapsedMs }); });
    return { decided: 'granted', scopes: pending.map((r) => r.action), expires, outcome: ev.outcome || 'approved', source };
  }

  // which required scopes have a granted, unexpired, unused approval for exactly this parameter hash?
  function missing(paramsHash, scopes) {
    const out = [];
    for (const scope of scopes) {
      const row = db.get("SELECT approval_id, expires_at FROM approvals WHERE params_hash = ? AND action = ? AND state = 'granted' AND consumed_job_id IS NULL ORDER BY decided_at DESC LIMIT 1", paramsHash, scope);
      if (!row) out.push({ scope, why: 'no approval for these exact settings (missing, denied, already used, or the settings changed)' });
      else if (row.expires_at <= nowIso()) out.push({ scope, why: 'the approval expired' });
    }
    return out;
  }
  function consume(paramsHash, scopes, jobId) {
    for (const scope of scopes) {
      const row = db.get("SELECT approval_id FROM approvals WHERE params_hash = ? AND action = ? AND state = 'granted' AND consumed_job_id IS NULL AND expires_at > ? ORDER BY decided_at DESC LIMIT 1", paramsHash, scope, nowIso());
      if (!row) { const e = new Error('approval for ' + scope + ' is no longer available'); e.code = 'APPROVAL_UNAVAILABLE'; throw e; }
      db.run('UPDATE approvals SET consumed_job_id = ? WHERE approval_id = ?', jobId, row.approval_id);
    }
    audit.append('system', 'approval.consume', 'job', jobId, { scopes });
  }
  const list = () => db.all('SELECT approval_id, action AS scope, state, requested_at, decided_at, expires_at, consumed_job_id, params_hash FROM approvals ORDER BY requested_at DESC LIMIT 100').map((r) => Object.assign(r, { params_hash: r.params_hash ? r.params_hash.slice(0, 16) : null }));

  const decisions = () => db.all('SELECT decision_id, substr(params_hash,1,16) AS params, decision, source, dialog_id, outcome, shown_at, answered_at, elapsed_ms, response, checkbox, scopes, decided_at FROM approval_decisions ORDER BY decision_id DESC LIMIT 100');
  return { prepare, decide, missing, consume, list, decisions, summarize, paramsHashOf, SCOPES: APPROVAL_SCOPES };
}

module.exports = { createApprovals, paramsHashOf, summarize, TTL_MS };

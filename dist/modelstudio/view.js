/* =====================================================================
   modelstudio/view.js - pure HTML rendering for the (experimental, off-by-default) Sovereign Model Studio screen.
   No DOM access and no IPC here: every function takes plain data and returns a string, so it can be unit-tested in Node. Everything
   that came from the main process or from a folder name is escaped. This screen only DISPLAYS what the main process reports; it
   cannot start training (there is none in this build) and it never shows or sends a file path.
   ===================================================================== */
(function (root) {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }

  var BANNER = 'Foundation, Dataset Factory and a job control plane with a mock worker. Real training, evaluation and deployment are NOT available in this build. ' +
    'These are application-level controls, not operating-system isolation.';

  function settingsCardHtml(st) {
    var on = !!(st && st.enabled);
    return '<div class="card" id="msSettingsCard"><h3>Model Studio <span class="ms-chip">experimental</span></h3>' +
      '<p class="ms-muted">Prepare and verify training datasets from folders you choose. Off by default. ' + esc('No training exists in this build.') + '</p>' +
      '<label class="ms-row"><input type="checkbox" data-ms="toggle"' + (on ? ' checked' : '') + '> Turn on Model Studio</label></div>';
  }

  function hostHtml(cap) {
    if (!cap) return '<p class="ms-muted">Checking this computer…</p>';
    var h = cap.host || {}; var c = cap.classification || {};
    var rows = (c.tiers || []).map(function (t) { return '<li>' + esc(t.label) + ': <b>' + (t.capable ? 'yes' : 'no') + '</b></li>'; }).join('');
    return '<div class="ms-box"><div class="ms-h">This computer</div>' +
      '<div class="ms-muted">' + esc([h.cpu, h.cores ? h.cores + ' threads' : '', h.ramGB ? h.ramGB + ' GB RAM' : '', h.gpu ? 'GPU: ' + h.gpu : 'no GPU detected'].filter(Boolean).join(' · ')) + '</div>' +
      '<ul class="ms-list">' + rows + '</ul>' +
      (cap.allowed ? '' : '<div class="ms-warn" role="status"><b>Not capable of fine-tuning a 9B model.</b> ' + esc((cap.remediation || []).join(' ')) + '</div>') + '</div>';
  }

  function datasetRow(d) {
    var sp = d.splits || {};
    var counts = Object.keys(sp).map(function (k) { return k + ' ' + sp[k]; }).join(' · ');
    return '<tr><td>' + esc(d.name) + '</td><td>' + esc(d.role === 'sealed_eval' ? 'sealed evaluation' : 'training') + '</td><td>' + esc(d.example_count) + '</td><td>' + esc(counts) + '</td>' +
      '<td><button class="cs-btn" data-ms="verify" data-id="' + esc(d.dataset_id) + '">Verify</button></td></tr>';
  }

  function importHtml(st) {
    var pend = (st.pending || []).map(function (p) { return '<li>' + esc(p.displayName) + ' <button class="cs-btn" data-ms="unpick" data-id="' + esc(p.sourceId) + '">Remove</button></li>'; }).join('');
    return '<div class="ms-box"><div class="ms-h">Import a dataset</div>' +
      '<p class="ms-muted">Choose folders you own or may use. Unknown or incompatible licenses are blocked; being public is not permission. Secrets and personal data are redacted; repositories are split as whole units.</p>' +
      '<div class="ms-row"><button class="cs-btn" data-ms="pick"' + (st.busy ? ' disabled' : '') + '>Choose a folder…</button></div>' +
      (pend ? '<ul class="ms-list">' + pend + '</ul>' : '') +
      '<label class="ms-row">Name <input id="msName" maxlength="80" placeholder="my-dataset" value="' + esc(st.draftName || '') + '"></label>' +
      '<label class="ms-row">Purpose <select id="msRole"><option value="train">Training data</option><option value="sealed_eval">Sealed evaluation set (never used for training)</option></select></label>' +
      '<label class="ms-row">These folders are <select id="msOwn"><option value="third_party">someone else\'s code (license must allow it)</option><option value="owned">my own code</option></select></label>' +
      '<label class="ms-row"><input type="checkbox" id="msAttest"> I own this code or have the right to use it for training (only needed for my own code)</label>' +
      '<div class="ms-row"><button class="cs-btn cs-btn-primary" data-ms="import"' + (st.busy || !(st.pending || []).length ? ' disabled' : '') + '>' + (st.busy ? 'Working…' : 'Build dataset') + '</button></div></div>';
  }

  function resultHtml(r) {
    if (!r) return '';
    var lines = [];
    lines.push('<b>' + esc(r.outcome) + '</b>' + (r.counts ? ': ' + esc(r.counts.included) + ' examples, ' + esc(r.counts.rejected) + ' rejected' : ''));
    (r.blocked || []).forEach(function (b) { lines.push('Blocked: ' + esc(b.repository) + ' — ' + esc(b.reason)); });
    (r.splitWarnings || []).forEach(function (w) { lines.push('Note: ' + esc(w)); });
    return '<div class="ms-box" role="status">' + lines.map(function (l) { return '<div>' + l + '</div>'; }).join('') + '</div>';
  }


  /* ---------- Training Jobs (PR 3 control plane; the only worker is a deterministic MOCK) ---------- */
  var BLOCK_LABEL = { BLOCKED_RESOURCE: 'Blocked: not enough resources', BLOCKED_PERMISSION: 'Blocked: approval missing', BLOCKED_POLICY: 'Blocked: not allowed', BLOCKED_MODEL: 'Blocked: model not approved', BLOCKED_NOT_IMPLEMENTED: 'Blocked: not implemented in this build', BLOCKED_DATASET: 'Blocked: dataset' };
  function stateChip(j) {
    var s = j.state, cls = 'ms-st-' + String(s).toLowerCase(), label = s;
    if (s === 'BLOCKED') { label = BLOCK_LABEL[j.block_code] || 'Blocked'; cls += ' ms-bl-' + String(j.block_code || '').toLowerCase(); }
    else if (s === 'FAILED') label = 'Failed' + (j.block_code ? ': ' + j.block_code : '');
    else if (s === 'COMPLETED') label = 'Completed';
    else if (s === 'RECOVERABLE') label = 'Interrupted (can resume)';
    else if (s === 'CANCELLED') label = 'Cancelled';
    return '<span class="ms-state ' + esc(cls) + '">' + esc(label) + '</span>';
  }
  function bar(p) { var n = Math.round(Math.max(0, Math.min(1, Number(p) || 0)) * 100); return '<div class="ms-bar" role="progressbar" aria-valuenow="' + n + '" aria-valuemin="0" aria-valuemax="100"><span style="width:' + n + '%"></span></div><span class="ms-muted">' + n + '%</span>'; }
  function jobRow(j) {
    var live = ['QUEUED', 'STARTING', 'RUNNING', 'VALIDATING', 'PAUSE_REQUESTED'].indexOf(j.state) >= 0;
    var acts = (live ? '<button class="cs-btn" data-ms="cancel" data-id="' + esc(j.job_id) + '">Cancel</button>' : '') + (j.state === 'RECOVERABLE' ? '<button class="cs-btn" data-ms="resume" data-id="' + esc(j.job_id) + '">Resume</button><button class="cs-btn" data-ms="cancel" data-id="' + esc(j.job_id) + '">Cancel</button>' : '') + '<button class="cs-btn" data-ms="detail" data-id="' + esc(j.job_id) + '">Details</button>';
    return '<tr><td>' + esc(j.adapter === 'mock' ? 'mock' : j.adapter) + '</td><td>' + stateChip(j) + (j.block_reason ? '<div class="ms-muted">' + esc(j.block_reason) + '</div>' : '') + '</td><td>' + bar(j.progress) + '</td><td>' + acts + '</td></tr>';
  }
  function detailHtml(d) {
    if (!d) return '';
    var c = d.config || {}, e = d.estimate || {}, b = c.budget || {};
    var logs = (d.logs || []).map(function (l) { return '<div class="ms-log ms-log-' + esc(l.level) + '">' + esc(l.ts.slice(11, 19)) + ' [' + esc(l.source) + '] ' + esc(l.message) + '</div>'; }).join('');
    var att = (d.attempts || []).map(function (a) { return '<li>attempt ' + esc(a.attempt_no) + ': ' + esc(a.state) + ', started at step ' + esc(a.start_step) + (a.error_code ? ', ' + esc(a.error_code) : '') + (a.resumes_attempt_id ? ' (resumes the previous attempt)' : '') + '</li>'; }).join('');
    var ck = (d.checkpoints || []).map(function (k) { return '<li>step ' + esc(k.step) + ': ' + esc(k.name) + ' (' + esc(k.size_bytes) + ' bytes, verified)</li>'; }).join('');
    return '<div class="ms-box" aria-live="polite"><div class="ms-h">Job details ' + stateChip(d) + '</div>' +
      '<div class="ms-muted">Settings: adapter ' + esc(c.adapter) + ', ' + esc((c.workload || {}).steps) + ' steps, budget ' + esc(b.maxMinutes) + ' min / ' + esc(b.maxDiskMB) + ' MB disk / ' + esc(b.maxRamGB) + ' GB RAM, output ' + esc(c.outputRel) + '</div>' +
      '<div class="ms-muted">Estimate: ' + esc(e.ramGB) + ' GB RAM, ' + esc(e.diskGB) + ' GB disk, ' + esc(e.vramGB) + ' GB GPU memory</div>' +
      (d.block_reason ? '<div class="ms-warn">' + esc(d.block_reason) + '</div>' : '') +
      (att ? '<div class="ms-h">Attempts</div><ul class="ms-list">' + att + '</ul>' : '') + (ck ? '<div class="ms-h">Verified outputs (mock files, not model weights)</div><ul class="ms-list">' + ck + '</ul>' : '') +
      '<div class="ms-h">Log</div><div class="ms-logs">' + (logs || '<span class="ms-muted">no log lines</span>') + '</div></div>';
  }
  function prepHtml(st) {
    var p = st.prep; if (!p) return '';
    var res = p.resource || {}, e = p.estimate || {};
    var granted = p.approvals && p.approvals.length && p.approvals.every(function (a) { return a.state === 'granted'; });
    var items = (p.approvals || []).map(function (a) { return '<li><b>' + esc(String(a.scope).replace(/_/g, ' ')) + '</b>: ' + esc(a.summary) + ' <span class="ms-chip">' + esc(a.state) + '</span></li>'; }).join('');
    return '<div class="ms-box" aria-live="polite"><div class="ms-h">Review before starting</div>' +
      '<div class="ms-muted">' + esc(p.adapter.label) + ' · ' + esc(p.params.workload.steps) + ' steps · output ' + esc(p.params.outputRel) + ' · estimate ' + esc(e.ramGB) + ' GB RAM, ' + esc(e.diskGB) + ' GB disk, ' + esc(e.vramGB) + ' GB GPU memory</div>' +
      (res.ok ? '' : '<div class="ms-warn" role="alert"><b>Blocked: not enough resources.</b> ' + esc((res.reasons || []).join(' ')) + '</div>') +
      (!p.adapter.available ? '<div class="ms-warn" role="alert"><b>Not implemented in this build:</b> real fine-tuning is not available; only the mock worker runs.</div>' : '') +
      (items ? '<div class="ms-h">Permissions this job needs (each works once, for exactly these settings)</div><ul class="ms-list">' + items + '</ul>' : '') +
      '<div class="ms-row">' + (items && !granted ? '<button class="cs-btn cs-btn-primary" data-ms="approve">Review and approve…</button><button class="cs-btn" data-ms="deny">Deny</button>' : '') +
      '<button class="cs-btn cs-btn-primary" data-ms="start"' + (st.busy ? ' disabled' : '') + '>Start job</button><button class="cs-btn" data-ms="clearprep">Close</button></div></div>';
  }
  function jobsHtml(st) {
    var trainSets = (st.datasets || []).filter(function (d) { return d.role === 'train'; });
    var opts = trainSets.map(function (d) { return '<option value="' + esc(d.dataset_id) + '">' + esc(d.name) + ' (' + esc(d.example_count) + ' examples)</option>'; }).join('');
    var jobs = st.jobs || [];
    return '<div class="ms-box"><div class="ms-h">Training jobs</div>' +
      '<div class="ms-banner" role="note">Control plane only. The available worker is a deterministic <b>mock</b> that writes tiny test files: it does not train, loads no model and downloads nothing. Real fine-tuning is not implemented, and this computer (a Ryzen-class CPU with integrated graphics) is not suitable for full 9B training.</div>' +
      (trainSets.length ? '<label class="ms-row">Dataset <select id="msJobDs">' + opts + '</select></label>' +
        '<label class="ms-row">Worker <select id="msJobAdapter"><option value="mock">Mock worker (test workload)</option><option value="lora-bf16">LoRA bf16 fine-tune (not implemented; will be blocked)</option></select></label>' +
        '<label class="ms-row">Steps <input id="msJobSteps" type="number" min="1" max="1000" value="20"></label>' +
        '<div class="ms-row"><button class="cs-btn" data-ms="prepare"' + (st.busy ? ' disabled' : '') + '>Check and prepare…</button></div>' : '<p class="ms-muted">Build a training dataset first.</p>') +
      prepHtml(st) +
      (jobs.length ? '<table class="ms-table"><thead><tr><th>Worker</th><th>State</th><th>Progress</th><th></th></tr></thead><tbody>' + jobs.map(jobRow).join('') + '</tbody></table>' : '<p class="ms-muted">No jobs yet.</p>') +
      detailHtml(st.detail) + '</div>';
  }

  function screenHtml(st) {
    st = st || {};
    if (!st.enabled) return '<div class="ms-wrap"><h2>Model Studio</h2><p class="ms-muted">Model Studio is turned off. Turn it on in Settings.</p></div>';
    var ds = (st.datasets || []);
    var table = ds.length ? '<table class="ms-table"><thead><tr><th>Name</th><th>Kind</th><th>Examples</th><th>Splits</th><th></th></tr></thead><tbody>' + ds.map(datasetRow).join('') + '</tbody></table>' : '<p class="ms-muted">No datasets yet.</p>';
    return '<div class="ms-wrap"><div class="ms-head"><h2>Sovereign Model Studio</h2><span class="ms-chip">experimental</span></div>' +
      '<div class="ms-banner" role="note">' + esc(BANNER) + '</div>' +
      (st.error ? '<div class="ms-warn" role="alert">' + esc(st.error) + '</div>' : '') +
      hostHtml(st.capability) + importHtml(st) + resultHtml(st.result) +
      '<div class="ms-box"><div class="ms-h">Datasets</div>' + table + '</div>' + jobsHtml(st) + '</div>';
  }

  var api = { esc: esc, stateChip: stateChip, jobsHtml: jobsHtml, screenHtml: screenHtml, settingsCardHtml: settingsCardHtml, BANNER: BANNER };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CSModelStudioView = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));

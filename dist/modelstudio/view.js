/* =====================================================================
   modelstudio/view.js - pure HTML rendering for the (experimental, off-by-default) Sovereign Model Studio screen.
   No DOM access and no IPC here: every function takes plain data and returns a string, so it can be unit-tested in Node. Everything
   that came from the main process or from a folder name is escaped. This screen only DISPLAYS what the main process reports; it
   cannot start training (there is none in this build) and it never shows or sends a file path.
   ===================================================================== */
(function (root) {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }

  var BANNER = 'Foundation and Dataset Factory only. Training, evaluation and deployment are NOT available in this build, and nothing here starts a process. ' +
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

  function screenHtml(st) {
    st = st || {};
    if (!st.enabled) return '<div class="ms-wrap"><h2>Model Studio</h2><p class="ms-muted">Model Studio is turned off. Turn it on in Settings.</p></div>';
    var ds = (st.datasets || []);
    var table = ds.length ? '<table class="ms-table"><thead><tr><th>Name</th><th>Kind</th><th>Examples</th><th>Splits</th><th></th></tr></thead><tbody>' + ds.map(datasetRow).join('') + '</tbody></table>' : '<p class="ms-muted">No datasets yet.</p>';
    return '<div class="ms-wrap"><div class="ms-head"><h2>Sovereign Model Studio</h2><span class="ms-chip">experimental</span></div>' +
      '<div class="ms-banner" role="note">' + esc(BANNER) + '</div>' +
      (st.error ? '<div class="ms-warn" role="alert">' + esc(st.error) + '</div>' : '') +
      hostHtml(st.capability) + importHtml(st) + resultHtml(st.result) +
      '<div class="ms-box"><div class="ms-h">Datasets</div>' + table + '</div></div>';
  }

  var api = { esc: esc, screenHtml: screenHtml, settingsCardHtml: settingsCardHtml, BANNER: BANNER };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CSModelStudioView = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));

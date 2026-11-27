/* =====================================================================
   hostedgpu/view.js - pure HTML rendering for the (experimental, off-by-default) Hosted GPU panel in Settings.
   No DOM access and no IPC: plain data in, a string out, so it is unit-tested in Node. Everything that came from a file, a job or Kaggle
   is escaped. The screen displays what the main process reports; it cannot approve an upload (a native dialog does) and never shows a path.
   ===================================================================== */
(function (root) {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function known(v) { return v === null || v === undefined || v === '' ? 'unknown' : esc(v); }
  function when(iso) { return iso ? esc(String(iso).slice(0, 16).replace('T', ' ')) + ' UTC' : 'unknown'; }
  function btn(action, label, id, off) { return '<button class="btn" data-hg="' + action + '"' + (id ? ' data-id="' + esc(id) + '"' : '') + (off ? ' disabled' : '') + '>' + label + '</button>'; }
  var ACTIVE_REMOTE = ['SUBMITTING', 'QUEUED', 'RUNNING', 'DOWNLOADING', 'SUBMIT_UNKNOWN'];
  var DONE = ['COMPLETED', 'FAILED', 'DISCARDED'];

  function elapsed(job, now) {
    if (!job.startedAt) return '';
    var end = job.endedAt ? Date.parse(job.endedAt) : (now || Date.now());
    var s = Math.max(0, Math.round((end - Date.parse(job.startedAt)) / 1000));
    return s < 90 ? s + ' s' : Math.round(s / 60) + ' min';
  }

  function accountHtml(st) {
    var s = st.status || {};
    var q = s.quota;
    var sign = s.signIn === 'needed' ? 'Sign in needed' : s.signIn === 'ok' ? 'signed in' : 'unknown';
    return '<div class="hg-box"><div class="hg-h">Kaggle connection</div>' +
      '<div>Command line tool: ' + known(s.cliVersion) + ' &middot; Account: ' + known(s.owner) + ' &middot; Sign-in: ' + esc(sign) + '</div>' +
      '<div>GPU quota: ' + (q ? esc(q.remainingHours) + ' hours left (read ' + when(s.quotaReadAt) + ')' : 'unknown') + '</div>' +
      (s.signIn === 'needed' ? '<div class="hg-warn">Sign in by running this yourself in a terminal, then check again: <code>kaggle auth login</code></div>' : '') +
      (s.problem ? '<div class="hg-warn">' + esc(s.problem) + '</div>' : '') +
      '<div class="hg-row">' + btn('check', 'Check connection', null, st.busy) + btn('pickcli', 'Choose Kaggle program', null, st.busy) + '</div></div>';
  }

  function prepareHtml(st) {
    var f = st.form || {};
    var models = (st.status && st.status.models) || [];
    var options = models.map(function (m) { return '<option value="' + esc(m.key) + '"' + (m.key === f.model ? ' selected' : '') + (m.enabled ? '' : ' disabled') + '>' + esc(m.key) + (m.enabled ? '' : ' (not tested yet)') + '</option>'; }).join('');
    var p = st.preview;
    return '<div class="hg-box"><div class="hg-h">New job</div>' +
      '<p class="hg-muted">Only a prompts file you pick (a JSON list of texts) and a fixed runner script are uploaded. No project file is.</p>' +
      '<div class="hg-row">' + btn('pick', 'Choose prompts file', null, st.busy) + (p ? '<span>' + esc(p.sourceName) + ': ' + p.prompts.length + ' prompts</span>' : '') + '</div>' +
      (p ? '<ol class="hg-list">' + p.prompts.map(function (x) { return '<li><pre class="hg-pre">' + esc(x) + '</pre></li>'; }).join('') + '</ol>' +
        '<div class="hg-row"><label>Model <select data-hg-field="model">' + options + '</select></label>' +
        '<label>Time cap (minutes) <input type="number" min="15" max="120" data-hg-field="minutes" value="' + esc(f.minutes) + '"></label>' +
        '<label>Max output tokens <input type="number" min="1" max="1024" data-hg-field="maxOutputTokens" value="' + esc(f.maxOutputTokens) + '"></label>' +
        btn('prepare', 'Prepare', null, st.busy) + '</div>' : '') + '</div>';
  }

  function jobsHtml(st) {
    var jobs = st.jobs || [];
    if (!jobs.length) return '<div class="hg-box"><div class="hg-h">Jobs</div><p class="hg-muted">No jobs yet.</p></div>';
    return '<div class="hg-box"><div class="hg-h">Jobs</div><table class="hg-table"><thead><tr><th>Job</th><th>State</th><th>Where</th><th>Model</th><th>Prompts</th><th>Elapsed</th></tr></thead><tbody>' +
      jobs.map(function (j) {
        return '<tr><td><button class="hg-link" data-hg="select" data-id="' + esc(j.jobId) + '">' + esc(j.sourceName) + ' &middot; ' + esc(String(j.jobId).slice(5, 13)) + '</button></td><td>' + esc(j.state) + '</td><td>' +
          (j.target === 'kaggle' ? 'Kaggle' : j.target === 'local' ? 'this PC' : 'not started') + '</td><td>' + esc(j.model) + '</td><td>' + esc(j.promptCount) + '</td><td>' + esc(elapsed(j, st.now)) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  function controlsHtml(j, st) {
    var out = [];
    var kaggle = j.target === 'kaggle';
    var done = DONE.indexOf(j.state) >= 0;
    var shown = j.prompts && j.prompts.length;
    if (j.state === 'PREPARED') {
      if (shown) out.push(btn('submit', 'Approve and submit', j.jobId, st.busy), btn('local', 'Run on this PC', j.jobId, st.busy));
      out.push(btn('discard', 'Discard', j.jobId, st.busy));
    } else if (done && shown) out.push(btn('local', 'Run on this PC', j.jobId, st.busy));
    if (j.state === 'RUNNING' && j.target === 'local') out.push(btn('cancel', 'Cancel', j.jobId));
    if (j.state === 'SUBMIT_UNKNOWN') out.push(btn('resolve', 'Mark as failed', j.jobId, st.busy));
    if (st.results && st.results.results) out.push(btn('export', 'Export', j.jobId, st.busy));
    if (kaggle && j.slug && !j.remoteDeleted) out.push(btn('open', 'Open on Kaggle', j.jobId));
    if (kaggle && j.slug && !j.remoteDeleted && done) out.push(btn('delete', 'Delete from Kaggle', j.jobId, st.busy));
    return '<div class="hg-row">' + out.join('') + '</div>' +
      (kaggle && ACTIVE_REMOTE.indexOf(j.state) >= 0 ? '<p class="hg-muted">A submitted job cannot be cancelled from this app. It stops at its time cap.</p>' : '');
  }

  function resultsHtml(res) {
    if (!res || !res.results) return '';
    var r = res.results;
    return (res.partial ? '<div class="hg-warn">Partial results: not every prompt was answered.</div>' : '') +
      '<div>GPU reported: ' + (r.gpus && r.gpus.length ? r.gpus.map(esc).join('; ') : 'none') + '</div>' +
      '<p class="hg-muted">Answers are untrusted model text. Nothing here is run or written into a project, and nobody has checked that they are correct.</p>' +
      '<ol class="hg-list">' + (r.answers || []).map(function (a) { return '<li value="' + (Number(a.index) + 1) + '">' + (a.cutOff ? '<span class="hg-warn">cut off at the token limit</span>' : '') + '<pre class="hg-pre">' + esc(a.text) + '</pre></li>'; }).join('') + '</ol>';
  }

  function detailHtml(st) {
    var j = st.detail;
    if (!j) return '';
    return '<div class="hg-box"><div class="hg-h">Job ' + esc(j.jobId) + '</div>' +
      '<div>State: ' + esc(j.state) + (j.target === 'kaggle' ? ' &middot; Kaggle says: ' + known(j.remoteStatus) : '') + (j.testDouble ? ' &middot; ran against a test double, not a real GPU or model' : '') + '</div>' +
      (j.error ? '<div class="hg-warn">' + esc(j.error) + '</div>' : '') +
      controlsHtml(j, st) +
      '<details' + (j.state === 'PREPARED' ? ' open' : '') + '><summary>Prompts (' + esc(j.promptCount) + ')</summary><ol class="hg-list">' + (j.prompts || []).map(function (x) { return '<li><pre class="hg-pre">' + esc(x) + '</pre></li>'; }).join('') + '</ol></details>' +
      (j.log ? '<details><summary>Log</summary><pre class="hg-pre">' + esc(j.log) + '</pre></details>' : '') +
      resultsHtml(st.results) + '</div>';
  }

  function panelHtml(st) {
    var s = st.status || {};
    return '<div class="hg-wrap">' +
      (st.notice ? '<div class="hg-note" role="status">' + esc(st.notice) + '</div>' : '') +
      (st.error ? '<div class="hg-warn" role="alert">' + esc(st.error) + '</div>' : '') +
      (s.activeJobId ? '<div class="hg-warn">A Kaggle job is active. Switching Hosted GPU off stops status checks; the job will keep running on Kaggle.</div>' : '') +
      accountHtml(st) + prepareHtml(st) + jobsHtml(st) + detailHtml(st) + '</div>';
  }

  function settingsCardHtml(st) {
    return '<div class="card" id="hgSettingsCard"><h3>Hosted GPU <span class="hg-chip">experimental</span></h3>' +
      '<p class="hg-muted">Run a batch of prompts on Kaggle\'s GPU, or on this PC. Off by default. This is for batches, not live chat.</p>' +
      '<label class="hg-row"><input type="checkbox" data-hg="toggle"' + (st && st.enabled ? ' checked' : '') + '> Turn on Hosted GPU</label>' +
      (st && st.enabled ? panelHtml(st) : (st && st.error ? '<div class="hg-warn" role="alert">' + esc(st.error) + '</div>' : '')) + '</div>';
  }

  var api = { esc: esc, panelHtml: panelHtml, settingsCardHtml: settingsCardHtml };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CSHostedGpuView = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));

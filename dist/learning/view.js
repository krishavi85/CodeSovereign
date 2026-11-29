/* =====================================================================
   learning/view.js - pure HTML rendering for the (experimental, off-by-default) Autonomous Learning Center.
   No DOM access and no IPC: plain data in, strings out, unit-tested in Node. Everything from the main process or from a fetched page is escaped
   (a hostile page can only ever appear here as inert text). The screen cannot approve a source or a document (native dialogs do), cannot name a
   file, program or header, and offers no way to train or deploy anything: source "train" permission is shown as off and cannot be set here.
   ===================================================================== */
(function (root) {
  'use strict';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  var TABS = [['overview', 'Overview'], ['sources', 'Sources'], ['sync', 'Collection'], ['review', 'Documents and review'], ['claims', 'Claims and conflicts'], ['search', 'Search and citations']];
  var TOPICS = ['web_mobile_frameworks', 'backend_databases', 'security_updates', 'ai_models_coding_agents', 'software_engineering', 'ai_research'];
  var BANNER = 'Collected pages are quarantined first, checked by fixed rules, and only then become searchable reference data with no authority over this app. ' +
    'Nothing here trains or changes any model. Every automatic step below is OFF until you turn it on. These are application-level controls, not operating-system isolation.';

  function date(s) { return s ? esc(String(s).slice(0, 16).replace('T', ' ')) : '<span class="lc-muted">never</span>'; }
  function chip(s) {
    var v = String(s || '');
    var cls = /^(ACCEPTED|INDEXED|completed|approved|published|accepted)$/.test(v) ? 'lc-ok' : /^(REJECTED|failed|revoked|CONFLICTED|disputed|denied)$/.test(v) ? 'lc-bad' : /^(PENDING|QUARANTINED|DISCOVERED|proposed|paused|running|queued|STALE|SUPERSEDED|pending)$/.test(v) ? 'lc-warn' : '';
    return '<span class="lc-state ' + cls + '">' + esc(v.replace(/_/g, ' ')) + '</span>';
  }
  function settingsCardHtml(st) {
    return '<div class="card" id="lcSettingsCard"><h3>Autonomous Learning <span class="lc-chip">experimental</span></h3>' +
      '<p class="lc-muted">Collect public documentation you approve, check it, and keep a versioned, cited knowledge base. Off by default; no internet access happens without your approval of each source.</p>' +
      '<label class="lc-row"><input type="checkbox" data-lc="toggle"' + (st && st.enabled ? ' checked' : '') + '> Turn on Autonomous Learning</label></div>';
  }
  function tabsHtml(st) {
    return '<div class="lc-tabs" role="tablist">' + TABS.map(function (t) {
      var n = t[0] === 'review' && st.knowledge && st.knowledge.awaitingReview ? ' (' + st.knowledge.awaitingReview + ')' : t[0] === 'claims' && st.knowledge && st.knowledge.unresolvedConflicts ? ' (' + st.knowledge.unresolvedConflicts + ')' : '';
      return '<button role="tab" aria-selected="' + (st.tab === t[0]) + '" class="lc-tab' + (st.tab === t[0] ? ' on' : '') + '" data-lc="tab" data-id="' + t[0] + '">' + esc(t[1]) + esc(n) + '</button>';
    }).join('') + '</div>';
  }

  /* ---------------- overview ---------------- */
  function overviewHtml(st) {
    var k = st.knowledge, eg = st.egress || {};
    if (!k) return '<p class="lc-muted">Reading the knowledge base…</p>';
    var snap = k.activeSnapshot, fr = k.freshness || {};
    var by = Object.keys(k.documentsByTrust || {}).map(function (x) { return esc(x) + ' ' + esc(k.documentsByTrust[x]); }).join(' · ') || 'no documents yet';
    var net = '<div class="lc-box"><div class="lc-h">Internet access</div><div class="lc-row">' + (eg.granted ? chip('approved') + ' granted ' + date(eg.at) : chip('none') + ' not granted: nothing can be fetched') + '</div>' +
      '<div class="lc-row">' + (eg.granted ? '<button class="cs-btn" data-lc="egress" data-id="revoked">Revoke internet access</button>' : '<button class="cs-btn cs-btn-primary" data-lc="egress" data-id="granted">Review and grant…</button>') +
      '<span class="lc-muted">Granting is decided in a native dialog. Each source is approved separately.</span></div></div>';
    var kb = '<div class="lc-box"><div class="lc-h">Knowledge base</div>' +
      (snap ? '<div class="lc-row">Active snapshot <b>v' + esc(snap.version) + '</b> ' + chip('published') + ' · ' + esc(snap.document_count) + ' documents · ' + esc(snap.chunk_count) + ' passages · ' + esc(snap.claim_count) + ' claims · activated ' + date(snap.activated_at) + '</div>' : '<div class="lc-row">' + chip('none') + ' nothing is published yet, so searches return nothing</div>') +
      '<div class="lc-muted">Documents by trust state: ' + by + '</div>' +
      '<div class="lc-muted">' + esc(k.awaitingReview) + ' waiting for your review · ' + esc(k.unresolvedConflicts) + ' unresolved source conflicts · validation rules ' + esc(k.rulesVersion) + '</div></div>';
    var fresh = '<div class="lc-box"><div class="lc-h">Freshness</div><table class="lc-table"><tbody>' +
      '<tr><td>Oldest accepted document retrieved</td><td>' + date(fr.oldestAcceptedRetrievedAt) + '</td></tr><tr><td>Newest accepted document retrieved</td><td>' + date(fr.newestAcceptedRetrievedAt) + '</td></tr>' +
      '<tr><td>Documents older than ' + esc(fr.staleAfterDays) + ' days</td><td>' + esc(fr.staleDocuments) + '</td></tr>' +
      '<tr><td>Last collection</td><td>' + (fr.lastCollection ? chip(fr.lastCollection.status) + ' ' + date(fr.lastCollection.ended_at) : '<span class="lc-muted">never</span>') + '</td></tr>' +
      '<tr><td>Last publication</td><td>' + date(fr.lastPublishedAt) + '</td></tr></tbody></table></div>';
    var pub = st.confirmPublish
      ? '<div class="lc-warn" role="alert"><b>Publish a new snapshot?</b> Everything currently accepted becomes searchable and replaces the active snapshot (' + (snap ? 'v' + esc(snap.version) : 'none') + '). Rejected, conflicted and stale documents stay out. You can roll back afterwards.<div class="lc-row"><button class="cs-btn cs-btn-primary" data-lc="publish">Yes, publish</button><button class="cs-btn" data-lc="cancelpub">Not now</button></div></div>'
      : '<div class="lc-row"><button class="cs-btn" data-lc="validate"' + (st.busy ? ' disabled' : '') + '>Validate collected documents</button><button class="cs-btn cs-btn-primary" data-lc="askpub"' + (st.busy ? ' disabled' : '') + '>Publish snapshot…</button><button class="cs-btn" data-lc="rollback"' + (st.busy || !snap || snap.version < 2 ? ' disabled' : '') + '>Roll back to the previous snapshot</button></div>';
    return net + kb + fresh + '<div class="lc-box"><div class="lc-h">Publication</div><p class="lc-muted">Publishing is always your click here (or the optional automatic setting under Collection, which is off by default). A failed publication leaves the previous snapshot serving.</p>' + pub + '</div>';
  }

  /* ---------------- sources ---------------- */
  function permChips(p) {
    return ['discover', 'fetch', 'index', 'summarize', 'cite', 'train'].map(function (k) { var on = p && p[k]; return '<span class="lc-state ' + (on ? 'lc-ok' : '') + '">' + k + (on ? ' on' : ' off') + '</span>'; }).join(' ');
  }
  function sourceRow(s) {
    var acts = '';
    if (s.status === 'proposed') acts += '<button class="cs-btn cs-btn-primary" data-lc="approvesrc" data-id="' + esc(s.source_id) + '">Review and approve…</button>';
    if (s.status === 'approved') acts += '<button class="cs-btn" data-lc="srcstate" data-id="' + esc(s.source_id) + '" data-x="pause">Pause</button>';
    if (s.status === 'paused') acts += '<button class="cs-btn" data-lc="srcstate" data-id="' + esc(s.source_id) + '" data-x="resume">Resume</button>';
    if (s.status === 'approved' || s.status === 'paused') acts += '<button class="cs-btn" data-lc="srcstate" data-id="' + esc(s.source_id) + '" data-x="revoke">Revoke</button>';
    if (s.status === 'approved') acts += '<button class="cs-btn" data-lc="authority" data-id="' + esc(s.source_id) + '" data-x="primary">Mark primary…</button>';
    return '<tr><td><b>' + esc(s.name) + '</b><div class="lc-muted">' + esc(s.topic) + ' · ' + esc(s.kind) + ' · ' + esc(s.host) + '</div></td><td>' + chip(s.status) + '</td>' +
      '<td>' + esc(s.license && s.license.id) + '<div class="lc-muted">terms: ' + esc(s.license && s.license.termsUrl) + '</div></td><td>' + permChips(s.permissions) + '</td>' +
      '<td class="lc-muted">' + esc((s.limits || {}).maxDocsPerRun) + ' docs/run · ' + esc(Math.round(((s.limits || {}).maxBytesPerDoc || 0) / 1024)) + ' KB/doc</td><td><div class="lc-row">' + acts + '</div></td></tr>';
  }
  function proposeHtml(st) {
    var f = st.form || {};
    return '<details class="lc-box"' + (st.formOpen ? ' open' : '') + '><summary class="lc-h">Propose a new source</summary>' +
      '<p class="lc-muted">A proposal only describes the source. It fetches nothing until you approve it in a native dialog that names the host, the exact addresses and the licence. Training use cannot be granted from this page.</p>' +
      '<label class="lc-row">Name <input id="lcName" maxlength="80" value="' + esc(f.name || '') + '"></label>' +
      '<div class="lc-row"><label>Topic <select id="lcTopic">' + TOPICS.map(function (t) { return '<option' + (f.topic === t ? ' selected' : '') + '>' + t + '</option>'; }).join('') + '</select></label>' +
      '<label>Kind <select id="lcKind"><option value="feed"' + (f.kind === 'feed' ? ' selected' : '') + '>feed (discovery)</option><option value="page"' + (f.kind === 'page' ? ' selected' : '') + '>page</option></select></label></div>' +
      '<label class="lc-col">Addresses (https://, one per line)<textarea id="lcUrls" rows="3">' + esc(f.urls || '') + '</textarea></label>' +
      '<label class="lc-row">Only documents under <input id="lcPrefix" placeholder="https://example.org/docs/" value="' + esc(f.prefix || '') + '" style="min-width:320px"></label>' +
      '<div class="lc-row"><label>Licence <input id="lcLic" placeholder="CC-BY-4.0" value="' + esc(f.lic || '') + '"></label><label>Terms address <input id="lcTerms" placeholder="https://example.org/license" value="' + esc(f.terms || '') + '" style="min-width:260px"></label></div>' +
      '<div class="lc-row">Allowed uses: ' + ['discover', 'fetch', 'index', 'summarize', 'cite'].map(function (k) { return '<label><input type="checkbox" id="lcP_' + k + '"' + (f['p_' + k] === false ? '' : ' checked') + '> ' + k + '</label>'; }).join(' ') + '<span class="lc-state">train off (fixed)</span></div>' +
      '<div class="lc-row"><button class="cs-btn cs-btn-primary" data-lc="propose"' + (st.busy ? ' disabled' : '') + '>Propose source</button></div></details>';
  }
  function sourcesHtml(st) {
    var ss = st.sources || [];
    return '<div class="lc-box"><div class="lc-h">Research sources</div>' + (ss.length ? '<table class="lc-table"><thead><tr><th>Source</th><th>Status</th><th>Licence</th><th>Permissions</th><th>Limits</th><th></th></tr></thead><tbody>' + ss.map(sourceRow).join('') + '</tbody></table>' : '<p class="lc-muted">No sources yet. Propose one below; nothing is fetched until you approve it.</p>') + '</div>' + proposeHtml(st);
  }

  /* ---------------- collection ---------------- */
  function toggleRow(key, label, sched, note) {
    return '<label class="lc-row lc-set"><input type="checkbox" data-lc="sched" data-id="' + key + '"' + (sched[key] ? ' checked' : '') + '> <b>' + esc(label) + '</b> <span class="lc-muted">' + esc(note) + '</span></label>';
  }
  function scheduleHtml(st) {
    var s = st.schedule; if (!s) return '';
    return '<div class="lc-box"><div class="lc-h">Automation settings (all off unless you turn them on)</div>' +
      toggleRow('enabled', 'Weekly collection', s, '(' + s.cron + ' ' + s.timezone + (s.enabled && s.nextRunAt ? ', next ' + String(s.nextRunAt).slice(0, 16).replace('T', ' ') : '') + '). Only approved sources, only while the app is open.') +
      toggleRow('paused', 'Pause the schedule', s, 'Keeps the settings but runs nothing.') +
      toggleRow('validateAfterSync', 'Validate after each collection', s, 'Runs the fixed rules on what was collected. Does not publish.') +
      toggleRow('publishAfterValidate', 'Publish after validation', s, 'Publishes a new snapshot when something was accepted. A failure keeps the old snapshot.') +
      '<div class="lc-muted">Fine-tuning and model deployment from collected data: <b>not available</b> and always off.</div>' +
      '<div class="lc-muted">Limits per run: ' + esc(s.maxNewDocuments) + ' new documents · ' + esc(s.maxDownloadMegabytes) + ' MB · ' + esc(s.maxRuntimeMinutes) + ' minutes. Missed run: ' + esc(s.missedRun) + '. Last slot ' + date(s.lastSlot) + '.</div></div>';
  }
  function jobRow(j) {
    var s = j.stats || {};
    return '<tr><td><button class="lc-link" data-lc="job" data-id="' + esc(j.job_id) + '">' + date(j.started_at) + '</button></td><td>' + chip(j.status) + (j.refusal_code ? ' <span class="lc-muted">' + esc(j.refusal_code) + '</span>' : '') + '</td><td>' + esc(j.trigger) + '</td>' +
      '<td>' + esc(s.fetched || 0) + ' fetched · ' + esc(s.documents || 0) + ' new' + (s.pipeline ? ' · ' + esc(s.pipeline.accepted) + ' accepted' : '') + (s.published ? ' · ' + chip(s.published.status) + ' v' + esc(s.published.version) : '') + (s.pipeline_error ? ' · <span class="lc-bad-t">' + esc(s.pipeline_error) + '</span>' : '') + '</td>' +
      '<td>' + (j.status === 'running' || j.status === 'queued' ? '<button class="cs-btn" data-lc="cancelsync" data-id="' + esc(j.job_id) + '">Cancel</button>' : '') + '</td></tr>';
  }
  function jobDetailHtml(d) {
    if (!d) return '';
    var res = (d.results || []).map(function (r) { return '<tr><td class="lc-url">' + esc(r.url) + '</td><td>' + esc(r.outcome) + (r.code ? ' <span class="lc-bad-t">' + esc(r.code) + '</span>' : '') + '</td><td>' + esc(r.http_status || '') + '</td><td>' + esc(r.bytes) + ' B</td><td><code>' + esc(String(r.content_sha256 || '').slice(0, 12)) + '</code></td></tr>'; }).join('');
    var p = d.stats && d.stats.pipeline;
    return '<div class="lc-box"><div class="lc-h">Collection details</div>' + (p ? '<div class="lc-muted">Validation: ' + ['examined', 'accepted', 'rejected', 'review', 'discovery_only', 'duplicates', 'claims', 'errors'].map(function (k) { return k.replace('_', ' ') + ' ' + esc(p[k]); }).join(' · ') + '</div>' : '') +
      '<table class="lc-table"><thead><tr><th>Address</th><th>Outcome</th><th>HTTP</th><th>Size</th><th>Hash</th></tr></thead><tbody>' + (res || '<tr><td colspan="5" class="lc-muted">no fetches</td></tr>') + '</tbody></table></div>';
  }
  function syncHtml(st) {
    var jobs = st.jobs || [];
    return scheduleHtml(st) + '<div class="lc-box"><div class="lc-h">Collect now</div><div class="lc-row"><button class="cs-btn cs-btn-primary" data-lc="sync"' + (st.busy || !(st.egress && st.egress.granted) ? ' disabled' : '') + '>Collect from approved sources</button>' +
      '<span class="lc-muted">' + (st.egress && st.egress.granted ? 'Fetches only approved addresses, respects robots.txt and the limits above.' : 'Grant internet access on the Overview first.') + '</span></div></div>' +
      '<div class="lc-box"><div class="lc-h">Research job history</div>' + (jobs.length ? '<table class="lc-table"><thead><tr><th>Started</th><th>Status</th><th>Trigger</th><th>Result</th><th></th></tr></thead><tbody>' + jobs.map(jobRow).join('') + '</tbody></table>' : '<p class="lc-muted">No collections yet.</p>') + '</div>' + jobDetailHtml(st.jobDetail);
  }

  /* ---------------- documents and review ---------------- */
  function docRow(d) {
    return '<tr><td class="lc-url">' + esc(d.canonical_url) + '</td><td>' + chip(d.status) + '</td><td>' + esc(d.license_id) + '</td><td>' + date(d.retrieved_at) + '</td><td>' + esc(d.bytes) + ' B</td>' +
      '<td><div class="lc-row"><button class="cs-btn" data-lc="inspect" data-id="' + esc(d.document_id) + '">Inspect</button>' + (d.status === 'PENDING' ? '<button class="cs-btn cs-btn-primary" data-lc="review" data-id="' + esc(d.document_id) + '">Review…</button>' : '') + '</div></td></tr>';
  }
  function inspectHtml(p) {
    if (!p) return '';
    var pr = p.provenance || {}, ins = p.inspection || {}, sec = pr.security || {};
    var finds = (ins.findings || []).concat(sec.findings || []).map(function (f) { return '<li>' + esc(typeof f === 'string' ? f : (f.kind || '') + (f.visible === false ? ' (hidden text)' : '') + (f.excerpt ? ': ' + f.excerpt : '')) + '</li>'; }).join('');
    var vals = (p.validations || []).map(function (v) { return '<li>' + chip(v.verdict) + ' by <b>' + esc(v.authority) + '</b> (' + esc(v.rules_version) + '): ' + esc((v.reasons || []).join(', ')) + ' <span class="lc-muted">' + date(v.decided_at) + '</span></li>'; }).join('');
    return '<div class="lc-box"><div class="lc-h">Provenance and validation</div><table class="lc-table"><tbody>' +
      '<tr><td>Source address</td><td class="lc-url">' + esc(pr.canonical_url) + '</td></tr><tr><td>Title</td><td>' + esc(ins.title) + '</td></tr>' +
      '<tr><td>Published / retrieved</td><td>' + date(pr.published_at) + ' / ' + date(pr.retrieved_at) + '</td></tr><tr><td>Revision</td><td><code>' + esc(pr.source_revision) + '</code></td></tr>' +
      '<tr><td>Content hash</td><td><code>' + esc(pr.content_sha256) + '</code></td></tr><tr><td>Licence</td><td>' + esc(pr.license && pr.license.identifier) + ' · indexing ' + (pr.license && pr.license.index_allowed ? 'allowed' : 'not allowed') + ' · training ' + (pr.license && pr.license.training_allowed ? 'allowed' : 'not allowed') + '</td></tr>' +
      '<tr><td>Security check</td><td>' + chip(sec.status || 'clean') + '</td></tr><tr><td>Trust state</td><td>' + chip(pr.validation && pr.validation.status) + '</td></tr></tbody></table>' +
      (finds ? '<div class="lc-h">Findings (shown as inert text)</div><ul class="lc-list">' + finds + '</ul>' : '') + (vals ? '<div class="lc-h">Validation decisions</div><ul class="lc-list">' + vals + '</ul>' : '') + '</div>';
  }
  function reviewHtml(st) {
    var docs = st.documents || [];
    var pend = docs.filter(function (d) { return d.status === 'PENDING'; });
    return '<div class="lc-box"><div class="lc-h">Review queue</div>' + (pend.length ? '<p class="lc-muted">These documents contain visible instructions aimed at an AI. They stay out of the knowledge base unless you approve them in a native dialog that shows what was found.</p><table class="lc-table"><tbody>' + pend.map(docRow).join('') + '</tbody></table>' : '<p class="lc-muted">Nothing is waiting for review.</p>') + '</div>' +
      '<div class="lc-box"><div class="lc-h">All collected documents</div>' + (docs.length ? '<table class="lc-table"><thead><tr><th>Address</th><th>Trust state</th><th>Licence</th><th>Retrieved</th><th>Size</th><th></th></tr></thead><tbody>' + docs.map(docRow).join('') + '</tbody></table>' : '<p class="lc-muted">No documents yet.</p>') + '</div>' + inspectHtml(st.inspect);
  }

  /* ---------------- claims ---------------- */
  function claimHtml(c) {
    var ev = (c.evidence || []).map(function (e) { return '<li>' + esc(e.evidence_class) + ' evidence · <span class="lc-url">' + esc(e.document_id) + '</span> · "' + esc(String(e.excerpt || '').slice(0, 140)) + '"</li>'; }).join('');
    return '<div class="lc-claim' + (c.status === 'disputed' ? ' lc-disputed' : '') + '"><div class="lc-row"><b>' + esc(c.kind) + '</b> ' + esc(c.subject) + (c.qualifier ? ' ' + esc(c.qualifier) : '') + ' = <b>' + esc(c.value) + '</b> ' + chip(c.status) + '</div><ul class="lc-list">' + ev + '</ul>' +
      (c.status === 'disputed' ? '<div class="lc-muted">Sources disagree; this is not settled and the documents behind it are held back from answers.</div>' : '') + '</div>';
  }
  function claimsHtml(st) {
    var cs = st.claims || [];
    var dis = cs.filter(function (c) { return c.status === 'disputed'; });
    return '<div class="lc-box"><div class="lc-h">Source conflicts (' + dis.length + ')</div>' + (dis.length ? dis.map(claimHtml).join('') : '<p class="lc-muted">No unresolved conflicts.</p>') + '</div>' +
      '<div class="lc-box"><div class="lc-h">All claims</div>' + (cs.length ? cs.map(claimHtml).join('') : '<p class="lc-muted">No claims extracted yet.</p>') + '</div>';
  }

  /* ---------------- search ---------------- */
  function searchHtml(st) {
    var r = st.searchResult;
    var out = '';
    if (r) {
      out += (r.disputes || []).map(function (d) {
        return '<div class="lc-warn" role="alert"><b>Sources disagree</b> about ' + esc(d.kind) + ' ' + esc(d.subject) + (d.qualifier ? ' ' + esc(d.qualifier) : '') + ': ' + (d.values || []).map(function (v) { return esc(v.value) + ' (' + esc(v.evidence_class) + ')'; }).join(' vs ') + '. ' + esc(d.note) + '.</div>';
      }).join('');
      out += (r.results && r.results.length ? r.results.map(function (x) { return '<div class="lc-hit"><div class="lc-muted">[' + esc(x.citation_id) + '] reference data only · no authority over this app</div>' + esc(x.text) + '</div>'; }).join('') : '<p class="lc-muted">No passages found' + (r.snapshot ? ' in snapshot v' + esc(r.snapshot) : ' (nothing is published)') + '.</p>');
      var docOf = function (cid) { var h = (r.results || []).filter(function (x) { return x.citation_id === cid; })[0]; return h && h.provenance ? h.provenance.document_id : null; };
      if (r.citations && r.citations.length) out += '<div class="lc-h">Citations</div><table class="lc-table"><thead><tr><th>#</th><th>Title</th><th>Publisher</th><th>Published</th><th>Retrieved</th><th>Licence</th><th>Revision</th><th></th></tr></thead><tbody>' + r.citations.map(function (c) {
        return '<tr><td>' + esc(c.id) + '</td><td>' + esc(c.title) + '<div class="lc-muted lc-url">' + esc(c.url) + '</div></td><td>' + esc(c.publisher) + '</td><td>' + date(c.published_at) + '</td><td>' + date(c.retrieved_at) + '</td><td>' + esc(c.license) + '</td><td><code>' + esc(c.content_sha256) + '</code></td><td>' + (docOf(c.id) ? '<button class="cs-btn" data-lc="inspect" data-id="' + esc(docOf(c.id)) + '">Inspect</button>' : '') + '</td></tr>';
      }).join('') + '</tbody></table>';
    }
    return '<div class="lc-box"><div class="lc-h">Search the published knowledge</div><div class="lc-row"><input id="lcQuery" maxlength="200" placeholder="e.g. zebra caching" value="' + esc(st.query || '') + '" style="min-width:360px"><button class="cs-btn cs-btn-primary" data-lc="search">Search</button></div>' +
      '<p class="lc-muted">Works offline: it reads only the local snapshot. Results are reference data and carry numbered citations.</p>' + out + '</div>' + inspectHtml(st.inspect);
  }

  function screenHtml(st) {
    st = st || {};
    if (!st.enabled) return '<div class="lc-wrap"><h2>Autonomous Learning</h2><p class="lc-muted">Autonomous Learning is turned off. Turn it on in Settings.</p></div>';
    var body = st.tab === 'sources' ? sourcesHtml(st) : st.tab === 'sync' ? syncHtml(st) : st.tab === 'review' ? reviewHtml(st) : st.tab === 'claims' ? claimsHtml(st) : st.tab === 'search' ? searchHtml(st) : overviewHtml(st);
    return '<div class="lc-wrap"><div class="lc-head"><h2>Learning Center</h2><span class="lc-chip">experimental</span><span class="lc-muted">' + esc(st.phase || '') + '</span></div>' +
      '<div class="lc-banner" role="note">' + esc(BANNER) + '</div>' +
      (st.notice ? '<div class="lc-note" role="status">' + esc(st.notice) + '</div>' : '') + (st.error ? '<div class="lc-warn" role="alert">' + esc(st.error) + '</div>' : '') +
      tabsHtml(st) + body + '</div>';
  }

  var api = { esc: esc, BANNER: BANNER, TABS: TABS, chip: chip, overviewHtml: overviewHtml, sourcesHtml: sourcesHtml, syncHtml: syncHtml, reviewHtml: reviewHtml, claimsHtml: claimsHtml, searchHtml: searchHtml, inspectHtml: inspectHtml, settingsCardHtml: settingsCardHtml, screenHtml: screenHtml };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CSLearningView = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));

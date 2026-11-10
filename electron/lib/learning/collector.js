'use strict';
/* The collector: runs one fetch job over approved sources. It only ever DOWNLOADS and RECORDS: every document it creates is
 * QUARANTINED (a database trigger forbids anything else in this build), raw bytes go to a content-addressed file, and nothing is parsed
 * beyond extracting candidate links from approved feeds. For each URL, in order:
 *   source still approved and not paused -> robots.txt (RFC 9309) -> per-host rate limit -> conditional GET -> record.
 * A URL that robots disallows, or a source that is paused/revoked/unapproved, is never requested at all. Job budgets (documents, bytes,
 * runtime) stop the job cleanly; a failure of one URL never stops the others. */
const crypto = require('crypto');
const robots = require('./robots');
const feed = require('./feed');
const ssrf = require('./ssrf');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createCollector({ db, audit, store, fetcher, clock, testMode }) {
  const now = clock || (() => Date.now());
  const iso = () => new Date(now()).toISOString();
  const robotsCache = new Map();               // host -> { at, parsed }
  const nextAllowed = new Map();               // host -> epoch ms (rate limit and Retry-After)

  const event = (jobId, sourceId, kind, detail) => db.run('INSERT INTO learning_events(ts, job_id, source_id, kind, detail_json) VALUES (?,?,?,?,?)', iso(), jobId || null, sourceId || null, kind, JSON.stringify(detail || {}).slice(0, 1500));
  const parse = (s) => { try { return JSON.parse(s); } catch (_) { return {}; } };

  async function robotsFor(src, scheme) {
    const hit = robotsCache.get(src.host);
    if (hit && now() - hit.at < 24 * 3600 * 1000) return hit.parsed;
    const url = (scheme || 'https:') + '//' + new URL(src.urls_first).host + '/robots.txt';
    const r = await fetcher.get(url, { allowedHost: src.host, maxBytes: robots.MAX_BYTES, timeoutMs: 15000, contentTypes: ['text/plain', 'text/html', 'application/octet-stream', ''] });
    let parsed;
    if (r.status === 'fetched') parsed = robots.fromResponse(200, r.body.toString('utf8'));
    else if (r.status === 'http_error') parsed = robots.fromResponse(r.httpStatus, '');
    else if (r.status === 'not_modified') parsed = 'ALLOW_ALL';
    else if (r.status === 'bad_content_type') parsed = robots.fromResponse(200, '');
    else parsed = 'DISALLOW_ALL';                // unreachable / blocked / timeout: an outage never becomes permission
    robotsCache.set(src.host, { at: now(), parsed });
    return parsed;
  }

  async function waitTurn(host, minIntervalMs, jobCtx) {
    const at = nextAllowed.get(host) || 0; const wait = at - now();
    if (wait > 0) { if (wait > 5000 && jobCtx.retryAfterSkip) return false; await sleep(Math.min(wait, 5000)); }
    nextAllowed.set(host, now() + (minIntervalMs || 0)); return true;
  }

  function record(job, src, url, r, extra) {
    db.run('INSERT INTO fetch_results(job_id, source_id, url, final_url, outcome, code, http_status, etag, last_modified, content_type, bytes, content_sha256, document_id, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      job.id, src.source_id, url, (r && r.finalUrl) || null, extra.outcome, extra.code || (r && r.code) || null, r && r.httpStatus || null, r && r.etag || null, r && r.lastModified || null, r && r.contentType || null, r && r.bytes || null, r && r.sha256 || null, extra.documentId || null, iso());
    job.stats[extra.outcome] = (job.stats[extra.outcome] || 0) + 1;
  }

  async function fetchOne(job, src, url, limits) {
    // the source may have been paused / revoked while the job runs
    const cur = db.get('SELECT status FROM learning_sources WHERE source_id = ?', src.source_id);
    if (!cur || cur.status !== 'approved') { record(job, src, url, null, { outcome: 'skipped_not_approved' }); return null; }
    const scheme = new URL(url).protocol;
    const rb = await robotsFor(src, scheme);
    const u = new URL(url);
    if (!robots.allowed(rb, u.pathname + u.search)) { record(job, src, url, null, { outcome: 'skipped_robots' }); event(job.id, src.source_id, 'robots.disallow', { url }); return null; }
    if (!(await waitTurn(src.host, limits.minIntervalMs, job))) { record(job, src, url, null, { outcome: 'skipped_rate_limit' }); return null; }
    const st = db.get('SELECT * FROM source_url_state WHERE source_id = ? AND url = ?', src.source_id, url) || {};
    const r = await fetcher.get(url, { allowedHost: src.host, maxBytes: limits.maxBytesPerDoc, timeoutMs: 20000, etag: st.etag, lastModified: st.last_modified });
    if (r.status === 'not_modified') { record(job, src, url, r, { outcome: 'unchanged' }); return null; }
    if (r.status === 'rate_limited') {
      const secs = Math.min(3600, Math.max(1, Number(r.retryAfter) || 60)); nextAllowed.set(src.host, now() + secs * 1000);
      record(job, src, url, r, { outcome: 'rate_limited', code: 'RATE_LIMITED' }); event(job.id, src.source_id, 'rate_limited', { url, retryAfterSeconds: secs }); return null;
    }
    if (r.status !== 'fetched') { record(job, src, url, r, { outcome: r.status === 'blocked' ? 'blocked' : r.status, code: r.code }); if (r.status === 'blocked') event(job.id, src.source_id, 'blocked', { url, code: r.code, reason: r.reason }); return null; }
    if (st.last_sha256 === r.sha256) { db.run('UPDATE source_url_state SET last_fetched_at = ? WHERE source_id = ? AND url = ?', iso(), src.source_id, url); record(job, src, url, r, { outcome: 'unchanged', code: 'SAME_CONTENT' }); return null; }
    // store the raw bytes content-addressed, then the (quarantined) document row
    const rel = 'learning/raw/' + r.sha256.slice(0, 2) + '/' + r.sha256;
    if (!store.exists(rel)) { try { store.writeOnce(rel, r.body); } catch (e) { if (e.code !== 'EXISTS') throw e; } }
    const documentId = 'doc_' + sha(src.source_id + '|' + url + '|' + r.sha256).slice(0, 24);
    db.run('INSERT OR IGNORE INTO documents(document_id, source_id, topic, canonical_url, content_sha256, content_type, bytes, artifact_rel, published_at, retrieved_at, license_id, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', documentId, src.source_id, src.topic, r.finalUrl || url, r.sha256, r.contentType, r.bytes, rel, null, iso(), src.license_id, 'QUARANTINED');
    db.run('INSERT INTO source_url_state(source_id, url, etag, last_modified, last_sha256, last_fetched_at) VALUES (?,?,?,?,?,?) ON CONFLICT(source_id, url) DO UPDATE SET etag = excluded.etag, last_modified = excluded.last_modified, last_sha256 = excluded.last_sha256, last_fetched_at = excluded.last_fetched_at', src.source_id, url, r.etag, r.lastModified, r.sha256, iso());
    record(job, src, url, r, { outcome: 'fetched', documentId });
    job.stats.bytes = (job.stats.bytes || 0) + r.bytes; job.stats.documents = (job.stats.documents || 0) + 1;
    return r;
  }

  const overBudget = (job) => (job.cancel.value ? 'cancelled' : (job.stats.documents || 0) >= job.budget.maxDocs ? 'max_documents' : (job.stats.bytes || 0) >= job.budget.maxBytes ? 'max_bytes' : now() > job.deadline ? 'max_runtime' : null);

  /* job: { id, scopeSources:[source rows], budget:{maxDocs,maxBytes,maxRuntimeMs}, cancel:{value} } -> stats */
  async function run(job) {
    job.stats = {}; job.deadline = now() + job.budget.maxRuntimeMs;
    for (const raw of job.scopeSources) {
      const src = Object.assign({}, raw, { urls_first: JSON.parse(raw.urls_json)[0] });
      const limits = JSON.parse(raw.limits_json); const urls = JSON.parse(raw.urls_json); const perms = JSON.parse(raw.permissions_json);
      if (!perms.fetch) { record(job, src, urls[0], null, { outcome: 'skipped_no_permission' }); continue; }
      event(job.id, src.source_id, 'source.start', { urls: urls.length });
      let docsThisSource = 0;
      for (const url of urls) {
        const stop = overBudget(job); if (stop) { job.stats.stoppedBy = stop; return job.stats; }
        const r = await fetchOne(job, src, url, limits);
        if (r && src.kind !== "feed") docsThisSource++;
        if (r && src.kind === 'feed') {
          const f = feed.parseFeed(r.body.toString('utf8'));
          if (f.format === 'bad' || f.format === 'refused') { job.stats.bad_feed = (job.stats.bad_feed || 0) + 1; event(job.id, src.source_id, 'feed.rejected', { url, reason: f.reason }); continue; }
          const seen = new Set(); const candidates = [];
          for (const it of f.items) {
            let abs; try { abs = new URL(it.link, url); } catch (_) { continue; }
            const v = ssrf.vetUrl(abs.toString(), { allowedHost: src.host, testMode });
            if (!v.ok || !v.url.toString().startsWith(src.url_prefix) || seen.has(v.url.toString())) { if (!v.ok || !v.url.toString().startsWith(src.url_prefix)) job.stats.links_ignored = (job.stats.links_ignored || 0) + 1; continue; }
            seen.add(v.url.toString()); candidates.push(v.url.toString());
          }
          for (const link of candidates.slice(0, limits.maxDocsPerRun)) {
            const stop2 = overBudget(job); if (stop2) { job.stats.stoppedBy = stop2; return job.stats; }
            if (docsThisSource >= limits.maxDocsPerRun) break;
            if (await fetchOne(job, src, link, limits)) docsThisSource++;
          }
        }
      }
      event(job.id, src.source_id, 'source.end', { documents: docsThisSource });
    }
    return job.stats;
  }

  return { run, robotsCache, nextAllowed };
}

module.exports = { createCollector };

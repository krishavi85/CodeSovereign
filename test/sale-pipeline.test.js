'use strict';
/* SALE-3: collect -> validate -> publish as one optional, scheduled-capable pipeline; citations; disputes shown as disputes; freshness.
 * Everything runs against a LOCAL web server; no model, no internet. */
const path = require('path');
const { tmp, rm, server, FEED, makeLearning, proposal } = require('./sale-common');

const PAD = '<p>This reference chapter explains how the framework wires routing, middleware and error handling in production deployments.</p>';
const page = (title, body, pub) => '<!doctype html><html><head><title>' + title + '</title>' + (pub ? '<meta property="article:published_time" content="' + pub + '">' : '') + '</head><body><h1>' + title + '</h1>' + PAD + body + '</body></html>';

module.exports = async function (t) {
  const base = tmp('sale-pipe-'); const open = []; let n = 0;
  const hold = { ver: 1, a: page('Doc A', '<p>Widget 2.0.0 was released on 2026-04-01. Zebra caching keeps hot keys in memory.</p>', '2026-04-02T08:00:00Z') };
  const routes = {
    '/robots.txt': { status: 404, body: 'no' },
    '/feed.xml': (req, res) => { res.writeHead(200, { 'content-type': 'application/rss+xml' }); res.end(FEED(s.base, [{ title: 'A v' + hold.ver, link: '/docs/a' }, { title: 'B', link: '/docs/b' }])); },
    '/docs/a': (req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(hold.a); },
    '/docs/b': { body: page('Doc B', '<p>Gadget 1.0.0 was released on 2026-01-10. Giraffe indexing partitions the table by key range.</p>') },
    '/feed2.xml': (req, res) => { res.writeHead(200, { 'content-type': 'application/rss+xml' }); res.end(FEED(s.base, [{ title: 'C', link: '/docs2/c' }])); },
    '/docs2/c': { body: page('Doc C', '<p>Widget 2.0.0 was released on 2026-04-09.</p>') }
  };
  const s = await server(routes);
  try {
    async function mk(settings) {
      const dir = path.join(base, 'h' + (++n)); require('fs').mkdirSync(dir, { recursive: true });
      const h = makeLearning(dir); open.push(h);
      await require('./sale-common').approved(h, s.base);
      await h.L.setEgress('granted'); if (settings) h.L.setSchedule(settings);
      return h;
    }
    const sync = async (h) => { const r = h.L.startSync({}); await h.L.internal.awaitJob(r.jobId); return h.L.job(r.jobId).job; };

    /* ============ defaults: collection alone changes nothing else ============ */
    {
      const h = await mk(); const job = await sync(h);
      t.ok('by default a sync only collects: documents stay QUARANTINED, no pipeline ran, nothing published', job.stats.documents === 3 && job.stats.pipeline === undefined && h.L.documents({}).documents.every((d) => d.status === 'QUARANTINED') && h.L.knowledge().knowledge.activeSnapshot === null);
      t.deepEqual('the two new settings exist and are OFF', [h.L.schedule().schedule.validateAfterSync, h.L.schedule().schedule.publishAfterValidate], [false, false]);
    }
    /* ============ the pipeline after a sync ============ */
    {
      const h = await mk({ validateAfterSync: true, publishAfterValidate: true }); const job = await sync(h);
      t.ok('with both on: the job validates what it collected (feed = discovery only, two pages accepted) and publishes snapshot 1', job.stats.pipeline.examined === 3 && job.stats.pipeline.accepted === 2 && job.stats.pipeline.discovery_only === 1 && job.stats.published.status === 'published' && job.stats.published.version === 1);
      const r = h.L.search({ query: 'zebra caching' });
      t.ok('search finds the page; every hit points to a numbered citation', r.results.length === 1 && r.results[0].citation_id === 1 && r.citations.length === 1);
      const c = r.citations[0];
      t.ok('the citation carries title, URL, publisher, both dates, license, source revision and a content hash', c.title === 'Doc A' && c.url === s.base + '/docs/a' && c.publisher === new URL(s.base).host && c.published_at === '2026-04-02T08:00:00.000Z' && c.retrieved_at && c.license === 'CC-BY-4.0' && c.source_revision && /^[0-9a-f]{16}$/.test(c.content_sha256));
      t.ok('a question whose words are spread over passages still finds the page (any-word fallback), while a question with no matching word finds nothing', h.L.search({ query: 'zebra caching elephants' }).results.length === 1 && h.L.search({ query: 'elephants unicorns' }).results.length === 0);
      const two = h.L.search({ query: 'routing middleware' });
      t.ok('a question that matches both pages cites each once, numbered in order of relevance', two.citations.length === 2 && new Set(two.results.map((x) => x.citation_id)).size === 2 && two.results.every((x) => two.citations.some((cc) => cc.id === x.citation_id)));
      t.ok('results are still reference data with no authority', r.results.every((x) => x.usage === 'reference_data_only' && x.instruction_authority === 'none'));

      const again = await sync(h);
      t.ok('a second sync with nothing new does not validate or republish', again.stats.documents === undefined && again.stats.pipeline === undefined && h.L.knowledge().knowledge.activeSnapshot.version === 1);
      hold.ver = 2; hold.a = page('Doc A', '<p>Widget 2.0.0 was released on 2026-04-01. Zebra caching now evicts the least recently used key first.</p>', '2026-05-02T08:00:00Z');
      const third = await sync(h);
      t.ok('a changed page is collected again, the old version is SUPERSEDED, and snapshot 2 replaces snapshot 1', third.stats.pipeline.accepted === 1 && third.stats.published.version === 2 && h.ms.internal.ensure().db.all("SELECT status FROM documents WHERE canonical_url = '" + s.base + "/docs/a' ORDER BY retrieved_at").map((d) => d.status).join() === 'SUPERSEDED,ACCEPTED');
      const nw = h.L.search({ query: 'zebra caching' });
      t.ok('search now returns only the current text, with the new publication date', nw.results.length === 1 && /least recently used/.test(nw.results[0].text) && nw.citations[0].published_at === '2026-05-02T08:00:00.000Z');
      const fr = h.L.knowledge().knowledge.freshness;
      t.ok('freshness: newest/oldest accepted dates, no stale documents, the last collection and publication are reported', fr.staleDocuments === 0 && fr.lastCollection.status === 'completed' && fr.lastPublishedAt && fr.oldestAcceptedRetrievedAt && fr.staleAfterDays === 730);
      hold.a = page('Doc A', '<p>Widget 2.0.0 was released on 2026-04-01. Zebra caching keeps hot keys in memory.</p>', '2026-04-02T08:00:00Z');
    }
    /* ============ disagreement is reported, not hidden ============ */
    {
      const h = await mk({ validateAfterSync: true, publishAfterValidate: true });
      const p2 = h.L.proposeSource(proposal(s.base, { name: 'Second source', urls: [s.base + '/feed2.xml'], urlPrefix: s.base + '/docs2/' })).proposalId; await h.L.approveSource(p2, 'granted');
      const job = await sync(h);
      t.ok('two approved sources state different release dates for Widget 2.0.0: the claims are disputed and both pages are held back', job.stats.pipeline.accepted === 3 && h.L.knowledge().knowledge.unresolvedConflicts === 2 && h.L.knowledge().knowledge.activeSnapshot.document_count === 1);
      const r = h.L.search({ query: 'widget released' });
      t.equal('the disputed pages are not returned as answers', r.results.length, 0);
      t.ok('...and the answer says the sources disagree, listing each value with its evidence class', r.disputes.length === 1 && r.disputes[0].note === 'sources disagree; not settled' && r.disputes[0].subject === 'widget' && r.disputes[0].values.map((v) => v.value).sort().join() === '2026-04-01,2026-04-09');
      const ok = h.L.search({ query: 'giraffe indexing' });
      t.ok('an unrelated question is answered normally and carries no dispute notice', ok.results.length === 1 && ok.disputes.length === 0);
    }
    /* ============ failures never publish a half result ============ */
    {
      let boom = false; const dir = path.join(base, 'hboom'); require('fs').mkdirSync(dir, { recursive: true });
      const h = makeLearning(dir, { knowledgeHooks: { beforeActivate: () => { if (boom) throw new Error('simulated'); } } }); open.push(h);
      await require('./sale-common').approved(h, s.base); await h.L.setEgress('granted'); h.L.setSchedule({ validateAfterSync: true, publishAfterValidate: true });
      await sync(h); boom = true; hold.ver = 3; hold.a = page('Doc A', '<p>Widget 2.0.0 was released on 2026-04-01. Zebra caching changed again entirely for this test.</p>', '2026-06-02T08:00:00Z');
      const job = await sync(h);
      t.ok('a publication that fails after a sync is reported on the job (pipeline_error), the job itself is not failed, and the previous snapshot keeps serving', job.status === 'completed' && /publication failed/.test(job.stats.pipeline_error || '') && h.L.knowledge().knowledge.activeSnapshot.version === 1 && h.L.search({ query: 'zebra caching' }).results.length === 1);
      hold.a = page('Doc A', '<p>Widget 2.0.0 was released on 2026-04-01. Zebra caching keeps hot keys in memory.</p>', '2026-04-02T08:00:00Z');
    }
    /* ============ the approval dialog says what is being approved ============ */
    {
      const seen = []; const dir = path.join(base, 'hdlg'); require('fs').mkdirSync(dir, { recursive: true });
      const h = makeLearning(dir, { confirm: async (o) => { seen.push(o); return true; } }); open.push(h);
      await h.L.setEgress('granted');
      t.ok('a learning approval dialog is titled for learning, not for a training job', seen.length === 1 && /learning/i.test(seen[0].title) && !/training/i.test(seen[0].title + seen[0].message) && /internet|websites/i.test(seen[0].detail));
    }
    /* ============ schema ============ */
    {
      const ipc = require('../electron/lib/learning/ipc'); const { validate } = require('../electron/lib/modelstudio/schema');
      t.ok('setSchedule accepts the two booleans and nothing that would auto-train or deploy', validate(ipc.REQ.setSchedule, { validateAfterSync: true, publishAfterValidate: false }).length === 0 && validate(ipc.REQ.setSchedule, { validateAfterSync: 'yes' }).length > 0 && validate(ipc.REQ.setSchedule, { autoFineTune: true }).length > 0);
    }
  } finally { for (const x of open) { try { x.L.internal.abandon(); x.ms.internal.close(); } catch (_) { /* */ } } await s.close(); rm(base); }
};

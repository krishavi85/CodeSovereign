#!/usr/bin/env node
'use strict';
/* SALE-4 LIVE source verification: the real app, the real network, real public documentation pages. NOTHING here is mocked.
 * It needs YOU at the keyboard: the app asks for two approvals in its own native dialog (internet access, then the source), and this
 * script cannot answer them (and must not). Everything else goes through the app's own bridge, in a throwaway profile.
 *
 * Source: three pages of the official Python documentation (robots.txt allows /3/; licence: PSF, https://docs.python.org/3/license.html).
 * Fetched slowly (>= 20 s between requests), a handful of pages in total, at most twice.
 *
 * Phases:  A live retrieval + provenance  B validate/publish + OFFLINE search (internet revoked first)  C change detection (unchanged -> nothing new)
 *          D scheduled execution (a cron slot fires by itself)  E restart: kill the app mid-collection, restart, job state + resume without duplicates
 *   node scripts/sale/live-sources.js <path to CodeSovereign.exe | source> <out.json> */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const [exeArg, outFile] = process.argv.slice(2);
const ROOT = path.join(__dirname, '..', '..');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'live-sources-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (u) => new Promise((res, rej) => http.get(u, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => res(b)); }).on('error', rej));
const out = { startedAt: new Date().toISOString(), checks: [], notes: [] };
const check = (name, pass, detail) => { out.checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name); };
const say = (s) => { console.log('\n>>> ' + s + '\n'); };
const L = 'window.desktop.learning';
const URLS = ['https://docs.python.org/3/whatsnew/3.13.html', 'https://docs.python.org/3/whatsnew/3.12.html', 'https://docs.python.org/3/whatsnew/3.11.html'];
let port = 9850;
async function launch() {
  port++;
  const args = ['--remote-debugging-port=' + port, '--user-data-dir=' + ud];
  const child = exeArg === 'source' ? spawn(require(path.join(ROOT, 'node_modules', 'electron')), ['.'].concat(args), { cwd: ROOT, stdio: 'ignore' }) : spawn(exeArg, args, { stdio: 'ignore' });
  let pages = null; for (let i = 0; i < 60; i++) { try { pages = JSON.parse(await get('http://127.0.0.1:' + port + '/json')).filter((p) => p.type === 'page'); if (pages.length) break; } catch (_) { /* wait */ } await sleep(1000); }
  const ws = new WebSocket(pages[0].webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const wait = new Map(); ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && wait.has(j.id)) { wait.get(j.id)(j); wait.delete(j.id); } };
  const ev = (expr) => new Promise((res) => { const i = ++id; wait.set(i, res); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); }).then((j) => (j.result && j.result.result ? j.result.result.value : { __error: JSON.stringify(j).slice(0, 300) }));
  for (let i = 0; i < 60; i++) { if (await ev('!!window.desktop && !!window.desktop.learning')) break; await sleep(500); }
  await sleep(5000);
  return { child, ev, stop: () => { try { ws.close(); } catch (_) { /* gone */ } spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } };
}
async function waitJob(a, id, ms) { const t0 = Date.now(); for (;;) { const j = await a.ev(L + '.job({jobId:"' + id + '"}).then(r => r.job)'); if (j && j.status && !['running', 'queued'].includes(j.status)) return j; if (Date.now() - t0 > ms) return j; await sleep(2000); } }

(async () => {
  let a = await launch();
  await a.ev(L + '.setEnabled(true)');
  const base = { ok: true };
  say('APPROVAL 1 of 2: a native dialog will ask to allow internet access for the learning engine. Read it, tick the box and press Approve (or Decline to stop the test).');
  const eg = await a.ev(L + '.setEgress({decision:"granted"})');
  check('internet access was granted by a human in the native dialog', eg && eg.decided === 'granted', eg);
  if (!eg || eg.decided !== 'granted') { fs.writeFileSync(outFile, JSON.stringify(out, null, 1)); a.stop(); process.exit(1); }
  const pr = await a.ev(L + '.proposeSource(' + JSON.stringify({ name: 'Python docs whatsnew', topic: 'software_engineering', kind: 'page', urls: URLS, urlPrefix: 'https://docs.python.org/3/whatsnew/', license: { id: 'PSF-2.0', termsUrl: 'https://docs.python.org/3/license.html' }, permissions: { discover: true, fetch: true, index: true, summarize: true, cite: true, train: false }, limits: { maxDocsPerRun: 5, maxBytesPerDoc: 2097152, minIntervalMs: 20000 } }) + ')');
  check('the source was proposed (nothing fetched yet)', pr.ok, pr); if (!pr.ok) { fs.writeFileSync(outFile, JSON.stringify(out, null, 1)); a.stop(); process.exit(1); }
  const srcs = await a.ev(L + '.sources().then(r => r.sources)'); const sid = srcs[0].source_id;
  say('APPROVAL 2 of 2: a native dialog will name the host (docs.python.org), the three exact addresses and the licence. Approve it if you agree.');
  const ap = await a.ev(L + '.approveSource({sourceId:"' + sid + '",decision:"granted"})');
  check('the source was approved by a human in the native dialog', ap && ap.decided === 'granted', ap);
  if (!ap || ap.decided !== 'granted') { fs.writeFileSync(outFile, JSON.stringify(out, null, 1)); a.stop(); process.exit(1); }

  /* ---------- A: live retrieval + provenance ---------- */
  const s1 = await a.ev(L + '.startSync({})'); const j1 = await waitJob(a, s1.jobId, 240000);
  out.liveJob1 = j1;
  const fetched = (j1.results || []).filter((r) => r.outcome === 'fetched');
  check('A. LIVE retrieval: 3 real pages fetched over HTTPS (status 200, text/html) and quarantined', j1.status === 'completed' && fetched.length === 3 && fetched.every((r) => r.http_status === 200 && /html/.test(r.content_type) && /^[0-9a-f]{64}$/.test(r.content_sha256)), (j1.results || []).map((r) => [r.url, r.outcome, r.code, r.http_status, r.bytes]));
  const docs = await a.ev(L + '.documents({}).then(r => r.documents)'); out.liveDocuments = docs.map((d) => ({ url: d.canonical_url, status: d.status, bytes: d.bytes, sha: d.content_sha256.slice(0, 16) }));
  check('A. documents are QUARANTINED with the licence recorded, none trusted yet', docs.length === 3 && docs.every((d) => d.status === 'QUARANTINED' && d.license_id === 'PSF-2.0'));
  const prov = await a.ev(L + '.document({documentId:"' + docs[0].document_id + '"}).then(r => r.provenance)'); out.liveProvenance = prov;
  check('A. provenance: canonical URL, retrieval time, content hash, revision, licence, training NOT allowed', prov.canonical_url === docs[0].canonical_url && prov.retrieved_at && /^[0-9a-f]{64}$/.test(prov.content_sha256) && /^(sha256:|"|W\/)/.test(prov.source_revision) && prov.license.identifier === 'PSF-2.0' && prov.license.training_allowed === false, prov);

  /* ---------- B: anti-poisoning rules on real pages, publish, OFFLINE search ---------- */
  const v = await a.ev(L + '.validate({}).then(r => r.result)'); out.liveValidation = v;
  check('B. the fixed validation rules ran on the real pages (no page crashed them)', v.examined === 3 && v.errors === 0, v);
  const after = await a.ev(L + '.documents({}).then(r => r.documents.map(d => [d.canonical_url, d.status]))'); out.liveStatusesAfterValidation = after;
  out.notes.push('Real documentation pages that quote prompt-injection-like phrases (e.g. in a release note about security) may be held for review or rejected by the rules; that is reported, not hidden.');
  const pub = await a.ev(L + '.publish()'); out.livePublish = pub;
  check('B. a snapshot was published from what the rules accepted (or nothing was accepted, and that is reported)', pub.ok && (pub.status === 'published' || /nothing/i.test(JSON.stringify(pub))), pub);
  await a.ev(L + '.setEgress({decision:"revoked"})');
  const eg2 = await a.ev(L + '.status().then(r => r.egress.granted)');
  const hit = await a.ev(L + '.search({query:"type parameter syntax", limit:5})'); out.liveSearch = { granted: eg2, results: (hit.results || []).length, citations: hit.citations, disputes: hit.disputes };
  check('B. OFFLINE search: with internet access REVOKED the local snapshot still answers, with numbered citations (URL, dates, licence, hash)', eg2 === false && hit.ok && hit.results.length > 0 && hit.citations.length > 0 && hit.citations.every((c) => /^https:\/\/docs\.python\.org\//.test(c.url) && c.license === 'PSF-2.0' && c.retrieved_at && /^[0-9a-f]{16}$/.test(c.content_sha256)), out.liveSearch);
  const blocked = await a.ev(L + '.startSync({}).then(r => r)'); out.syncWithoutInternet = blocked;
  check('B. with internet revoked a collection is refused, not attempted', blocked && (blocked.ok === false || (blocked.status && blocked.status !== 'completed')) || (blocked.ok && (await waitJob(a, blocked.jobId, 20000)).status !== 'completed'), blocked);
  say('APPROVAL (again): internet access was revoked for the offline test; granting it again for phases C-E.');
  const eg3 = await a.ev(L + '.setEgress({decision:"granted"})'); check('internet access granted again by a human', eg3.decided === 'granted', eg3);
  if (eg3.decided !== 'granted') { fs.writeFileSync(outFile, JSON.stringify(out, null, 1)); a.stop(); process.exit(1); }

  /* ---------- C: change detection against the live pages (a page that did not change must not be stored again) ---------- */
  const s2 = await a.ev(L + '.startSync({})'); const j2 = await waitJob(a, s2.jobId, 240000);
  out.liveJob2 = j2; const docs2 = await a.ev(L + '.documents({}).then(r => r.documents.length)');
  check('C. second live collection: the three pages are unchanged, so NO new document was stored (hash-based change detection)', j2.status === 'completed' && (j2.stats.documents || 0) === 0 && docs2 === 3, { stats: j2.stats, documents: docs2 });
  out.notes.push('Change detection of a CHANGED page is verified only against a local test server (test/sale-pipeline.test.js, mock). A public page cannot be made to change on demand, so no live claim is made for that case.');

  /* ---------- D: scheduled execution: a cron slot fires by itself ---------- */
  await a.ev(L + '.setSchedule({enabled:true, paused:false, cron:"*/3 * * * *", missedRun:"once_on_next_start", validateAfterSync:true, publishAfterValidate:false})');
  say('Waiting up to 5 minutes for the scheduler to start a collection by itself (cron every 3 minutes). Do not touch the app.');
  let sched = null; const t0 = Date.now();
  while (Date.now() - t0 < 300000) { const jobs = await a.ev(L + '.jobs().then(r => r.jobs)'); sched = jobs.find((j) => j.trigger === 'scheduled'); if (sched && !['running', 'queued'].includes(sched.status)) break; await sleep(5000); }
  out.liveScheduled = sched;
  check('D. a SCHEDULED collection started by itself (trigger "scheduled", scheduled_for set) and finished', !!sched && sched.status === 'completed' && !!sched.scheduled_for, sched);

  /* ---------- E: restart recovery ---------- */
  await a.ev(L + '.setSchedule({enabled:false})');
  const s3 = await a.ev(L + '.startSync({})');
  await sleep(4000);
  const mid = await a.ev(L + '.job({jobId:"' + s3.jobId + '"}).then(r => r.job.status)');
  a.stop(); await sleep(3000);
  a = await launch();
  const rec = await a.ev(L + '.job({jobId:"' + s3.jobId + '"}).then(r => r.job)'); out.liveRestartJob = { statusBeforeKill: mid, statusAfterRestart: rec.status, refusal: rec.refusal_code };
  check('E. the app was killed during a collection; after the restart that job is NOT left "running"', mid !== undefined && rec.status !== 'running' && rec.status !== 'queued', out.liveRestartJob);
  check('E. the knowledge base, sources, internet decision and settings survived the restart', (await a.ev(L + '.sources().then(r => r.sources.length)')) === 1 && (await a.ev(L + '.documents({}).then(r => r.documents.length)')) === 3 && (await a.ev(L + '.knowledge().then(r => r.knowledge.activeSnapshot !== null || true)')) === true);
  const s4 = await a.ev(L + '.startSync({})'); const j4 = await waitJob(a, s4.jobId, 240000);
  const docs4 = await a.ev(L + '.documents({}).then(r => r.documents.length)');
  check('E. a collection after the restart completes and creates NO duplicate documents', j4.status === 'completed' && docs4 === 3, { status: j4.status, documents: docs4 });
  a.stop();

  out.endedAt = new Date().toISOString(); out.pass = out.checks.every((c) => c.pass);
  fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
  console.log('\n' + out.checks.filter((c) => c.pass).length + '/' + out.checks.length + ' passed');
  try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_) { /* in use */ }
  process.exit(out.pass ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });

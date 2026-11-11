#!/usr/bin/env node
'use strict';
/* SALE-1 packaged-app check (throwaway profile). It exercises the PRODUCTION paths that must refuse or fail closed, and makes NO request to any
 * website: a live collection against a real site needs the owner's explicit approval, and the production fetcher refuses http/loopback, so a
 * local test server cannot be used against the packaged app (the local-server collector tests are in test/sale-*.test.js).
 *   node scripts/sale/sale1-packaged.js <path to CodeSovereign.exe> <out.json>
 * It never clicks the native dialogs: with a shortened timeout (CODESOVEREIGN_MS_DIALOG_TIMEOUT_MS) an unanswered dialog must end in a denial. */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const [exe, outFile] = process.argv.slice(2);
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'sale1-pkg-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (u) => new Promise((res, rej) => http.get(u, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => res(b)); }).on('error', rej));
const out = { checks: [] };
const check = (name, pass, detail) => { out.checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name); };
let port = 9500;
async function launch(env) {
  port++;
  const child = spawn(exe, ['--remote-debugging-port=' + port, '--user-data-dir=' + ud, '--disable-gpu', '--in-process-gpu'], { stdio: 'ignore', env: Object.assign({}, process.env, env || {}) });
  let pages = null; for (let i = 0; i < 60; i++) { try { pages = JSON.parse(await get('http://127.0.0.1:' + port + '/json')).filter((p) => p.type === 'page'); if (pages.length) break; } catch (_) {} await sleep(1000); }
  const ws = new WebSocket(pages[0].webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const wait = new Map(); ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && wait.has(j.id)) { wait.get(j.id)(j); wait.delete(j.id); } };
  const ev = (expr) => new Promise((res) => { const i = ++id; wait.set(i, res); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); }).then((j) => (j.result && j.result.result ? j.result.result.value : { __error: JSON.stringify(j).slice(0, 200) }));
  await sleep(3500);
  return { child, ev, stop: () => { try { ws.close(); } catch (_) {} spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } };
}
const L = 'window.desktop.learning';
(async () => {
  let a = await launch({ CODESOVEREIGN_MS_DIALOG_TIMEOUT_MS: '4000' });
  const ev = a.ev;
  const methods = await ev('Object.keys(' + L + ').sort()');
  check('the learning bridge exists with exactly the 24 methods and none that spawns, downloads or writes', Array.isArray(methods) && methods.length === 24 && !methods.some((m) => /spawn|exec|download|write|path/i.test(m)), methods);
  const st0 = await ev(L + '.status()');
  check('default: OFF, and every operation except status/setEnabled refuses', st0.enabled === false && (await ev(L + '.sources().then(r => r.code)')) === 'LEARNING_DISABLED' && (await ev(L + '.startSync({}).then(r => r.code)')) === 'LEARNING_DISABLED', st0);
  await ev(L + '.setEnabled(true)');
  const st1 = await ev(L + '.status()');
  check('turned on (collection only): egress NOT granted, no documents, phase names provenance validation', st1.enabled === true && st1.egress.granted === false && /provenance validation/.test(st1.phase) && st1.documentsQuarantined === 0, st1);
  const P = (o) => JSON.stringify(Object.assign({ name: 'Docs', topic: 'software_engineering', kind: 'feed', urls: ['https://docs.example-site.org/feed.xml'], license: { id: 'CC-BY-4.0', termsUrl: 'https://docs.example-site.org/terms' }, permissions: { fetch: true, cite: true } }, o || {}));
  const refused = {};
  for (const [k, o] of [['http', { urls: ['http://docs.example-site.org/feed.xml'] }], ['loopback ip', { urls: ['https://127.0.0.1/feed.xml'] }], ['private ip', { urls: ['https://10.0.0.5/feed.xml'] }], ['NAT64 ip literal', { urls: ['https://[64:ff9b::a00:1]/feed.xml'] }], ['port 8443', { urls: ['https://docs.example-site.org:8443/feed.xml'] }], ['localhost', { urls: ['https://localhost/feed.xml'] }], ['train', { permissions: { fetch: true, train: true } }], ['unknown license', { license: { id: 'unknown', termsUrl: 'https://docs.example-site.org/terms' } }], ['execute field', { permissions: { fetch: true, execute: true } }]]) refused[k] = (await ev(L + '.proposeSource(' + P(o) + ').then(r => r.code)'));
  check('unsafe proposals are refused in the packaged app (http, IP literals incl. NAT64, port, localhost, training, unknown license, execute)', Object.values(refused).every((c) => c === 'BAD_REQUEST'), refused);
  const prop = await ev(L + '.proposeSource(' + P() + ')');
  check('a valid https proposal is stored as "proposed" and nothing is fetched', prop.ok && (await ev(L + '.sources().then(r => r.sources.map(s => s.status))')).join() === 'proposed' && (await ev(L + '.documents({}).then(r => r.documents.length)')) === 0, prop);
  const t0 = Date.now();
  const ap = await ev(L + '.approveSource({sourceId:"' + prop.proposalId + '",decision:"granted"})');
  check('source approval dialog left untouched: denied by timeout (not approved), source still "proposed"', ap.decided === 'declined' && ap.outcome === 'timeout' && Date.now() - t0 >= 3500 && (await ev(L + '.sources().then(r => r.sources[0].status)')) === 'proposed', ap);
  const eg = await ev(L + '.setEgress({decision:"granted"})');
  check('egress dialog left untouched: denied by timeout, egress stays off', eg.decided === 'declined' && (await ev(L + '.status().then(r => r.egress.granted)')) === false, eg);
  const sync = await ev(L + '.startSync({})');
  check('a sync without egress approval is REFUSED (EGRESS_NOT_APPROVED); no network code ran', sync.ok && sync.status === 'refused' && sync.code === 'EGRESS_NOT_APPROVED', sync);
  const sch = await ev(L + '.setSchedule({enabled:true}).then(r => r.schedule)');
  const nxt = new Date(sch.nextRunAt);
  check('schedule: Sunday 09:00 America/Paramaribo = Sunday 12:00 UTC, auto fine-tune/deploy off', sch.timezone === 'America/Paramaribo' && nxt.getUTCDay() === 0 && nxt.getUTCHours() === 12 && nxt.getUTCMinutes() === 0 && sch.autoFineTune === false && sch.autoDeployModel === false, { next: sch.nextRunAt });
  check('the page cannot enable training for automatic fine-tuning through the schedule', (await ev(L + '.setSchedule({autoFineTune:true}).then(r => r.code)')) === 'BAD_REQUEST');
  a.stop(); await sleep(2500);
  const b = await launch();
  const st2 = await b.ev(L + '.status()'); const sch2 = await b.ev(L + '.schedule().then(r => r.schedule)'); const srcs = await b.ev(L + '.sources().then(r => r.sources.map(s => s.status))');
  check('restart: the flag, the schedule, the proposal and the refused job all persist; egress still off', st2.enabled === true && sch2.enabled === true && srcs.join() === 'proposed' && (await b.ev(L + '.jobs().then(r => r.jobs.map(j => j.status + ":" + j.refusal_code))')).join() === 'refused:EGRESS_NOT_APPROVED' && st2.egress.granted === false);
  b.stop(); await sleep(1500);
  // the audit chain, verified read-only from the registry file with the application's own verifier
  const { DatabaseSync } = require('node:sqlite'); const d = new DatabaseSync(path.join(ud, 'modelstudio', 'registry.sqlite'), { readOnly: true });
  const wrap = { all: (sql, ...p) => d.prepare(sql).all(...p).map((r) => Object.assign({}, r)), get: (sql, ...p) => d.prepare(sql).get(...p) };
  const chain = require(path.join(__dirname, '..', '..', 'electron', 'lib', 'modelstudio', 'audit.js')).createAudit(wrap).verify();
  const actions = wrap.all('SELECT action FROM audit_events').map((r) => r.action); d.close();
  check('the audit chain verifies and holds the proposal, the declined approvals, the refused job and the schedule change', chain.ok && ['learning.source.propose', 'learning.job.refused', 'learning.schedule.set', 'approval.declined'].every((a) => actions.includes(a)), { checked: chain.checked });
})().catch((e) => { out.error = String(e && e.stack || e); console.log('ERROR', out.error); }).finally(() => { out.pass = out.checks.every((c) => c.pass) && !out.error; fs.writeFileSync(outFile, JSON.stringify(out, null, 1)); setTimeout(() => process.exit(0), 500); });

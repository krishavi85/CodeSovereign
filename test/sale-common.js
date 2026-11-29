'use strict';
/* Helpers for test/sale-*.test.js. Everything talks to a LOCAL test web server on 127.0.0.1; no test contacts the internet. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { spawnSync } = require('child_process');
const { tmp, rm, makeStudio } = require('./modelstudio-common');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, what) { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out waiting for ' + what); await sleep(20); } }

/* routes: { '/path': (req, res, seen) => {...} | { status, headers, body } } ; every request is recorded in `seen` */
function server(routes, opts) {
  const seen = [];
  const handler = (req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    const r = routes[req.url.split('?')[0]] || routes['*'];
    if (!r) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('nf'); }
    if (typeof r === 'function') return r(req, res, seen);
    res.writeHead(r.status || 200, Object.assign({ 'content-type': 'text/html' }, r.headers || {})); res.end(r.body == null ? '' : r.body);
  };
  const srv = opts && opts.tls ? https.createServer(opts.tls, handler) : http.createServer(handler);
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, seen, port: srv.address().port, base: (opts && opts.tls ? 'https' : 'http') + '://127.0.0.1:' + srv.address().port, close: () => new Promise((r) => { srv.closeAllConnections && srv.closeAllConnections(); srv.close(r); }) })));
}

function selfSigned(dir) {
  const k = path.join(dir, 'k.pem'), c = path.join(dir, 'c.pem');
  const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', k, '-out', c, '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0 || !fs.existsSync(c)) return null;
  return { key: fs.readFileSync(k), cert: fs.readFileSync(c) };
}

const FEED = (base, items) => '<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>' + items.map((i) => '<item><title>' + i.title + '</title><link>' + (i.link.startsWith('http') ? i.link : base + i.link) + '</link><pubDate>Mon, 02 Nov 2026 10:00:00 GMT</pubDate></item>').join('') + '</channel></rss>';

// a Model Studio instance + the learning engine on top of it, with a native-confirmation stub
function makeLearning(dir, over) {
  const o = Object.assign({ confirm: async () => true, clock: undefined, resolver: undefined }, over || {});
  const ms = makeStudio(dir, { confirm: o.confirm });
  ms.internal.ensure();
  let on = true;
  const L = require('../electron/lib/learning').create({ modelStudio: ms, flag: { get: () => on, set: (v) => { on = v === true; } }, testMode: true, clock: o.clock, resolver: o.resolver, tls: o.tls, knowledgeHooks: o.knowledgeHooks, env: {} });
  return { ms, L, setFlag: (v) => { on = v; } };
}
const proposal = (base, over) => Object.assign({ name: 'Local docs', topic: 'software_engineering', kind: 'feed', urls: [base + '/feed.xml'], urlPrefix: base + '/docs/', license: { id: 'CC-BY-4.0', termsUrl: base + '/terms' }, permissions: { discover: true, fetch: true, index: true, summarize: true, cite: true }, limits: { minIntervalMs: 0 } }, over || {});
async function approved(h, base, over) { const { proposalId } = h.L.proposeSource(proposal(base, over)); const r = await h.L.approveSource(proposalId, 'granted'); if (r.decided !== 'granted') throw new Error('not granted: ' + r.decided); return proposalId; }

module.exports = { tmp, rm, sleep, until, server, selfSigned, FEED, makeLearning, proposal, approved };

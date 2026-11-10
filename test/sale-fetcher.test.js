'use strict';
/* SALE-1: the hardened fetcher, against a LOCAL test server (no internet). Includes a real TLS handshake with a throwaway certificate. */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { createFetcher } = require('../electron/lib/learning/fetcher');
const { tmp, rm, server, selfSigned, sleep } = require('./sale-common');

module.exports = async function (t) {
  const f = createFetcher({ testMode: true, allowLoopback: true });
  const host = '127.0.0.1';
  const S = async (routes, opts) => server(routes, opts);

  /* ---------- success, hashing, conditional requests ---------- */
  {
    let hits = 0;
    const s = await S({ '/doc': (req, res) => { hits++; if (req.headers['if-none-match'] === '"v1"') { res.writeHead(304); return res.end(); } res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', etag: '"v1"', 'last-modified': 'Mon, 02 Nov 2026 10:00:00 GMT' }); res.end('<h1>hello</h1>'); } });
    const r = await f.get(s.base + '/doc', { allowedHost: host, maxBytes: 10000 });
    t.ok('a plain GET is fetched, hashed (sha256) and typed', r.status === 'fetched' && r.body.toString() === '<h1>hello</h1>' && /^[0-9a-f]{64}$/.test(r.sha256) && r.contentType === 'text/html' && r.bytes === 14 && r.etag === '"v1"');
    const r2 = await f.get(s.base + '/doc', { allowedHost: host, maxBytes: 10000, etag: '"v1"' });
    t.ok('an unchanged document answers 304 and is reported as not_modified (no body read)', r2.status === 'not_modified' && r2.httpStatus === 304 && !r2.body);
    const h = s.seen[0].headers;
    t.ok('request privacy: no cookie, no authorization, no referer, no origin, a fixed generic user-agent, gzip only', !h.cookie && !h.authorization && !h.referer && !h.origin && /^SovereignLearning\/1/.test(h['user-agent']) && h['accept-encoding'] === 'gzip' && h.connection === 'close');
    t.ok('the user-agent says nothing about the user, the machine or any project', !/(krish|users|windows|C:\\|project)/i.test(h['user-agent']));
    t.equal('exactly one request was made per fetch (no retries, no prefetch)', s.seen.length, 2);
    await s.close();
  }

  /* ---------- size limits ---------- */
  {
    const s = await S({
      '/big-cl': (req, res) => { res.writeHead(200, { 'content-type': 'text/plain', 'content-length': 5000000 }); res.write('x'.repeat(1000)); setTimeout(() => res.destroy(), 50); },
      '/big-stream': (req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); const iv = setInterval(() => { if (!res.write('y'.repeat(4096))) return; }, 1); res.on('close', () => clearInterval(iv)); },
      '/bomb': (req, res) => { res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' }); res.end(zlib.gzipSync(Buffer.alloc(50 * 1024 * 1024, 'a'))); },
      '/gz-ok': (req, res) => { res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' }); res.end(zlib.gzipSync('compressed hello')); },
      '/br': (req, res) => { res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'br' }); res.end('zzz'); }
    });
    const a = await f.get(s.base + '/big-cl', { allowedHost: host, maxBytes: 20000 });
    t.ok('a Content-Length above the cap is refused before the body is read', a.status === 'too_large' && a.code === 'TOO_LARGE');
    const b = await f.get(s.base + '/big-stream', { allowedHost: host, maxBytes: 20000, timeoutMs: 5000 });
    t.ok('an endless body with no length is cut off at the cap', b.status === 'too_large' && !b.body);
    const c = await f.get(s.base + '/bomb', { allowedHost: host, maxBytes: 100000 });
    t.ok('a gzip decompression bomb (50 MiB of "a" in ~50 KiB) is stopped by the decoded-size cap', c.status === 'too_large' && c.code === 'DECODE_BOMB');
    const d = await f.get(s.base + '/gz-ok', { allowedHost: host, maxBytes: 100000 });
    t.ok('an ordinary gzip body is decoded', d.status === 'fetched' && d.body.toString() === 'compressed hello');
    t.equal('an unsupported content-encoding (br) is refused', (await f.get(s.base + '/br', { allowedHost: host, maxBytes: 1000 })).code, 'BAD_ENCODING');
    await s.close();
  }

  /* ---------- content types ---------- */
  {
    const types = { '/exe': 'application/octet-stream', '/zip': 'application/zip', '/pdf': 'application/pdf', '/js': 'application/javascript', '/svg': 'image/svg+xml', '/img': 'image/png', '/none': '' };
    const routes = {}; for (const k of Object.keys(types)) routes[k] = { headers: { 'content-type': types[k] }, body: 'MZ\u0090' };
    routes['/md'] = { headers: { 'content-type': 'text/markdown' }, body: '# ok' }; routes['/json'] = { headers: { 'content-type': 'application/json; charset=utf-8' }, body: '{"a":1}' };
    const s = await S(routes);
    for (const k of Object.keys(types)) t.equal('content type ' + JSON.stringify(types[k]) + ' is refused', (await f.get(s.base + k, { allowedHost: host, maxBytes: 1000 })).code, 'BAD_CONTENT_TYPE');
    t.ok('markdown and JSON (with a charset) are accepted', (await f.get(s.base + '/md', { allowedHost: host, maxBytes: 1000 })).status === 'fetched' && (await f.get(s.base + '/json', { allowedHost: host, maxBytes: 1000 })).status === 'fetched');
    await s.close();
  }

  /* ---------- redirects ---------- */
  {
    const other = await S({ '/secret': { body: 'other host content' } });
    const s = await S({
      '/same': { status: 302, headers: { location: '/target' } }, '/target': { body: 'target' },
      '/loop1': { status: 302, headers: { location: '/loop2' } }, '/loop2': { status: 302, headers: { location: '/loop3' } }, '/loop3': { status: 302, headers: { location: '/loop4' } }, '/loop4': { status: 302, headers: { location: '/loop5' } }, '/loop5': { body: 'end' },
      '/cross': { status: 302, headers: { location: 'http://localhost:' + other.port + '/secret' } },
      '/private': { status: 302, headers: { location: 'http://10.0.0.5/admin' } },
      '/meta': { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } },
      '/file': { status: 302, headers: { location: 'file:///etc/passwd' } },
      '/empty': { status: 302, headers: { location: '' } }, '/badloc': { status: 302, headers: { location: 'http://[bad' } }
    });
    const ok = await f.get(s.base + '/same', { allowedHost: host, maxBytes: 1000 });
    t.ok('a same-host redirect is followed (and the final URL recorded)', ok.status === 'fetched' && ok.body.toString() === 'target' && ok.finalUrl.endsWith('/target') && ok.trail.length === 1);
    t.equal('more than 3 redirects: refused', (await f.get(s.base + '/loop1', { allowedHost: host, maxBytes: 1000 })).code, 'BLOCKED_REDIRECT');
    const x = await f.get(s.base + '/cross', { allowedHost: host, maxBytes: 1000 });
    t.ok('a redirect to ANOTHER host is refused, and that host never received a request', x.code === 'BLOCKED_REDIRECT' && other.seen.length === 0);
    for (const k of ['/private', '/meta', '/file', '/empty', '/badloc']) t.equal('redirect target refused: ' + k, (await f.get(s.base + k, { allowedHost: host, maxBytes: 1000 })).code, 'BLOCKED_REDIRECT');
    await s.close(); await other.close();
  }

  /* ---------- status codes, timeouts, rate limiting ---------- */
  {
    const s = await S({
      '/404': { status: 404, body: 'nope' }, '/500': { status: 500, body: 'boom' }, '/429': { status: 429, headers: { 'retry-after': '120' }, body: '' }, '/503': { status: 503, body: '' },
      '/slow': (req, res) => { setTimeout(() => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('late'); }, 1500); },
      '/hang-headers': () => { /* never answers */ }
    });
    t.equal('404 is an http_error, not content', (await f.get(s.base + '/404', { allowedHost: host, maxBytes: 1000 })).status, 'http_error');
    t.equal('500 is an http_error', (await f.get(s.base + '/500', { allowedHost: host, maxBytes: 1000 })).status, 'http_error');
    const r = await f.get(s.base + '/429', { allowedHost: host, maxBytes: 1000 });
    t.ok('429 is reported as rate_limited with its Retry-After (and not retried)', r.status === 'rate_limited' && r.retryAfter === '120' && s.seen.filter((x) => x.url === '/429').length === 1);
    t.equal('503 is rate_limited as well', (await f.get(s.base + '/503', { allowedHost: host, maxBytes: 1000 })).status, 'rate_limited');
    t.equal('a slow response past the timeout is a timeout', (await f.get(s.base + '/slow', { allowedHost: host, maxBytes: 1000, timeoutMs: 300 })).code, 'TIMEOUT');
    t.equal('a server that never answers is a timeout, not a hang', (await f.get(s.base + '/hang-headers', { allowedHost: host, maxBytes: 1000, timeoutMs: 300 })).code, 'TIMEOUT');
    await s.close();
    t.equal('a refused connection is a clean error', (await f.get('http://127.0.0.1:1/x', { allowedHost: host, maxBytes: 1000, timeoutMs: 2000 })).status, 'error');
  }

  /* ---------- the vetting is applied before any connection ---------- */
  {
    const s = await S({ '*': { body: 'should never be requested' } });
    const strict = createFetcher({ testMode: false });
    for (const u of [s.base + '/x', 'http://10.0.0.1/x', 'https://127.0.0.1/x', 'https://localhost/x', 'file:///etc/passwd', 'https://user:pw@docs.example/x']) {
      const r = await strict.get(u, { allowedHost: u.includes('//127') ? '127.0.0.1' : 'docs.example', maxBytes: 1000 });
      t.ok('production fetcher blocks ' + u.slice(0, 40) + ' without connecting', r.status === 'blocked' && s.seen.length === 0);
    }
    const wrongHost = await f.get(s.base + '/x', { allowedHost: 'docs.example', maxBytes: 1000 });
    t.ok('a URL outside the approved host is blocked before any connection', wrongHost.code === 'BLOCKED_HOST' && s.seen.length === 0);
    // DNS: a private answer is refused; a rebinding resolver cannot redirect the connection after the vetting
    let calls = 0;
    const rebinding = createFetcher({ testMode: true, allowLoopback: true, resolver: async () => (++calls === 1 ? [{ address: '127.0.0.1', family: 4 }] : [{ address: '10.0.0.5', family: 4 }]) });
    const rb = await rebinding.get(s.base + '/x', { allowedHost: host, maxBytes: 1000, contentTypes: ['text/html'] });
    t.ok('DNS rebinding: the connection used the address vetted ONCE (the resolver is asked once per hop; a second, different answer is never used)', rb.status === 'fetched' && calls === 1 && s.seen.length === 1);
    const priv = createFetcher({ testMode: false, resolver: async () => [{ address: '10.0.0.5', family: 4 }] });
    t.equal('a public-looking name that resolves to a private address is blocked', (await priv.get('https://docs.example-site.org/x', { allowedHost: 'docs.example-site.org', maxBytes: 1000 })).code, 'BLOCKED_ADDRESS');
    const nat = createFetcher({ testMode: false, resolver: async () => [{ address: '64:ff9b::a00:1', family: 6 }] });
    t.equal('...including the NAT64 form (a bypass of the older helper)', (await nat.get('https://docs.example-site.org/x', { allowedHost: 'docs.example-site.org', maxBytes: 1000 })).code, 'BLOCKED_ADDRESS');
    await s.close();
  }

  /* ---------- a real TLS handshake ---------- */
  const dir = tmp('sale-tls-'); try {
    const cert = selfSigned(dir);
    if (!cert) t.ok('(openssl is unavailable here: the TLS checks were not run)', true);
    else {
      const s = await S({ '/': { body: 'over tls' } }, { tls: cert });
      const toLoopback = async () => [{ address: '127.0.0.1', family: 4 }];
      const trusting = createFetcher({ testMode: true, allowLoopback: true, tls: { ca: cert.cert }, resolver: toLoopback });
      const ok = await trusting.get('https://localhost:' + s.port + '/', { allowedHost: 'localhost', maxBytes: 1000 });
      t.ok('https works when the certificate chains to the supplied CA and the name matches (servername = the vetted host)', ok.status === 'fetched' && ok.body.toString() === 'over tls');
      const untrusting = createFetcher({ testMode: true, allowLoopback: true, resolver: toLoopback });
      t.equal('an untrusted certificate is REFUSED by default (no rejectUnauthorized override in normal use)', (await untrusting.get('https://localhost:' + s.port + '/', { allowedHost: 'localhost', maxBytes: 1000, timeoutMs: 3000 })).status, 'error');
      const wrongName = await trusting.get('https://127.0.0.1:' + s.port + '/', { allowedHost: '127.0.0.1', maxBytes: 1000 });
      t.ok('the certificate here also names 127.0.0.1, so that works; a name NOT in the certificate does not', wrongName.status === 'fetched' && (await trusting.get('https://wrong-name.example-site.org:' + s.port + '/', { allowedHost: 'wrong-name.example-site.org', maxBytes: 1000, timeoutMs: 3000 })).status === 'error');
      await s.close();
    }
  } finally { rm(dir); }
};

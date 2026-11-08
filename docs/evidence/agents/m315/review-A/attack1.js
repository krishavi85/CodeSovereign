'use strict';
const R = 'C:/RecoveredProjects/CodeSovereign-mind-m315';
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), crypto = require('crypto');
const mind = require(R + '/agents/sovereignmind');
const { createRuntime } = require(R + '/agents/shared/runtime');
const { createOllamaProvider } = require(R + '/agents/shared/ollama');
const { startFakeOllama } = require(R + '/agents/shared/fake-ollama');
const signed = require(R + '/agents/shared/signed-request');
const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const out = (...a) => console.log(...a);
const PRES = { id: 'p', key: 'p'.repeat(40) };

function raw(port, text) { return new Promise((res) => { const s = net.connect(port, '127.0.0.1', () => s.write(text)); let b = ''; s.on('data', (d) => b += d); s.on('close', () => res(b)); s.setTimeout(1500, () => { s.destroy(); }); s.on('error', () => res(b)); }); }
const status = (r) => { const m = /^HTTP\/1.1 (\d+)/.exec(r); const b = /\r\n\r\n([\s\S]*)$/.exec(r); return (m ? m[1] : 'noresp') + (b ? ' ' + b[1].replace(/\s+/g, ' ').slice(0, 90) : ''); };

(async () => {
  const fake = await startFakeOllama({ model: 'fake:1b' });
  const provider = createOllamaProvider({ baseUrl: fake.url, model: 'fake:1b', toolCallMode: 'native', retries: 0, idleMs: 3000, firstTokenMs: 3000, timeoutMs: 15000 });
  const home = tmp('rv-home-'), ws = tmp('rv-ws-');
  fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [], askTimeoutMs: 120000 }));
  const rt = await createRuntime(mind, { home, provider, config: { port: 0, numCtx: 8192, capabilities: false, presenters: [PRES], authz: { version: 1, user: 'owner', agents: ['sovereignmind'], sandbox: { effects: ['file'] }, workspace: { roots: [ws], hosts: [] }, grants: [] }, memory: { embedder: { type: 'hashing' } }, channels: [{ id: 'relay', token: 'r'.repeat(24), origin: 'relayed' }, { id: 'owner', token: 'c'.repeat(24), origin: 'relayed' }, { id: 'approver', token: 'd'.repeat(24), origin: 'relayed' }] } });
  await rt.start();
  const port = rt.api.port, url = 'http://127.0.0.1:' + port, S = rt.approverSecret, AUD = 'sovereignmind';
  const sreq = async (method, p, body, hd) => { const rb = body ? JSON.stringify(body) : ''; const h = hd || signed.sign({ secret: S, audience: AUD, method, path: p, body: rb }); const r = await fetch(url + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, h), body: rb || undefined }); return { s: r.status, t: (await r.text()).slice(0, 100) }; };

  out('--- 1. routes of the real Mind runtime with a VALID approver signature (expect 200 only for the two approval routes)');
  const routeList = [['GET', '/health'], ['GET', '/v1/config'], ['GET', '/v1/sessions'], ['POST', '/v1/sessions'], ['POST', '/v1/sessions/s-x/messages'], ['GET', '/v1/audit'], ['GET', '/v1/tools'], ['GET', '/v1/capabilities'], ['GET', '/v1/authz'], ['POST', '/v1/files/reconcile'], ['GET', '/v1/memory'], ['POST', '/v1/memory'], ['GET', '/v1/skills'], ['POST', '/v1/shutdown'], ['GET', '/v1/approvals'], ['POST', '/v1/approvals/ap-zzz'], ['GET', '/livez']];
  for (const [m, p] of routeList) { const b = m === 'POST' ? { decision: 'deny', text: 'x' } : null; const r = await sreq(m, p, b); out(m.padEnd(5), p.padEnd(28), r.s, r.t.replace(/\s+/g, ' ')); }
  out('declared approver:true flags in source:');
  out(require('child_process').execSync('git -C ' + R + ' grep -n -o "path: .[^,]*, owner: true, approver: true" -- agents').toString());

  out('--- 2. scoped channel tokens whose ids are "owner"/"approver" on approvals');
  for (const tok of ['c'.repeat(24), 'd'.repeat(24), 'r'.repeat(24)]) { const r = await fetch(url + '/v1/approvals', { headers: { authorization: 'Bearer ' + tok } }); out('channel bearer', tok[0], r.status); }
  const r2 = await fetch(url + '/v1/approvals', { headers: { authorization: 'Bearer ' + rt.token } }); out('general api token on /v1/approvals', r2.status);

  out('--- 3. header / canonicalisation games (raw sockets)');
  const good = (p, body) => signed.sign({ secret: S, audience: AUD, method: body === undefined ? 'GET' : 'POST', path: p, body: body || '' });
  const H = (o) => Object.entries(o).map(([k, v]) => k + ': ' + v + '\r\n').join('');
  const base = (hdrs, p) => 'GET ' + (p || '/v1/approvals') + ' HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nConnection: close\r\n' + hdrs + '\r\n';
  out('control valid                  ', status(await raw(port, base(H(good('/v1/approvals'))))));
  let h = good('/v1/approvals'); out('dup mac header (same value x2)', status(await raw(port, base(H(h) + 'x-approver-mac: ' + h['x-approver-mac'] + '\r\n'))));
  h = good('/v1/approvals'); out('dup ts header                  ', status(await raw(port, base(H(h) + 'x-approver-ts: ' + h['x-approver-ts'] + '\r\n'))));
  h = good('/v1/approvals'); out('mac uppercase hex               ', status(await raw(port, base(H(Object.assign({}, h, { 'x-approver-mac': h['x-approver-mac'].toUpperCase() }))))));
  const abs = 'http://127.0.0.1:' + port + '/v1/approvals';
  h = good('/v1/approvals'); out('absolute-form, sig over path only ', status(await raw(port, 'GET ' + abs + ' HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nConnection: close\r\n' + H(h) + '\r\n')));
  h = good(abs); out('absolute-form, sig over abs url  ', status(await raw(port, 'GET ' + abs + ' HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nConnection: close\r\n' + H(h) + '\r\n')));
  for (const p of ['/v1/approvals?', '/v1/approvals?x=1', '/v1/./approvals', '/v1//approvals', '/v1/approvals/', '/v1/%61pprovals', '/V1/approvals']) { const hh = good(p); out('signed raw path', p.padEnd(20), status(await raw(port, base(H(hh), p)))); }
  h = good('/v1/approvals'); out('Origin header + valid sig       ', status(await raw(port, base(H(h) + 'Origin: http://evil\r\n'))));
  h = good('/v1/approvals'); out('Host evil + valid sig           ', status(await raw(port, 'GET /v1/approvals HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n' + H(h) + '\r\n')));
  h = good('/v1/approvals'); out('GET with body, sig over empty   ', status(await raw(port, 'GET /v1/approvals HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nConnection: close\r\ncontent-length: 2\r\n' + H(h) + '\r\n{}')));
  const bodyObj = JSON.stringify({ decision: 'deny' }); const hp = good('/v1/approvals/ap-nope', bodyObj);
  out('POST chunked valid               ', status(await raw(port, 'POST /v1/approvals/ap-nope HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nConnection: close\r\ntransfer-encoding: chunked\r\n' + H(hp) + '\r\n' + bodyObj.length.toString(16) + '\r\n' + bodyObj + '\r\n0\r\n\r\n')));
  const dk = '{"decision":"allow","decision":"deny"}'; const hd2 = good('/v1/approvals/ap-nope', dk); out('dup JSON key (sig over raw)     ', status(await raw(port, 'POST /v1/approvals/ap-nope HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nConnection: close\r\ncontent-length: ' + dk.length + '\r\n' + H(hd2) + '\r\n' + dk)));
  const bad = '{nope'; const hb = good('/v1/approvals/ap-nope', bad); const rb = await raw(port, 'POST /v1/approvals/ap-nope HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nConnection: close\r\ncontent-length: ' + bad.length + '\r\n' + H(hb) + '\r\n' + bad); out('invalid JSON + valid sig         ', status(rb), '| rmac present:', /x-approver-rmac/i.test(rb));
  out('livez with junk approver mac     ', status(await raw(port, 'GET /livez HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nConnection: close\r\nx-approver-mac: zz\r\n\r\n')));
  out('junk approver mac + owner bearer on /v1/approvals', status(await raw(port, 'GET /v1/approvals HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nConnection: close\r\nx-approver-mac: zz\r\nAuthorization: Bearer ' + rt.ownerToken + '\r\n\r\n')));
  out('owner bearer alone on /v1/approvals (sanity)', status(await raw(port, 'GET /v1/approvals HTTP/1.1\r\nHost: 127.0.0.1:' + port + '\r\nConnection: close\r\nAuthorization: Bearer ' + rt.ownerToken + '\r\n\r\n')));

  out('--- 4. nonce-table exhaustion by an UNauthenticated party (well-formed headers, wrong MAC)');
  let t0 = Date.now(); let bads = [];
  for (let i = 0; i < 6000; i++) { bads.push(fetch(url + '/v1/approvals', { headers: { 'x-approver-ts': String(Date.now()), 'x-approver-nonce': crypto.randomBytes(16).toString('hex'), 'x-approver-mac': crypto.randomBytes(32).toString('hex') } }).then((r) => r.status).catch(() => 0)); if (i % 500 === 499) { await Promise.all(bads); bads = []; } }
  await Promise.all(bads); out('6000 bad-MAC requests took', Date.now() - t0, 'ms; then valid request:', (await sreq('GET', '/v1/approvals')).s);
  out('--- 4b. flood of VALID signed requests (needs the secret): table cap 4096');
  const codes = []; for (let i = 0; i < 4200; i += 100) { const b = []; for (let j = 0; j < 100; j++) b.push(sreq("GET", "/v1/approvals").then((r) => r.s).catch((e) => "ERR")); codes.push(...await Promise.all(b)); }
  out('statuses', JSON.stringify(codes.reduce((a, c) => (a[c] = (a[c] || 0) + 1, a), {})), '| next legit request:', (await sreq('GET', '/v1/approvals')).s);

  out('--- 5. approver channel on the messages route');
  const sid = rt.store.createSession('t').id; out(JSON.stringify(await sreq('POST', '/v1/sessions/' + sid + '/messages', { text: 'hi', origin: 'direct' })));

  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });

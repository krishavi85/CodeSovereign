'use strict';
const http = require('http');
const crypto = require('crypto');
const D = require('./approval-display');
const signed = require('../shared/signed-request');

/* M3.13 phase 2: the local approval panel.
 *
 * A small web page, served on loopback by its own process, through which the owner approves or denies privileged operations. It is a separate process from the
 * agent on purpose: it holds the owner credential and the registered presenter key, the page the browser receives never does, and the agent only ever sees the
 * decision the panel sends over the normal HTTP API (POST /v1/approvals/:id with the owner token and an attestation).
 *
 * What it guarantees (and what it does not):
 *   - It shows what the agent's queue holds for the request, after re-deriving the display from the binding with approval-display.presentApproval. It never shows
 *     text the model wrote about the operation; every field comes from the bound record and the complete serialized arguments.
 *   - A request whose content is shortened, changed, stale, expired, of the wrong identity, or too large to show in full is listed as BLOCKED with the reasons, and
 *     the panel refuses to send an approval for it even if the page is tampered with (the check is repeated on the server side at decision time).
 *   - The approval carries the hash of exactly the text that was on screen; if the request changed between display and click (hash differs), it is refused.
 *   - Browser safety: loopback only, Host header must be the panel's own, a cross-site or foreign-Origin request is refused, every call needs a per-run secret token that
 *     is embedded in the page, the page builds its DOM with textContent only (no HTML from the request is ever interpreted), and a strict content-security-policy is sent.
 * It does NOT prove a human read the text, it is not a hardened production UI, it has had no usability or accessibility review, and the owner token and presenter key
 * live in files the same OS user can read (no OS isolation). */

const MAX_BODY = 8 * 1024;

function consequences(display) {
  const t = display.targets.length ? display.targets.join(', ') : '(no target listed)';
  return [
    'Approving lets agent "' + display.agent + '" perform "' + display.operation + '" using tool "' + display.tool + '" on: ' + t + '.',
    'It happens once, with exactly the arguments shown below; a changed request needs a new approval.',
    'The approval expires at ' + new Date(display.expiresAt).toISOString() + ' and cannot be reused.',
    'Denying changes nothing.'
  ];
}

function present(entry, presenter, now) {
  const p = D.presentApproval(entry, { presenter, now });
  const info = entry && entry.info, b = info && info.binding;
  const item = { id: entry && entry.id, ok: p.ok, problems: p.problems.slice() };
  if (info && info.fullArgs && String(info.fullArgs).length > D.MAX_PRESENT) { item.ok = false; item.problems.push('the arguments are too large to be shown in full (' + String(info.fullArgs).length + ' > ' + D.MAX_PRESENT + ' characters)'); }
  if (item.ok) {
    const d = info.display;
    item.fields = { operation: d.operation, tool: d.tool, agent: d.agent, user: d.user, route: d.route, session: d.session, run: d.run, targets: d.targets, argsHash: d.argsHash, expiresAt: d.expiresAt, request: d.request };
    item.consequences = consequences(d);
    item.text = p.text; item.textHash = D.sha(p.text); item.bind = info.bind;
    // a batch: list every destination with the size and sha256 of ITS content, derived from the bound arguments (the targets are the tool's resources, in the same order as the files)
    if (d.tool === 'write_workspace_files') {
      try {
        const fl = JSON.parse(d.details).files;
        if (!Array.isArray(fl) || fl.length !== d.targets.length) throw new Error('count');
        item.files = fl.map((f, i) => ({ target: f.target, destination: d.targets[i], bytes: Buffer.byteLength(String(f.content), 'utf8'), sha256: D.sha(f.content) }));
        item.consequences[0] = 'Approving lets agent "' + d.agent + '" create ' + fl.length + ' new files, listed below, in one step. This one approval covers exactly this list.';
        item.consequences.splice(2, 0, 'If it stops part-way, files already created stay; the agent is told exactly which were and were not written. Nothing is rolled back.');
      } catch (_) {
        item.ok = false; item.problems.push('the batch could not be listed file by file from the bound arguments');
        delete item.text; delete item.bind; delete item.textHash; delete item.consequences; delete item.fields;
      }
    }
  } else if (b) item.fields = { request: b.requestId, expiresAt: b.expiresAt };
  return { item, attest: item.ok ? p.attest : null };
}

const PAGE = (nonce) => '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Approval panel</title><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<style nonce="' + nonce + '">body{font:15px system-ui,sans-serif;margin:0;background:#16181c;color:#e8e8e8}header{padding:14px 20px;background:#1f2228;border-bottom:1px solid #333}h1{font-size:18px;margin:0}main{padding:16px 20px;max-width:920px}' +
  '.note{color:#aab;font-size:13px;margin:4px 0 0}.card{border:1px solid #3a3f48;border-radius:8px;margin:14px 0;padding:14px;background:#1b1e23}.card.blocked{border-color:#a33}.bad{color:#ff8a8a}.ok{color:#8fd694}' +
  'dl{display:grid;grid-template-columns:140px 1fr;gap:4px 12px;margin:10px 0}dt{color:#9aa}dd{margin:0;word-break:break-all}pre{background:#0f1114;padding:10px;border-radius:6px;overflow:auto;max-height:340px;white-space:pre-wrap;word-break:break-all}' +
  'button{font:inherit;padding:8px 16px;border-radius:6px;border:1px solid #556;background:#2a2f38;color:#eee;cursor:pointer;margin-right:8px}button.go{background:#245a30;border-color:#3b8a4b}button:disabled{opacity:.4;cursor:not-allowed}ul{margin:6px 0 10px 18px}</style></head><body>' +
  '<header><h1>Approval panel</h1><p class="note">Local, first-party prototype. It shows exactly what the agent\'s record binds; it does not prove you read it and is not a hardened production interface.</p></header>' +
  '<main id="m"><p id="empty" class="note">Loading…</p></main>' +
  '<script nonce="' + nonce + '">(function(){var CSRF=null;var main=document.getElementById("m");var shown={};' +
  'function h(tag,props,kids){var e=document.createElement(tag);if(props)for(var k in props){if(k==="text")e.textContent=props[k];else if(k==="cls")e.className=props[k];else e[k]=props[k];}(kids||[]).forEach(function(c){e.appendChild(c)});return e}' +
  'function call(method,path,body){return fetch(path,{method:method,headers:{"content-type":"application/json","x-panel-token":CSRF},body:body?JSON.stringify(body):undefined}).then(function(r){return r.json().then(function(j){return {status:r.status,body:j}})})}' +
  'function card(it){var c=h("div",{cls:"card"+(it.ok?"":" blocked")});c.appendChild(h("div",{text:"Request "+it.id,cls:it.ok?"ok":"bad"}));' +
  'if(!it.ok){c.appendChild(h("p",{cls:"bad",text:"BLOCKED: this request cannot be approved here."}));var ul=h("ul");it.problems.forEach(function(p){ul.appendChild(h("li",{text:p}))});c.appendChild(ul);c.appendChild(h("button",{text:"Deny",onclick:function(){decide(it,"deny")}}));return c}' +
  'var f=it.fields,dl=h("dl");[["Operation",f.operation+" ("+f.tool+")"],["Source agent",f.agent],["User",f.user],["Route",f.route],["Target",f.targets.join(", ")],["Session / run",f.session+" / "+f.run],["Content hash",f.argsHash],["Expires",new Date(f.expiresAt).toISOString()]].forEach(function(p){dl.appendChild(h("dt",{text:p[0]}));dl.appendChild(h("dd",{text:p[1]}))});c.appendChild(dl);if(it.files){c.appendChild(h("div",{text:"Files in this batch ("+it.files.length+"):"}));var fu=h("ul");it.files.forEach(function(x){fu.appendChild(h("li",{text:x.target+" -> "+x.destination+"  ("+x.bytes+" bytes, sha256 "+x.sha256+")"}))});c.appendChild(fu)}' +
  'c.appendChild(h("div",{text:"If you approve:"}));var ul2=h("ul");it.consequences.forEach(function(p){ul2.appendChild(h("li",{text:p}))});c.appendChild(ul2);c.appendChild(h("div",{text:"Exact request, in full:"}));c.appendChild(h("pre",{text:it.text}));' +
  'var st=h("p",{cls:"note"});var yes=h("button",{text:"Approve this exact request",cls:"go",onclick:function(){yes.disabled=true;decide(it,"allow",st)}});var no=h("button",{text:"Deny",onclick:function(){decide(it,"deny",st)}});c.appendChild(yes);c.appendChild(no);c.appendChild(st);' +
  'var left=f.expiresAt-Date.now();if(left<=0){yes.disabled=true;st.textContent="Expired."}return c}' +
  'function decide(it,d,st){call("POST","/api/decide",{id:it.id,decision:d,bind:it.bind||null,textHash:it.textHash||null}).then(function(r){if(st)st.textContent=r.body.decided?(d==="allow"?"Approved.":"Denied."):("Refused: "+(r.body.reason||r.body.error||r.status));refresh()})}' +
  'function refresh(){call("GET","/api/pending").then(function(r){var items=(r.body&&r.body.items)||[];var sig=JSON.stringify(items.map(function(i){return [i.id,i.ok,i.textHash,i.bind]}));if(shown.sig===sig)return;shown.sig=sig;main.textContent="";if(!items.length)main.appendChild(h("p",{id:"empty",cls:"note",text:"No approvals are waiting."}));items.forEach(function(i){main.appendChild(card(i))})})}' +
  'function start(){var k=(location.hash||"").slice(1);try{history.replaceState(null,"",location.pathname)}catch(e){}if(!k){main.textContent="Open the launch link that was printed when the panel was started.";return}fetch("/api/session",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({launch:k})}).then(function(r){return r.json().then(function(j){return {status:r.status,body:j}})}).then(function(r){if(r.status!==200||!r.body.token){main.textContent="The launch link was refused. Start the panel again and use the new link.";return}CSRF=r.body.token;refresh();setInterval(refresh,1500)})}start()})();</script></body></html>';

/* opts: { agentUrl, approverSecret, audience (the agent's name), presenter: {id,key}, port (0 = any), clock } -> { port, url, token, close() }
 * M3.15: the panel no longer holds the owner token. It holds a narrow approver secret that is never sent: every request to the agent carries a MAC over exactly that request, and every
 * answer must carry the agent's MAC over the answer (shared/signed-request.js). An endpoint that merely listens on the agent's port cannot produce one; the panel then shows and decides nothing. */
async function startPanel(opts) {
  const agentUrl = String(opts.agentUrl).replace(/\/$/, ''), clock = opts.clock || Date.now;
  if (!opts.presenter || typeof opts.presenter.key !== 'string' || opts.presenter.key.length < 32) throw new Error('a registered presenter (id and a key of at least 32 characters) is required');
  if (opts.ownerToken !== undefined) throw new Error('the panel does not accept the owner token any more; it takes the narrow approverSecret');
  if (typeof opts.approverSecret !== 'string' || opts.approverSecret.length < 32) throw new Error('the approver secret (at least 32 characters) is required');
  if (typeof opts.audience !== 'string' || !opts.audience) throw new Error('the name of the agent this panel serves (audience) is required');
  const csrf = crypto.randomBytes(24).toString('hex');
  // M3.15 follow-up: the launch secret is ONE-TIME. The first successful exchange spends it; a second use (a reload, a replayed link, a process that saw the address) is refused. newLaunch() issues a fresh one.
  // bound to THIS panel instance (the prefix) and short-lived (launchTtlMs, default 5 minutes): a link from an earlier run of the panel, or one that sat unused, is refused with its own message
  const instance = crypto.randomBytes(6).toString('hex'), launchTtl = opts.launchTtlMs > 0 ? opts.launchTtlMs : 300000;
  let launchExpires = clock() + launchTtl;
  const mintLaunch = () => { launchExpires = clock() + launchTtl; return instance + '.' + crypto.randomBytes(24).toString('hex'); };
  let launch = mintLaunch(); // printed to the person who starts the panel, carried in the URL fragment; a process that merely connects to the port does not have it
  let sessionFails = [];
  // M3.15 follow-up: every /api/ call is rate limited, so a holder of the page token cannot fill the agent's replay table (each call makes 1-2 signed requests) and stall approvals
  const rate = { stamps: [], limit: opts.rateLimitPerMin > 0 ? opts.rateLimitPerMin : 120 };
  const rateOk = (t) => { rate.stamps = rate.stamps.filter((x) => t - x < 60000); if (rate.stamps.length >= rate.limit) return false; rate.stamps.push(t); return true; };
  let boundPort = 0;
  const agent = async (method, p, body) => {
    const raw = body ? JSON.stringify(body) : '';
    const hd = signed.sign({ secret: opts.approverSecret, audience: opts.audience, method, path: p, body: raw });
    const r = await fetch(agentUrl + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, hd), body: raw || undefined, signal: AbortSignal.timeout(10000) });
    const text = await r.text();
    if (!signed.verifyResponse({ secret: opts.approverSecret, audience: opts.audience, nonce: hd['x-approver-nonce'], status: r.status, body: text, mac: r.headers.get('x-approver-rmac') })) throw Object.assign(new Error('the endpoint on the agent port did not prove it is the agent; nothing was shown or decided'), { unverified: true });
    let parsed = {}; try { parsed = text ? JSON.parse(text) : {}; } catch (_) { /* not JSON */ }
    return { status: r.status, body: parsed };
  };
  const hostOk = (h) => h === '127.0.0.1:' + boundPort || h === 'localhost:' + boundPort;
  const send = (res, status, body, type, extra) => { const b = typeof body === 'string' ? body : JSON.stringify(body); res.writeHead(status, Object.assign({ 'content-type': type || 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin' }, extra || {})); res.end(b); };
  const readBody = (req) => new Promise((resolve, reject) => { let n = 0; const ch = []; req.on('data', (d) => { n += d.length; if (n > MAX_BODY) { reject(new Error('too large')); req.destroy(); } else ch.push(d); }); req.on('end', () => { try { resolve(ch.length ? JSON.parse(Buffer.concat(ch).toString('utf8')) : {}); } catch (e) { reject(e); } }); req.on('error', reject); });

  const server = http.createServer(async (req, res) => {
    try {
      if (!hostOk(req.headers.host)) return send(res, 403, { error: 'wrong host' });
      const site = req.headers['sec-fetch-site'];
      if (site && site !== 'same-origin' && site !== 'none') return send(res, 403, { error: 'cross-site request refused' });
      if (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host) return send(res, 403, { error: 'foreign origin refused' });
      const url = new URL(req.url, 'http://x');
      if (req.method === 'GET' && url.pathname === '/') {
        const nonce = crypto.randomBytes(12).toString('base64');
        return send(res, 200, PAGE(nonce), 'text/html; charset=utf-8', { 'content-security-policy': "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
      }
      if (!url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });
      if (!rateOk(clock())) return send(res, 429, { error: 'too many requests; wait a moment' }, null, { 'retry-after': '10' });
      if (req.method === 'POST' && url.pathname === '/api/session') {
        const t = clock(); sessionFails = sessionFails.filter((x) => t - x < 60000);
        if (sessionFails.length >= 10) return send(res, 429, { error: 'too many attempts; wait a minute' });
        const b = await readBody(req); const g = Buffer.from(String(b && b.launch || '')), w = Buffer.from(launch || '');
        if (launch && clock() > launchExpires) { launch = null; sessionFails.push(t); return send(res, 401, { error: 'launch link expired; start the panel again for a new one' }); }
        if (!launch || g.length !== w.length || !crypto.timingSafeEqual(g, w)) { sessionFails.push(t); return send(res, 401, { error: launch ? 'launch link refused' : 'launch link refused or already used; start the panel again for a new one' }); }
        launch = null; // spent
        return send(res, 200, { token: csrf });
      }
      const given = Buffer.from(String(req.headers['x-panel-token'] || '')), want = Buffer.from(csrf);
      if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return send(res, 401, { error: 'missing or wrong panel token' });
      if (req.method === 'GET' && url.pathname === '/api/pending') {
        const r = await agent('GET', '/v1/approvals');
        if (r.status !== 200) return send(res, 502, { error: 'the agent did not list approvals (' + r.status + ')' });
        const now = clock();
        return send(res, 200, { items: (r.body.pending || []).map((e) => present(e, opts.presenter, now).item) });
      }
      if (req.method === 'POST' && url.pathname === '/api/decide') {
        const b = await readBody(req);
        if (typeof b.id !== 'string' || (b.decision !== 'allow' && b.decision !== 'deny')) return send(res, 400, { error: 'id and decision (allow or deny) are required' });
        // always re-read the request from the agent now: what is decided is what the agent holds at this moment, checked again here, not what the page remembers
        const list = await agent('GET', '/v1/approvals');
        const entry = list.status === 200 && (list.body.pending || []).find((e) => e.id === b.id);
        if (!entry) return send(res, 409, { decided: false, reason: 'that request is no longer pending' });
        if (b.decision === 'deny') {
          const r = await agent('POST', '/v1/approvals/' + encodeURIComponent(b.id), { decision: 'deny', bind: entry.info && typeof entry.info.bind === 'string' ? entry.info.bind : undefined });
          return send(res, 200, r.body);
        }
        const p = present(entry, opts.presenter, clock());
        if (!p.item.ok) return send(res, 409, { decided: false, reason: 'blocked: ' + p.item.problems.join('; ') });
        if (typeof b.bind !== 'string' || b.bind !== p.item.bind) return send(res, 409, { decided: false, reason: 'the request changed after it was shown; review it again' });
        if (typeof b.textHash !== 'string' || b.textHash !== p.item.textHash) return send(res, 409, { decided: false, reason: 'what is on screen is not what the agent now holds; review it again' });
        const r = await agent('POST', '/v1/approvals/' + encodeURIComponent(b.id), { decision: 'allow', bind: p.item.bind, attest: p.attest });
        return send(res, 200, r.body);
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) { return send(res, e && e.unverified ? 502 : 400, { error: String(e && e.message || e).slice(0, 160), unverified: e && e.unverified === true ? true : undefined }); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(opts.port || 0, '127.0.0.1', resolve); });
  boundPort = server.address().port;
  return { port: boundPort, url: 'http://127.0.0.1:' + boundPort + '/', launchUrl: 'http://127.0.0.1:' + boundPort + '/#' + launch, newLaunch: () => { launch = mintLaunch(); return 'http://127.0.0.1:' + boundPort + '/#' + launch; }, token: csrf, close: () => new Promise((r) => server.close(() => r())) };
}

module.exports = { startPanel, present, consequences };

'use strict';
/* In-app approvals and receipts, end to end with REAL processes: the real SovereignMind agent, and the real approval panel started by the manager (its own process).
 * The "browser" is this test acting as the panel's page (redeem the one-time launch link, list, decide), because the isolated Electron window cannot be driven from here.
 * The model is a scripted mock (not evidence of live-model behavior). Application level only: the agent, panel and test run as one Windows user; this is not OS isolation. */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { createManager } = require('../electron/lib/sovereign-manager');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const fwd = (p) => p.replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

function scripted() {
  const queue = [];
  const srv = http.createServer((req, res) => {
    const send = (s, j) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (req.url === '/api/version') return send(200, { version: '0.0.0-fake' });
    if (req.url === '/api/ps') return send(200, { models: [] });
    if (req.url === '/api/tags') return send(200, { models: [{ name: 'fake:1b', digest: 'sha256:fake' }] });
    if (req.url === '/api/show') return send(200, { model_info: { 'fake.context_length': 4096 }, capabilities: ['tools'], details: { family: 'fake', parameter_size: '1B', quantization_level: 'Q0' } });
    if (req.url !== '/api/chat') return send(404, { error: 'nope' });
    req.on('data', () => {}); req.on('end', () => {
      const next = queue.length ? queue.shift() : 'ok';
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const msg = typeof next === 'string' ? { role: 'assistant', content: next } : { role: 'assistant', content: '', tool_calls: [{ function: { name: next.tool, arguments: next.args } }] };
      res.write(JSON.stringify({ model: 'fake:1b', message: msg, done: false }) + '\n');
      res.end(JSON.stringify({ model: 'fake:1b', message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 10, eval_count: 5, total_duration: 1e6, load_duration: 0 }) + '\n');
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: 'http://127.0.0.1:' + srv.address().port, queue, close: () => new Promise((r) => { srv.close(() => r()); srv.closeAllConnections && srv.closeAllConnections(); }) })));
}

module.exports = async function (t) {
  const model = await scripted();
  const cleanup = [];
  let mgr = null;
  try {
    const base = tmp('sovappr-'), ws = tmp('sovappr-ws-'); cleanup.push(base, ws); fs.mkdirSync(path.join(ws, 'notes'));
    const mindHome = path.join(base, 'sovereignmind'); fs.mkdirSync(mindHome, { recursive: true });
    const authz = { version: 1, user: 'owner', agents: ['sovereignmind'], sandbox: { effects: ['file'] }, workspace: { roots: [ws], hosts: [] }, grants: [{ id: 'many', tool: 'write_workspace_files', effect: 'file', resources: ['file:' + fwd(ws) + '/*'], approval: 'required' }] };
    fs.writeFileSync(path.join(mindHome, 'config.json'), JSON.stringify({ model: 'fake:1b', ollamaUrl: model.url, numCtx: 8192, capabilities: false, authz, memory: { embedder: { type: 'hashing' } }, fileWrite: { enabled: true, workspace: ws, maxBytes: 4096, targetMode: 'ids', allowBatch: true } }));
    let on = true;
    const port = await freePort();
    mgr = createManager({ baseHome: base, agentsDir: path.join(__dirname, '..', 'agents'), enabled: () => on, ports: { sovereignmind: port }, timeoutMs: 40000 });

    /* ---- set-up ---- */
    await mgr.start('sovereignmind');
    t.ok('approvals: before set-up no presenter is registered and opening the panel is refused', (await mgr.approvals('sovereignmind')).presenter === false && await mgr.openApprovals('sovereignmind').then(() => false, (e) => /not set up/.test(e.message)));
    const en = await mgr.enableApprovals('sovereignmind');
    const pj = JSON.parse(fs.readFileSync(path.join(mindHome, 'presenters.json'), 'utf8'));
    t.ok('approvals: set-up registers a presenter key (64 hex characters) in the agent\'s own folder and restarts the agent', en.presenter === true && pj.length === 1 && /^[a-f0-9]{64}$/.test(pj[0].key) && (await mgr.status('sovereignmind')).state === 'running');
    t.ok('approvals: the presenter key is never returned to the caller', !JSON.stringify([en, await mgr.approvals('sovereignmind')]).includes(pj[0].key));

    /* ---- helper: act as the panel's page ---- */
    const page = async (url) => {
      const u = new URL(url), origin = u.origin, launch = u.hash.slice(1);
      const call = (method, p, body, tok) => fetch(origin + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, tok ? { 'x-panel-token': tok } : {}), body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
      const s = await call('POST', '/api/session', { launch });
      return { origin, launch, call, session: s, tok: s.body && s.body.token };
    };
    const pending = async (n) => { for (let i = 0; i < 150; i++) { const a = await mgr.approvals('sovereignmind'); if (a.pending.length >= n) return a; await sleep(100); } return mgr.approvals('sovereignmind'); };
    const chat = async (title, text) => { const s = await mgr.createSession('sovereignmind', title); return { s, text }; };

    /* ---- 1. authorized write ---- */
    {
      const { s } = await chat('authorized');
      model.queue.push({ tool: 'write_workspace_files', args: { files: [{ target: 'T1', content: 'alpha content' }, { target: 'T2', content: 'beta content' }] } }, 'Done. I created notes/a.txt and notes/b.txt.');
      const sent = mgr.send('sovereignmind', s.id, 'Create notes/a.txt and notes/b.txt');
      const a = await pending(1);
      t.ok('approvals: a privileged request shows up as a pending approval (summary only: id, tool, operation) while the model run waits', a.pending.length === 1 && a.pending[0].tool === 'write_workspace_files' && /^[\w-]+$/.test(a.pending[0].id) && !fs.existsSync(path.join(ws, 'notes', 'a.txt')));
      const { url } = await mgr.openApprovals('sovereignmind');
      t.ok('approvals: the manager starts the panel as a separate process on loopback and returns a one-time launch link (for the main process only)', /^http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]{12}\.[a-f0-9]{48}$/.test(url));
      const pg = await page(url);
      t.ok('approvals: the launch link opens a panel session once; a replay of the same link is refused', pg.session.status === 200 && typeof pg.tok === 'string' && (await pg.call('POST', '/api/session', { launch: pg.launch })).status === 401);
      const list = await pg.call('GET', '/api/pending', null, pg.tok);
      const item = list.body.items[0];
      t.ok('approvals: the panel shows the exact request (both targets, bound), not text from the model', list.status === 200 && item.ok === true && JSON.stringify(item).includes('a.txt') && JSON.stringify(item).includes('b.txt') && typeof item.bind === 'string' && typeof item.textHash === 'string');
      const tamper = await pg.call('POST', '/api/decide', { id: item.id, decision: 'allow', bind: item.bind, textHash: '0'.repeat(64) }, pg.tok);
      t.ok('approvals: an approval whose shown-text hash does not match what the agent holds is refused, and nothing is written', tamper.status === 409 && !fs.existsSync(path.join(ws, 'notes', 'a.txt')));
      const noTok = await pg.call('POST', '/api/decide', { id: item.id, decision: 'allow', bind: item.bind, textHash: item.textHash });
      t.ok('approvals: a decision without the panel token is refused', noTok.status === 401);
      const ok = await pg.call('POST', '/api/decide', { id: item.id, decision: 'allow', bind: item.bind, textHash: item.textHash }, pg.tok);
      const ans = await sent;
      t.ok('approvals: with the correct binding the approval is accepted and the run finishes', ok.status === 200 && ans.status === 'done');
      t.ok('approvals: both files exist with exactly the approved content', fs.readFileSync(path.join(ws, 'notes', 'a.txt'), 'utf8') === 'alpha content' && fs.readFileSync(path.join(ws, 'notes', 'b.txt'), 'utf8') === 'beta content');
      const rc = await mgr.receipts('sovereignmind', s.id);
      t.ok('receipts: the ledger shows one write with both files verified (from the application\'s record, listed apart from the model\'s words)', rc.length === 1 && rc[0].tool === 'write_workspace_files' && rc[0].files.length === 2 && rc[0].files.every((f) => f.state === 'verified'));
      t.ok('notes: a fully verified batch produces no runtime note, and the model\'s words are returned as modelText', ans.runtimeNotes.length === 0 && /Done\./.test(ans.modelText));
      t.ok('approvals: the approved request is no longer pending, and a second decision on it is refused (single use)', (await mgr.approvals('sovereignmind')).pending.length === 0 && (await pg.call('POST', '/api/decide', { id: item.id, decision: 'allow', bind: item.bind, textHash: item.textHash }, pg.tok)).status === 409);
      mgr.closeApprovals('sovereignmind'); await sleep(300);
      t.ok('approvals: closing the approval window ends the panel process (its port stops answering)', await fetch(pg.origin + '/', { signal: AbortSignal.timeout(1500) }).then(() => false, () => true));
    }

    /* ---- 2. denied, and the model claims success anyway ---- */
    {
      const { s } = await chat('denied');
      model.queue.push({ tool: 'write_workspace_files', args: { files: [{ target: 'T1', content: 'gamma' }] } }, 'I created notes/c.txt successfully.');
      const sent = mgr.send('sovereignmind', s.id, 'Create notes/c.txt');
      await pending(1);
      const pg = await page((await mgr.openApprovals('sovereignmind')).url);
      const item = (await pg.call('GET', '/api/pending', null, pg.tok)).body.items[0];
      const dn = await pg.call('POST', '/api/decide', { id: item.id, decision: 'deny' }, pg.tok);
      const ans = await sent;
      t.ok('denied: the owner\'s denial is accepted and nothing is written', dn.status === 200 && !fs.existsSync(path.join(ws, 'notes', 'c.txt')));
      t.ok('denied: the model\'s "created successfully" claim is flagged by a typed runtime note, shown apart from the model words', ans.modelText.includes('created notes/c.txt') && ans.runtimeNotes.length >= 1 && ans.runtimeNotes.every((n) => n.source === 'runtime'));
      const rc = await mgr.receipts('sovereignmind', s.id);
      t.ok('denied: the ledger records the refusal and no file as written', rc.length >= 1 && rc.every((r) => r.files.every((f) => f.state !== 'verified')));
      mgr.closeApprovals('sovereignmind');
    }

    /* ---- 3. what the page can and cannot learn ---- */
    const everything = JSON.stringify([await mgr.approvals('sovereignmind')]);
    t.ok('approvals: nothing the manager returns to the app page contains the approver secret, the owner token or a launch link', !everything.includes(fs.readFileSync(path.join(mindHome, 'approver-secret'), 'utf8').trim()) && !everything.includes(fs.readFileSync(path.join(mindHome, 'owner-token'), 'utf8').trim()) && !/#[a-f0-9]{12}\./.test(everything));
    on = false;
    t.ok('approvals: with the experimental switch off, approvals, set-up and the panel are refused', await mgr.approvals('sovereignmind').then(() => false, (e) => /turned off/.test(e.message)) && await mgr.openApprovals('sovereignmind').then(() => false, (e) => /turned off/.test(e.message)));
    on = true;

    /* ---- 4. wiring ---- */
    const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
    const blk = main.slice(main.indexOf("ipcMain.handle('sovereign:openApprovals'"), main.indexOf("ipcMain.handle('sovereign:cancel'"));
    t.ok('wiring: the approval window is sandboxed, has no preload and no node integration, uses a non-persistent partition, denies new windows and leaves-origin navigation, and denies permissions', /sandbox: true/.test(blk) && /nodeIntegration: false/.test(blk) && /contextIsolation: true/.test(blk) && !/preload/.test(blk) && /partition: 'sovereign-approvals'/.test(blk) && /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/.test(blk) && /will-navigate/.test(blk) && /setPermissionRequestHandler/.test(blk));
    t.ok('wiring: the launch link goes from the manager into the window and is not part of any value returned over IPC (the handler returns ok() with no data)', /return ok\(\);/.test(blk) && !/ok\(\{[^}]*url/.test(blk));
    t.ok('wiring: setting up approvals needs a native confirmation dialog in the main process', /dialog\.showMessageBox/.test(main.slice(main.indexOf("ipcMain.handle('sovereign:enableApprovals'"), main.indexOf("ipcMain.handle('sovereign:openApprovals'"))) && /response !== 0/.test(main));
  } finally {
    try { mgr && mgr.shutdown(); } catch (_) { /* */ }
    try { mgr && await mgr.stop('sovereignmind'); } catch (_) { /* */ }
    await model.close();
    await sleep(300);
    for (const d of cleanup) rm(d);
  }
};

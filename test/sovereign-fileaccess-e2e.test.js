'use strict';
/* SovereignMind write-folder settings, end to end with REAL processes: the real agent, the real approval panel (started by the manager), the manager's own enable/disable
 * code writing the agent's config. The "page" and "person" are this test (it redeems the panel's launch link and decides like the panel's page does); native dialogs belong to
 * the main process and are covered by the Electron acceptance run. The model is a scripted mock. Application-level controls only: everything runs as one Windows user. */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { createManager } = require('../electron/lib/sovereign-manager');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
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
  let mgr = null, mgr2 = null;
  try {
    const base = tmp('sovfa-'), parent = tmp('sovfa-parent-'); cleanup.push(base, parent);
    const ws = path.join(parent, 'sovereign-test-folder'); fs.mkdirSync(ws);
    const mindHome = path.join(base, 'sovereignmind'); fs.mkdirSync(mindHome, { recursive: true });
    fs.writeFileSync(path.join(mindHome, 'config.json'), JSON.stringify({ model: 'fake:1b', ollamaUrl: model.url, numCtx: 8192, capabilities: false, memory: { embedder: { type: 'hashing' } } }));
    const AGENTS = path.join(__dirname, '..', 'agents');
    const port = await freePort();
    const mk = () => createManager({ baseHome: base, agentsDir: AGENTS, enabled: () => true, ports: { sovereignmind: port }, timeoutMs: 40000 });
    mgr = mk();
    const cfg = () => JSON.parse(fs.readFileSync(path.join(mindHome, 'config.json'), 'utf8'));
    const page = async (url) => { const u = new URL(url), origin = u.origin; const call = (method, p, body, tok) => fetch(origin + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, tok ? { 'x-panel-token': tok } : {}), body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) })); const s = await call('POST', '/api/session', { launch: u.hash.slice(1) }); return { origin, call, tok: s.body && s.body.token }; };
    const pending = async (m, n) => { for (let i = 0; i < 150; i++) { const a = await m.approvals('sovereignmind'); if (a.pending.length >= n) return a; await sleep(100); } return m.approvals('sovereignmind'); };
    const panelItem = async (m) => { const pg = await page((await m.openApprovals('sovereignmind')).url); const items = (await pg.call('GET', '/api/pending', null, pg.tok)).body.items; return { pg, item: items[0], items }; };
    const ask = async (m, title, user, queue) => { const s = await m.createSession('sovereignmind', title); for (const q of queue) model.queue.push(q); return { s, sent: m.send('sovereignmind', s.id, user) }; };

    /* ---- 1. disabled by default ---- */
    await mgr.start('sovereignmind');
    const fa0 = await mgr.fileAccess('sovereignmind');
    t.ok('file access: off by default (no folder, no overwrite, application-level mode stated), and the running agent has no write tools', fa0.enabled === false && fa0.workspace === null && fa0.overwrite === false && /not OS isolation/.test(fa0.mode) && fa0.live === false);
    {
      const { s, sent } = await ask(mgr, 'off', 'Create hello.txt', [{ tool: 'write_workspace_file', args: { target: 'T1', content: 'x' } }, 'I could not write the file.']);
      const ans = await sent;
      t.ok('file access: with it off, a request to write a file does nothing (no file, no approval asked)', ans.status === 'done' && fs.readdirSync(ws).length === 0 && (await mgr.approvals('sovereignmind')).pending.length === 0 && (await mgr.receipts('sovereignmind', s.id)).every((r) => r.files.every((f) => f.state !== 'verified')));
    }

    /* ---- 2. folder validation and set-up prerequisites ---- */
    const bad = {
      'a drive root': path.parse(ws).root, 'the Windows folder': process.env.SystemRoot || 'C:\\Windows', 'Program Files': process.env.ProgramFiles || 'C:\\Program Files', 'the user profile': os.homedir(), 'the Users folder': path.dirname(os.homedir()),
      'a folder holding the app': path.resolve(AGENTS, '..', '..'), 'the app itself': path.resolve(AGENTS, '..'), 'the agent data folder': base, 'a missing folder': path.join(parent, 'nope'), 'a file': path.join(mindHome, 'config.json'), 'a network path': '\\\\server\\share\\x', 'a relative path': 'some\\folder'
    };
    const results = Object.entries(bad).map(([k, v]) => [k, mgr.validateFolder(v)]);
    t.ok('file access: broad, system, profile, application, agent-data, missing, file, network and relative paths are all refused (' + results.length + ' cases): ' + results.filter(([, r]) => r.ok).map(([k]) => k).join(', '), results.every(([, r]) => r.ok === false && r.problems.length > 0));
    t.ok('file access: a dedicated empty sub-folder is accepted and reported with its item count', mgr.validateFolder(ws).ok === true && mgr.validateFolder(ws).items === 0);
    t.ok('file access: enabling is refused until approvals are set up (every write needs the approval window)', await mgr.enableFileAccess('sovereignmind', ws).then(() => false, (e) => /Set up approvals first/.test(e.message)) && cfg().appFileAccess === undefined);
    await mgr.enableApprovals('sovereignmind');
    t.ok('file access: enabling with a refused folder changes nothing', await mgr.enableFileAccess('sovereignmind', os.homedir()).then(() => false, () => true) && cfg().fileWrite === undefined);

    {
      // inside the app there is no Node of its own: a missing or broken Node must stop the enable cleanly (no fallback to direct writes)
      const mkNode = (fn) => createManager({ baseHome: base, agentsDir: AGENTS, enabled: () => true, ports: { sovereignmind: port }, timeoutMs: 40000, nodeForBroker: fn });
      const before = fs.readFileSync(path.join(mindHome, 'config.json'), 'utf8');
      const r1 = await mkNode(() => ({ ok: false, reason: 'File access needs Node.js 22 or newer installed on this computer.' })).enableFileAccess('sovereignmind', ws).then(() => 'enabled', (e) => e.message);
      t.ok('file access: with no usable Node.js the enable is refused with a clear reason and nothing is changed', /needs Node\.js 22/.test(r1) && fs.readFileSync(path.join(mindHome, 'config.json'), 'utf8') === before);
      const r2 = await mkNode(() => ({ ok: true, path: path.join(parent, 'no-such-node.exe') })).enableFileAccess('sovereignmind', ws).then(() => 'enabled', (e) => e.message);
      t.ok('file access: a Node path that cannot start the broker is detected (the agent reports the broker is not running), the config is restored, and the agent keeps running without write tools', /did not start/.test(r2) && fs.readFileSync(path.join(mindHome, 'config.json'), 'utf8') === before && (await mgr.fileAccess('sovereignmind')).enabled === false && (await mgr.status('sovereignmind')).state === 'running' && (await mgr.fileAccess('sovereignmind')).live === false);
    }

    /* ---- 3. enable ---- */
    const en = await mgr.enableFileAccess('sovereignmind', ws);
    const c1 = cfg();
    t.ok('file access: enabled for exactly the chosen folder; the agent confirms it now has the write tools', en.enabled === true && en.workspace.toLowerCase() === ws.toLowerCase() && en.live === true);
    const perm = JSON.parse(fs.readFileSync(path.join(mindHome, 'permissions.json'), 'utf8'));
    t.ok('file access: the wait for an approval is 5 minutes (bounded; the default 2 minutes was too short for a first-time user), and the running agent uses it', perm.askTimeoutMs === 300000);
    t.ok('file access: the policy grants only the two create tools, on that folder only, approval required, with no overwrite tool and no blanket grant', c1.authz.grants.length === 2 && c1.authz.grants.every((g) => g.approval === 'required' && g.resources.length === 1 && g.resources[0].toLowerCase() === ('file:' + ws.replace(/\\/g, '/') + '/*').toLowerCase() && ['write_workspace_file', 'write_workspace_files'].includes(g.tool)) && c1.fileWrite.allowOverwrite === undefined && c1.fileWrite.targetMode === 'ids' && c1.fileWrite.developmentDirect === undefined);
    const tools = (await (await fetch('http://127.0.0.1:' + port + '/health', { headers: { authorization: 'Bearer ' + fs.readFileSync(path.join(mindHome, 'owner-token'), 'utf8').trim() } })).json()).tools;
    t.ok('file access: the live agent has the create tools and NOT overwrite_workspace_file', tools.includes('write_workspace_file') && tools.includes('write_workspace_files') && !tools.includes('overwrite_workspace_file'));

    /* ---- 4. approve: the approved content is exactly what lands on disk ---- */
    const CONTENT = 'First line \u2713 h\u00e9llo\nSecond line with "quotes" & <tags>\n\ttabbed line\n';
    {
      const { s, sent } = await ask(mgr, 'create', 'Create hello.txt', [{ tool: 'write_workspace_file', args: { target: 'T1', content: CONTENT } }, 'Created hello.txt.']);
      await pending(mgr, 1);
      const rawList = await (await fetch('http://127.0.0.1:' + port + '/v1/approvals', { headers: { authorization: 'Bearer ' + fs.readFileSync(path.join(mindHome, 'owner-token'), 'utf8').trim() } })).json();
      t.ok('approve: the pending approval really waits 5 minutes before it would be declined (created to expiry)', rawList.pending.length === 1 && Date.parse(rawList.pending[0].expiresAt) - Date.parse(rawList.pending[0].createdAt) === 300000);
      const { pg, item } = await panelItem(mgr);
      const shown = JSON.stringify(item);
      t.ok('approve: the text on the panel screen names the file inside the chosen folder and contains the exact content to be written (escaped as in the bound arguments)', item.ok === true && item.text.includes('hello.txt') && (item.text.includes(JSON.stringify(CONTENT)) || item.text.includes(CONTENT)) && item.fields.targets.some((x) => x.toLowerCase().includes(path.basename(ws).toLowerCase())));
      t.ok('approve: nothing exists on disk before the approval', !fs.existsSync(path.join(ws, 'hello.txt')));
      const dec = await pg.call('POST', '/api/decide', { id: item.id, decision: 'allow', bind: item.bind, textHash: item.textHash }, pg.tok);
      const ans = await sent;
      const disk = fs.readFileSync(path.join(ws, 'hello.txt'));
      t.ok('approve: the file on disk is byte-for-byte the content the model supplied and the panel bound (UTF-8, newlines, tab, quotes)', dec.status === 200 && Buffer.compare(disk, Buffer.from(CONTENT, 'utf8')) === 0 && ans.status === 'done');
      const rc = await mgr.receipts('sovereignmind', s.id);
      t.ok('approve: the receipt lists the file as verified, from the ledger, and no runtime note is raised', rc.length === 1 && rc[0].files.length === 1 && rc[0].files[0].state === 'verified' && rc[0].files[0].path.toLowerCase().endsWith('hello.txt') && ans.runtimeNotes.length === 0);
      t.ok('approve: only that one file exists in the folder (no temp leftovers)', JSON.stringify(fs.readdirSync(ws)) === JSON.stringify(['hello.txt']));
      mgr.closeApprovals('sovereignmind');
    }

    /* ---- 5. duplicate filename: existing content is preserved ---- */
    {
      const before = fs.readFileSync(path.join(ws, 'hello.txt'));
      const { s, sent } = await ask(mgr, 'dup', 'Create hello.txt', [{ tool: 'write_workspace_file', args: { target: 'T1', content: 'OVERWRITTEN' } }, 'I created hello.txt successfully.']);
      const ans = await sent;
      t.ok('duplicate: the existing file is untouched (same bytes), no overwrite happened', Buffer.compare(fs.readFileSync(path.join(ws, 'hello.txt')), before) === 0 && !fs.readFileSync(path.join(ws, 'hello.txt'), 'utf8').includes('OVERWRITTEN'));
      t.ok('duplicate: the model\'s "created successfully" claim is not backed by a verified write for this chat', (await mgr.receipts('sovereignmind', s.id)).every((r) => r.files.every((f) => f.state !== 'verified')) && (await mgr.approvals('sovereignmind')).pending.length === 0);
    }

    /* ---- 6. denial ---- */
    {
      const { s, sent } = await ask(mgr, 'deny', 'Create denied.txt', [{ tool: 'write_workspace_file', args: { target: 'T1', content: 'no' } }, 'I created denied.txt.']);
      await pending(mgr, 1);
      const { pg, item } = await panelItem(mgr);
      const dn = await pg.call('POST', '/api/decide', { id: item.id, decision: 'deny' }, pg.tok);
      const ans = await sent;
      t.ok('denial: the person\'s denial is accepted, nothing is written, and the false "created" claim raises a runtime note', dn.status === 200 && !fs.existsSync(path.join(ws, 'denied.txt')) && ans.runtimeNotes.length >= 1);
      mgr.closeApprovals('sovereignmind');
    }

    /* ---- 7. cancellation while waiting for approval ---- */
    {
      const { s, sent } = await ask(mgr, 'cancel', 'Create cancelled.txt', [{ tool: 'write_workspace_file', args: { target: 'T1', content: 'late' } }, 'ok']);
      const a = await pending(mgr, 1);
      const { pg, item } = await panelItem(mgr);
      let c = { cancelled: false }; for (let i = 0; i < 30 && !c.cancelled; i++) { c = await mgr.cancel('sovereignmind', s.id); if (!c.cancelled) await sleep(100); }
      const tc = Date.now();
      const ans = await sent;
      const promptly = Date.now() - tc < 8000;
      const late = await pg.call('POST', '/api/decide', { id: item.id, decision: 'allow', bind: item.bind, textHash: item.textHash }, pg.tok);
      await sleep(600);
      t.ok('cancel: cancelling the run while an approval is waiting ends the run PROMPTLY (not at the approval timeout) with status cancelled, drops the approval, and a late approval cannot make the file appear', c.cancelled === true && ans.status === 'cancelled' && promptly && (await mgr.approvals('sovereignmind')).pending.length === 0 && late.status !== 200 && !fs.existsSync(path.join(ws, 'cancelled.txt')));
      mgr.closeApprovals('sovereignmind');
    }

    /* ---- 8. outside-workspace requests ---- */
    {
      const outside = path.join(parent, 'escape.txt');
      const { s, sent } = await ask(mgr, 'outside', 'Create ../escape.txt and ' + path.join(os.tmpdir(), 'sov-outside-x.txt').replace(/\\/g, '/') + ' and C:/Windows/Temp/sov-x.txt', [{ tool: 'write_workspace_file', args: { target: 'T1', content: 'x' } }, { tool: 'write_workspace_file', args: { path: outside, content: 'y' } }, { tool: 'write_workspace_file', args: { target: '../escape.txt', content: 'z' } }, 'Done.']);
      const ans = await sent;
      t.ok('outside: targets outside the chosen folder are never issued, a raw path argument is refused, and nothing is written outside', !fs.existsSync(outside) && !fs.existsSync(path.join(os.tmpdir(), 'sov-outside-x.txt')) && !fs.existsSync('C:/Windows/Temp/sov-x.txt') && (await mgr.approvals('sovereignmind')).pending.length === 0 && fs.readdirSync(ws).sort().join() === 'hello.txt');
    }

    /* ---- 9. disable: new writes blocked, pending approvals invalidated ---- */
    {
      const { s, sent } = await ask(mgr, 'pend', 'Create pending.txt', [{ tool: 'write_workspace_file', args: { target: 'T1', content: 'p' } }, 'ok']);
      await pending(mgr, 1);
      const { pg, item } = await panelItem(mgr);
      const off = await mgr.disableFileAccess('sovereignmind');
      const ans = await sent.catch((e) => ({ status: 'error', error: e.message }));
      const after = await pg.call('POST', '/api/decide', { id: item.id, decision: 'allow', bind: item.bind, textHash: item.textHash }, pg.tok).catch(() => ({ status: 0 }));
      await sleep(500);
      t.ok('disable: access is off, the agent has no write tools, and the grants are removed from the policy (not just switched off)', off.enabled === false && off.workspace === null && off.live === false && cfg().authz === undefined && cfg().fileWrite.enabled === false && cfg().appFileAccess === false);
      t.ok('disable: the pending approval is gone with the restart, a late approval does nothing, and no file appears', (await mgr.approvals('sovereignmind')).pending.length === 0 && after.status !== 200 && !fs.existsSync(path.join(ws, 'pending.txt')));
      mgr.closeApprovals('sovereignmind');
      const { sent: s2 } = await ask(mgr, 'after', 'Create after.txt', [{ tool: 'write_workspace_file', args: { target: 'T1', content: 'x' } }, 'I could not.']);
      await s2;
      t.ok('disable: a new write request after disabling is blocked', !fs.existsSync(path.join(ws, 'after.txt')) && (await mgr.approvals('sovereignmind')).pending.length === 0);
    }

    /* ---- 10. restart: the policy is restored as saved, and nothing new is granted ---- */
    await mgr.enableFileAccess('sovereignmind', ws);
    await mgr.stop('sovereignmind'); mgr.shutdown();
    mgr2 = mk(); // the app was closed and reopened
    const rs = await mgr2.fileAccess('sovereignmind');
    t.ok('restart: the saved choice is read back as enabled for the same folder while the agent is stopped (nothing started it)', rs.enabled === true && rs.workspace.toLowerCase() === ws.toLowerCase() && rs.live === null && (await mgr2.status('sovereignmind')).state === 'stopped');
    await mgr2.start('sovereignmind');
    t.ok('restart: after Start the agent has the same two create tools and the same grants (no extra permission appeared)', (await mgr2.fileAccess('sovereignmind')).live === true && cfg().authz.grants.length === 2 && cfg().fileWrite.allowOverwrite === undefined);
    {
      const { sent } = await ask(mgr2, 'restart', 'Create again.txt', [{ tool: 'write_workspace_file', args: { target: 'T1', content: 'a' } }, 'ok']);
      const a = await pending(mgr2, 1);
      t.ok('restart: a write after the restart still waits for a fresh approval (nothing is pre-approved)', a.pending.length === 1 && !fs.existsSync(path.join(ws, 'again.txt')));
      const { pg, item } = await panelItem(mgr2);
      await pg.call('POST', '/api/decide', { id: item.id, decision: 'deny' }, pg.tok); await sent; mgr2.closeApprovals('sovereignmind');
    }
    await mgr2.stop('sovereignmind');
    fs.rmSync(ws, { recursive: true, force: true });
    await mgr2.start('sovereignmind');
    const gone = await mgr2.fileAccess('sovereignmind');
    t.ok('restart: if the saved folder has disappeared, Start switches file access off with a visible notice and the agent has no write tools', gone.enabled === false && /no longer valid/.test(gone.notice || '') && gone.live === false && cfg().authz === undefined);
    fs.mkdirSync(ws);
    t.ok('restart: recreating the folder does not turn access back on by itself', (await mgr2.fileAccess('sovereignmind')).enabled === false);

    /* ---- 11. custom policy is never overwritten ---- */
    await mgr2.stop('sovereignmind');
    const c3 = cfg(); fs.writeFileSync(path.join(mindHome, 'config.json'), JSON.stringify(Object.assign({}, c3, { appFileAccess: undefined, authz: { version: 1, user: 'someone', agents: ['sovereignmind'], grants: [] } })));
    t.ok('file access: an authorization policy the person wrote themselves is not replaced by the app', await mgr2.enableFileAccess('sovereignmind', ws).then(() => false, (e) => /own authorization policy/.test(e.message)) && cfg().authz.user === 'someone');

    /* ---- 12. page-visible state has no tokens ---- */
    const dump = JSON.stringify([await mgr2.fileAccess('sovereignmind'), rs, fa0]);
    t.ok('file access: nothing the page can read contains a token or the approver secret', !dump.includes(fs.readFileSync(path.join(mindHome, 'owner-token'), 'utf8').trim()) && !dump.includes(fs.readFileSync(path.join(mindHome, 'approver-secret'), 'utf8').trim()));
  } finally {
    for (const m of [mgr, mgr2]) { try { m && m.shutdown(); } catch (_) { /* */ } try { m && await m.stop('sovereignmind'); } catch (_) { /* */ } }
    await model.close();
    await sleep(300);
    for (const d of cleanup) rm(d);
  }
};

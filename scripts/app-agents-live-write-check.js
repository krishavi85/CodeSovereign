'use strict';
/* Best-effort live check: can the REAL local model (Ollama) use SovereignMind's write tool through the app's manager, with the real broker and the real approval panel?
 * It runs under plain Node in a disposable folder on free ports. The "person" is this script: it redeems the panel's launch link and approves the single pending request,
 * exactly as the panel's page does. A small model may not call the tool correctly; the result records what actually happened either way, it never pretends.
 *   node scripts/app-agents-live-write-check.js [--model qwen2.5:7b-instruct] */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { createManager } = require('../electron/lib/sovereign-manager');

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const MODEL = arg('--model', 'qwen2.5:7b-instruct');
const OUT = path.join(__dirname, '..', 'docs', 'evidence', 'app', 'live-write-check.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const steps = [];
const rec = (name, ok, detail) => { steps.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'NOTE ') + name + (detail ? '  -> ' + detail : '')); };

(async () => {
  const tags = await fetch('http://127.0.0.1:11434/api/tags').then((r) => r.json()).catch(() => null);
  if (!tags || !(tags.models || []).some((m) => m.name === MODEL)) { console.log('Ollama or model not available; nothing run'); process.exit(2); }
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'live-write-'))), parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'live-write-ws-')));
  const ws = path.join(parent, 'dedicated-test-folder'); fs.mkdirSync(ws);
  const home = path.join(base, 'sovereignmind'); fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ model: MODEL, ollamaUrl: 'http://127.0.0.1:11434' }));
  const port = await freePort();
  const mgr = createManager({ baseHome: base, agentsDir: path.join(__dirname, '..', 'agents'), enabled: () => true, ports: { sovereignmind: port }, timeoutMs: 60000 });
  try {
    await mgr.start('sovereignmind'); await mgr.enableApprovals('sovereignmind');
    const fa = await mgr.enableFileAccess('sovereignmind', ws);
    rec('file access enabled for the dedicated folder; the agent reports the write tools and a running confined broker', fa.enabled === true && fa.live === true);
    const s = await mgr.createSession('sovereignmind', 'live write');
    const sent = mgr.send('sovereignmind', s.id, 'Please create a new file notes.txt in the workspace containing exactly the text: Hello from the live check.');
    let a = { pending: [] };
    for (let i = 0; i < 120 && !a.pending.length; i++) { const r = await Promise.race([sent.then(() => 'done'), sleep(500).then(() => 'wait')]); if (r === 'done') break; a = await mgr.approvals('sovereignmind'); }
    if (!a.pending.length) {
      const ans = await sent;
      rec('the real model did NOT ask for the write (no approval appeared)', false, 'the model answered instead: ' + JSON.stringify(ans.modelText.slice(0, 200)) + '; runtimeNotes ' + ans.runtimeNotes.length + ' (this is the model\'s behavior, not a defect in the approval path)');
    } else {
      rec('the real model requested a privileged write and the run is waiting for approval', true, a.pending[0].tool);
      const { url } = await mgr.openApprovals('sovereignmind');
      const u = new URL(url); const call = (method, p, body, tok) => fetch(u.origin + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, tok ? { 'x-panel-token': tok } : {}), body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
      const tok = (await call('POST', '/api/session', { launch: u.hash.slice(1) })).body.token;
      const item = (await call('GET', '/api/pending', null, tok)).body.items[0];
      rec('the panel shows the exact request (item ok, bound)', item.ok === true && typeof item.bind === 'string', 'text shown: ' + JSON.stringify(String(item.text).slice(0, 220)));
      const shownContent = /Hello from the live check\./.test(item.text);
      const dec = await call('POST', '/api/decide', { id: item.id, decision: 'allow', bind: item.bind, textHash: item.textHash }, tok);
      const ans = await sent;
      const files = fs.readdirSync(ws);
      const disk = files.length === 1 ? fs.readFileSync(path.join(ws, files[0]), 'utf8') : null;
      rec('approved: exactly one file exists and its content equals what the panel showed', dec.status === 200 && files.length === 1 && shownContent && disk === 'Hello from the live check.', 'file ' + JSON.stringify(files) + ' content ' + JSON.stringify(disk));
      const rc = await mgr.receipts('sovereignmind', s.id);
      rec('the receipt lists the file as verified; no runtime note', rc.length >= 1 && rc[0].files.every((f) => f.state === 'verified') && ans.runtimeNotes.length === 0, JSON.stringify(rc).slice(0, 200));
      mgr.closeApprovals('sovereignmind');
    }
  } catch (e) { rec('unexpected error', false, e.message); }
  finally {
    try { await mgr.stop('sovereignmind'); mgr.shutdown(); } catch (_) { /* */ }
    await sleep(300);
    for (const d of [base, parent]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } }
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), model: MODEL, note: 'Best effort: a small real model may not call the write tool. Real agent, broker, panel and Ollama via the manager under plain Node.', steps }, null, 2));
    console.log('Evidence: ' + OUT);
  }
})();

'use strict';
/* Builder integration, slice S1, main-process side: flags, redaction, caps, audit, and the real channel lifecycle against a REAL SovereignMind process (scripted model). */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { createManager } = require('../electron/lib/sovereign-manager');
const { createBridge, sanitize, redact, parseAdvice, LIMITS } = require('../electron/lib/builder-bridge');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

function scripted(answer) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    const send = (s, j) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (req.url === '/api/version') return send(200, { version: '0.0.0-fake' });
    if (req.url === '/api/ps') return send(200, { models: [] });
    if (req.url === '/api/tags') return send(200, { models: [{ name: 'fake:1b', digest: 'sha256:fake' }] });
    if (req.url === '/api/show') return send(200, { model_info: { 'fake.context_length': 4096 }, capabilities: ['tools'], details: { family: 'fake', parameter_size: '1B', quantization_level: 'Q0' } });
    if (req.url !== '/api/chat') return send(404, { error: 'nope' });
    const parts = []; req.on('data', (c) => parts.push(c)); req.on('end', () => {
      try { seen.push(JSON.parse(Buffer.concat(parts).toString())); } catch (_) { /* */ }
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(JSON.stringify({ model: 'fake:1b', message: { role: 'assistant', content: answer }, done: false }) + '\n');
      res.end(JSON.stringify({ model: 'fake:1b', message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 10, eval_count: 5, total_duration: 1e6, load_duration: 0 }) + '\n');
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: 'http://127.0.0.1:' + srv.address().port, seen, close: () => new Promise((r) => { srv.close(() => r()); srv.closeAllConnections && srv.closeAllConnections(); }) })));
}

module.exports = async function (t) {
  const cleanup = [];
  const dir = tmp('bldbr-'); cleanup.push(dir);
  const auditFile = path.join(dir, 'audit', 'builder-audit.jsonl');
  const SECRET = 'sk-live-ABCDEF0123456789abcdef0123456789';
  const calls = [];
  const fakeMgr = { advise: async (n, p) => { calls.push(['advise', n, p]); return { status: 'done', origin: 'relayed', advice: { modelText: '{"questions":["Which database?"],"risks":["scope"],"remembered":[],"outline":["Set up","Build"]}', runtimeNotes: [] } }; }, enableBuilderChannel: async (n) => { calls.push(['enable', n]); return { enabled: true }; }, disableBuilderChannel: async (n) => { calls.push(['disable', n]); return { enabled: false }; } };
  let flagStore = {};
  const bridge = createBridge({ manager: fakeMgr, getFlags: () => flagStore, setFlags: (f) => { flagStore = f; }, auditFile });
  const input = { project: 'My App', request: 'Build a notes app. My key is ' + SECRET, context: { files: ['index.html', 'src/app.js', '.env', 'config/.env.local', 'keys/id_rsa', 'cert.pem', 'node_modules/x/index.js', '../escape.txt', 'a\nb.js'], deps: ['express', 'bad name!', '@scope/pkg'], readme: '# App\napi_key = ' + SECRET + '\n-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----\nplain text' } };

  // flags
  t.ok('bridge: every flag is off by default', JSON.stringify(bridge.flags()) === '{"mindBrief":false,"mindPlan":false,"mindMemory":false,"clawEvents":false}' && bridge.FLAGS.join() === 'mindBrief,mindPlan,mindMemory,clawEvents');
  const off = await bridge.brief(input);
  t.ok('bridge: with the flag off the brief is refused and NO call reaches any agent (zero manager calls, no audit row)', off.ok === false && off.off === true && calls.length === 0 && bridge.audit().length === 0 && !fs.existsSync(auditFile));
  let threw = false; try { await bridge.setFlag('nope', true); } catch (_) { threw = true; }
  t.ok('bridge: an unknown flag cannot be set', threw && calls.length === 0);

  // sanitize
  const s = sanitize(input);
  const sent = JSON.stringify(s.payload);
  t.ok('sanitize: secrets are removed from the request and README (API-key style, key=value, PEM block)', !sent.includes(SECRET) && !/BEGIN RSA PRIVATE KEY|MIIabc/.test(sent) && /\[redacted\]/.test(sent) && sent.includes('plain text'));
  t.ok('sanitize: .env files, key files, node_modules, parent paths and multi-line names are left out; normal files stay', JSON.stringify(s.payload.context.files) === JSON.stringify(['index.html', 'src/app.js', 'a b.js']) && s.stats.droppedFiles === 6);
  t.ok('sanitize: only valid dependency names are kept', JSON.stringify(s.payload.context.deps) === JSON.stringify(['express', '@scope/pkg']));
  const big = sanitize({ project: '../x/<b>', request: 'word '.repeat(2000), context: { files: Array.from({ length: 500 }, (_, i) => 'f' + i + '.js'), deps: Array.from({ length: 300 }, (_, i) => 'd' + i), readme: 'text '.repeat(6000) } });
  t.ok('sanitize: caps are enforced here whatever the page sent (request ' + LIMITS.request + ', files ' + LIMITS.files + ', deps ' + LIMITS.deps + ', README ' + LIMITS.readme + ') and the project name is cleaned', big.payload.request.length <= LIMITS.request && big.payload.request.length > LIMITS.request - 10 && big.payload.context.files.length === LIMITS.files && big.payload.context.deps.length === LIMITS.deps && big.payload.context.readme.length <= LIMITS.readme && big.payload.context.readme.length > LIMITS.readme - 10 && big.payload.project === 'xb');
  t.ok('redact: long token-like strings and bearer tokens are removed', !/AKIA[0-9A-Z]{16}/.test(redact('id AKIAABCDEFGHIJKLMNOP')) && !/abcdefghijklmnopqrstuvwxyz0123456789/.test(redact('Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789')));

  // advice parsing
  const pa = parseAdvice('Sure! ' + JSON.stringify({ questions: ['a', 1, null, 'b'], risks: ['word '.repeat(100)], remembered: 'nope', outline: Array.from({ length: 20 }, (_, i) => 'step' + i) }) + ' bye');
  t.ok('parseAdvice: only plain strings survive, each at most ' + LIMITS.item + ' characters and ' + LIMITS.items + ' items; wrong shapes become empty lists', pa.structured && pa.questions.join() === 'a,b' && pa.risks[0].length <= LIMITS.item && pa.risks[0].length > 250 && pa.remembered.length === 0 && pa.outline.length === LIMITS.items);
  const pb = parseAdvice('I think you should build it. Key ' + SECRET);
  t.ok('parseAdvice: prose without JSON is kept as short redacted text, flagged unstructured', !pb.structured && pb.text.includes('build it') && !pb.text.includes(SECRET));

  // on: lifecycle with the fake manager
  const on = await bridge.setFlag('mindBrief', true);
  t.ok('bridge: turning the flag on enables the scoped channel (once) and records it', on.mindBrief === true && calls.filter((c) => c[0] === 'enable').length === 1);
  const r = await bridge.brief(input);
  const adv = calls.find((c) => c[0] === 'advise');
  t.ok('bridge: with the flag on a brief goes to SovereignMind with the redacted payload only', r.ok && r.advice.structured && r.advice.questions[0] === 'Which database?' && r.label === 'Planner notes (model-generated)' && adv && adv[1] === 'sovereignmind' && !JSON.stringify(adv[2]).includes(SECRET) && adv[2].context.files.length === 3);
  const rows = bridge.audit();
  const raw = fs.readFileSync(auditFile, 'utf8');
  t.ok('audit: every call is logged with sizes and a SHA-256 fingerprint, and never the content (no request, no file name, no secret, no advice text)', rows.length === 2 && rows[1].kind === 'brief' && rows[1].outcome === 'done' && /^[0-9a-f]{64}$/.test(rows[1].sha256) && rows[1].stats.files === 3 && !raw.includes('notes app') && !raw.includes('index.html') && !raw.includes(SECRET) && !raw.includes('Which database'));
  fakeMgr.advise = async () => { throw new Error('My App agent is not running'); };
  const down = await bridge.brief(input);
  t.ok('bridge: an agent that is down or refuses never throws into the builder: { ok:false } with a plain message, and the attempt is audited', down.ok === false && /not running/.test(down.error) && bridge.audit().slice(-1)[0].outcome === 'error');
  fakeMgr.advise = async () => ({ status: 'failed', error: { message: 'model server unreachable' } });
  const fail = await bridge.brief(input);
  t.ok('bridge: a run that did not finish is reported without advice', fail.ok === false && !fail.advice && /did not finish/.test(fail.error));
  const empty = await bridge.brief({ project: 'a', request: '   ' });
  t.ok('bridge: an empty request is not sent', empty.ok === false && calls.filter((c) => c[0] === 'advise').length === 1);
  const offAgain = await bridge.setFlag('mindBrief', false);
  const callsAfterOff = calls.length;
  const refused = await bridge.brief(input);
  t.ok('bridge: turning the flag off revokes the channel and stops all calls', offAgain.mindBrief === false && calls.some((c) => c[0] === 'disable') && refused.off === true && calls.length === callsAfterOff);

  // real process lifecycle
  const model = await scripted('{"questions":["Who are the users?"],"risks":["Scope creep"],"remembered":[],"outline":["Design","Build"]}');
  let mgr = null;
  try {
    const base = tmp('bldbr2-'); cleanup.push(base);
    const home = path.join(base, 'sovereignmind'); fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ model: 'fake:1b', ollamaUrl: model.url, numCtx: 8192, capabilities: false, memory: { embedder: { type: 'hashing' } }, channels: [{ id: 'other', token: 'o'.repeat(32), origin: 'webhook' }] }));
    const port = await freePort();
    mgr = createManager({ baseHome: base, agentsDir: path.join(__dirname, '..', 'agents'), enabled: () => true, ports: { sovereignmind: port }, timeoutMs: 40000 });
    let fl = {};
    const real = createBridge({ manager: mgr, getFlags: () => fl, setFlags: (f) => { fl = f; }, auditFile: path.join(base, 'a.jsonl') });
    const cfg = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
    t.ok('real: before the flag, the agent has no builder channel', !(cfg().channels || []).some((c) => c.id === 'builder'));
    await mgr.start('sovereignmind');
    const flagsRes = await real.setFlag('mindBrief', true);
    const ch = (cfg().channels || []).find((c) => c.id === 'builder');
    t.ok('real: turning the flag on adds a builder channel with origin "relayed", a 48-hex token that differs from the owner token, and keeps other channels', flagsRes.mindBrief && ch && ch.origin === 'relayed' && /^[0-9a-f]{48}$/.test(ch.token) && ch.token !== fs.readFileSync(path.join(home, 'owner-token'), 'utf8').trim() && cfg().channels.some((c) => c.id === 'other'));
    t.ok('real: the agent restarted and is running with the channel', (await mgr.status('sovereignmind')).state === 'running');
    const res = await real.brief({ project: 'Notes', request: 'A notes app', context: { files: ['index.html'], deps: [], readme: '# Notes' } });
    t.ok('real: a brief returns the scripted advice, typed as model-generated', res.ok && res.advice.structured && res.advice.questions[0] === 'Who are the users?' && res.advice.outline.join() === 'Design,Build');
    t.ok('real: no token appears in anything returned to the caller', !JSON.stringify([flagsRes, res]).includes(ch.token) && !JSON.stringify(real.audit()).includes(ch.token));
    const ctxText = (model.seen[model.seen.length - 1].messages || []).map((m) => m.content).join('\n');
    t.ok('real: what the model saw is framed as data between markers, and contains the project name and request', /<<<REQUEST>>>\nA notes app/.test(ctxText) && /index\.html/.test(ctxText));
    await real.setFlag('mindBrief', false);
    t.ok('real: turning the flag off removes the builder channel (other channels stay) and the agent no longer accepts the old token', !(cfg().channels || []).some((c) => c.id === 'builder') && cfg().channels.some((c) => c.id === 'other') && (await fetch('http://127.0.0.1:' + port + '/v1/advise', { method: 'POST', headers: { authorization: 'Bearer ' + ch.token, 'content-type': 'application/json' }, body: JSON.stringify({ project: 'Notes', request: 'x' }) })).status === 401);
    let blocked = ''; try { await mgr.advise('sovereignmind', { project: 'a', request: 'x' }); } catch (e) { blocked = e.message; }
    t.ok('real: the manager refuses to advise once the channel is gone', /not enabled/.test(blocked));
  } finally {
    try { mgr && mgr.shutdown(); } catch (_) { /* */ }
    try { mgr && await mgr.stop('sovereignmind'); } catch (_) { /* */ }
    await model.close();
    await new Promise((r) => setTimeout(r, 300));
    for (const d of cleanup) rm(d);
  }
};

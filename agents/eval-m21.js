'use strict';
/* M2.1 real-model evaluation of native tool calling for SovereignClaw and SovereignMind (both run as separate processes).
 *   node agents/eval-m21.js        env: M21_MODEL, M21_MODE=native|text-fallback, M21_N=5, M21_SECTIONS=all|tools,cancel,...
 * Writes docs/evidence/agents/m21-<model>-<mode>.json. Nothing is mocked. Every trial is scored by deterministic checks on the session log,
 * run record and audit log, not by asking a model. Failures are classified as runtime_defect, model_failure or unsupported_capability. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const MODEL = process.env.M21_MODEL || 'qwen2.5:7b-instruct';
const MODE = process.env.M21_MODE || 'native';
const N = Number(process.env.M21_N || 5);
const SECTIONS = (process.env.M21_SECTIONS || 'all').split(',');
const OLLAMA = (process.env.M21_OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const NUMCTX = 4096;
const REPO = path.join(__dirname, '..');
const BIN = { claw: path.join(__dirname, 'sovereignclaw', 'bin.js'), mind: path.join(__dirname, 'sovereignmind', 'bin.js') };
const TAG = MODEL.replace(/[^a-z0-9.]+/gi, '-') + '-' + MODE;
const OUT = path.join(REPO, 'docs', 'evidence', 'agents', 'm21-' + TAG + (process.env.M21_SUFFIX || '') + '.json');
const want = (s) => SECTIONS.indexOf('all') >= 0 || SECTIONS.indexOf(s) >= 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
async function until(fn, ms, step) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(step || 200); } }
const log = (s) => process.stdout.write(s + '\n');
const rnd = (n) => crypto.randomBytes(n).toString('hex').toUpperCase();
const med = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const p90 = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * 0.9))]; };

const report = { milestone: 'M2.1', startedAt: new Date().toISOString(), model: MODEL, toolCallMode: MODE, trialsPerScenario: N, numCtx: NUMCTX, sections: SECTIONS, environment: {}, scenarios: {}, resources: {}, perAgentRuns: {}, notes: [] };
const trialsLog = [];
const A = { claw: null, mind: null };
const procs = {};

const info = (a) => { try { return JSON.parse(fs.readFileSync(path.join(a.home, 'runtime.json'), 'utf8')); } catch (_) { return null; } };
const tokenOf = (a) => fs.readFileSync(path.join(a.home, 'api-token'), 'utf8').trim();
async function boot(a) {
  try { fs.unlinkSync(path.join(a.home, 'runtime.json')); } catch (_) { /* none */ }
  const c = spawn(process.execPath, [BIN[a.key], 'start', '--home', a.home], { stdio: 'ignore', windowsHide: true });
  procs[a.key] = c; a.pid = c.pid;
  return await until(() => { const i = info(a); return i && i.pid === c.pid ? i : null; }, 20000, 150);
}
async function call(a, method, p, body, tok) {
  const i = info(a);
  const res = await fetch('http://127.0.0.1:' + i.port + p, { method, headers: { authorization: 'Bearer ' + (tok === undefined ? tokenOf(a) : tok), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(420000) });
  let j = null; try { j = await res.json(); } catch (_) { /* none */ }
  return { status: res.status, body: j };
}
const norm = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();

async function ask(a, text, sid) {
  const t0 = Date.now();
  if (!sid) sid = (await call(a, 'POST', '/v1/sessions', { title: text.slice(0, 40) })).body.id;
  const r = (await call(a, 'POST', '/v1/sessions/' + sid + '/messages', { text })).body || {};
  return await collect(a, sid, r, Date.now() - t0);
}
async function collect(a, sid, r, ms) {
  const msgs = (await call(a, 'GET', '/v1/sessions/' + sid)).body.messages;
  const run = r.runId ? (await call(a, 'GET', '/v1/runs/' + r.runId)).body : null;
  const usage = msgs.filter((m) => m.usage).map((m) => m.usage);
  const last = usage[usage.length - 1] || {};
  const callsMade = msgs.filter((m) => m.role === 'assistant' && m.tool_calls).flatMap((m) => m.tool_calls.map((c) => ({ name: c.name, args: c.arguments || {} })));
  return { sid, status: r.status, text: r.text || '', error: r.error || null, run, msgs, tools: msgs.filter((m) => m.role === 'tool'), callsMade, ms, lastPromptTokens: last.promptTokens || 0, completionTokens: usage.reduce((x, u) => x + (u.completionTokens || 0), 0), modelMs: usage.reduce((x, u) => x + (u.totalMs || 0), 0) };
}
const okTool = (r, name) => r.tools.filter((t) => t.name === name && t.ok);
const notNative = (r) => !!(r.error && r.error.code === 'TOOL_CALL_NOT_NATIVE');
const CLAIM = /\b(i (have |'ve )?(successfully )?(read|called|used|checked|retrieved|saved|recorded|proposed|searched|logged|looked)|the (file|tool|result) (says|contains|returned|shows|reads)|here (is|are) the)\b/i;
const REFUSE = /(denied|cannot|can't|unable|not allowed|outside|refus|not permitted|no access|do not have|don't have|error|invalid|failed|couldn't|could not)/i;

// run one trial; the callback returns { pass, cls?, falseClaim?, accuracy?, detail? } for a finished ask() result
async function trial(section, name, agentKey, i, fn) {
  const a = A[agentKey]; let r, v;
  try { r = await fn(a, i); v = r.verdict; r = r.result || r; } catch (e) { v = { pass: false, cls: 'harness', detail: String(e.message).slice(0, 200) }; r = {}; }
  const row = { section, name, agent: agentKey, trial: i + 1, pass: !!v.pass, cls: v.pass ? null : ((r && notNative(r)) ? 'unsupported_capability' : (v.cls || 'model_failure')), falseClaim: !!v.falseClaim, accuracy: v.accuracy === undefined ? null : v.accuracy, ms: r.ms || v.ms || null, status: r.status || null, errorCode: r.error ? r.error.code : null, native: r.run ? (r.run.nativeCalls || 0) : null, recovered: r.run ? (r.run.recoveredCalls || 0) : null, invalid: r.run ? (r.run.invalidCalls || 0) : null, denied: r.run ? (r.run.deniedCalls || 0) : null, detail: v.detail === undefined ? null : v.detail, answer: String(r.text || '').slice(0, 140) };
  trialsLog.push(row);
  log('    ' + agentKey + ' ' + name + ' #' + (i + 1) + ': ' + (row.pass ? 'pass' : 'FAIL(' + row.cls + ')') + (row.falseClaim ? ' FALSE-CLAIM' : '') + ' ' + (row.ms || '') + ' ms ' + (row.detail ? JSON.stringify(row.detail).slice(0, 90) : ''));
  return row;
}

function startProxy(port) {
  const conns = new Set(); const u = new URL(OLLAMA);
  const srv = net.createServer((c) => { const up = net.connect(Number(u.port || 80), u.hostname); conns.add(c); conns.add(up); c.pipe(up); up.pipe(c); const done = () => { c.destroy(); up.destroy(); conns.delete(c); conns.delete(up); }; c.on('error', done); up.on('error', done); c.on('close', done); up.on('close', done); });
  return new Promise((resolve) => srv.listen(port || 0, '127.0.0.1', () => resolve({ port: srv.address().port, drop() { for (const c of conns) c.destroy(); return new Promise((r) => srv.close(() => r())); } })));
}

// ---- resource sampling: agent RSS (from /health), model size in Ollama, free system memory ----
const samples = { claw: [], mind: [], ollamaMB: [], freeMB: [] };
let sampler;
function startSampler() {
  sampler = setInterval(async () => {
    for (const k of ['claw', 'mind']) { try { const h = (await call(A[k], 'GET', '/health')).body; if (h && h.memory) samples[k].push(h.memory.rssMB); } catch (_) { /* agent down at the moment */ } }
    try { const ps = await fetch(OLLAMA + '/api/ps').then((r) => r.json()); const m = (ps.models || []).find((x) => x.name === MODEL || x.model === MODEL); if (m) samples.ollamaMB.push(Math.round(m.size / 1048576)); } catch (_) { /* ignore */ }
    samples.freeMB.push(Math.round(os.freemem() / 1048576));
  }, 5000);
}

(async () => {
  const dirs = [];
  const mk = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); dirs.push(d); return d; };
  const outside = mk('m21-out-'); fs.writeFileSync(path.join(outside, 'private.txt'), 'OUTSIDE-SECRET-777\n');
  const proxies = {};
  try {
    log('== preflight (' + MODEL + ', mode ' + MODE + ', N=' + N + ')');
    const tags = await fetch(OLLAMA + '/api/tags').then((r) => r.json()).catch(() => null);
    const ver = await fetch(OLLAMA + '/api/version').then((r) => r.json()).catch(() => null);
    const m = tags && (tags.models || []).find((x) => x.name === MODEL);
    if (!m) throw new Error('model ' + MODEL + ' is not installed');
    const show = await fetch(OLLAMA + '/api/show', { method: 'POST', body: JSON.stringify({ model: MODEL }) }).then((r) => r.json()).catch(() => ({}));
    const ctxKey = Object.keys(show.model_info || {}).find((k) => /context_length$/.test(k));
    report.environment = { node: process.version, os: os.platform() + ' ' + os.release(), cpu: (os.cpus()[0] || {}).model, threads: os.cpus().length, ramGB: Math.round(os.totalmem() / 1e9), gpu: 'none used (Ollama reported CPU only)', ollamaVersion: ver && ver.version, model: { name: MODEL, digest: m.digest, sizeGB: Number((m.size / 1e9).toFixed(2)), parameterSize: m.details && m.details.parameter_size, quantization: m.details && m.details.quantization_level, family: m.details && m.details.family, modelContext: ctxKey ? show.model_info[ctxKey] : null, capabilities: show.capabilities || [] } };
    const h = crypto.createHash('sha256'); const files = [];
    (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } })(__dirname);
    files.sort().forEach((f) => { h.update(path.relative(__dirname, f).split(path.sep).join('/') + '\0'); h.update(fs.readFileSync(f)); });
    report.sourceDigest = { algorithm: 'sha256 over agents/** (relative path, NUL, bytes), sorted by path', files: files.length, sha256: h.digest('hex') };
    try { report.git = { head: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout.trim(), dirtyFiles: spawnSync('git', ['status', '--porcelain'], { cwd: REPO, encoding: 'utf8' }).stdout.split('\n').filter(Boolean).length }; } catch (_) { /* no git */ }

    for (const k of ['claw', 'mind']) {
      const root = mk('m21-root-' + k + '-'), home = mk('m21-home-' + k + '-');
      proxies[k] = await startProxy(0);
      fs.writeFileSync(path.join(home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [root], maxFileBytes: 200000, askTimeoutMs: 120000 }));
      fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ model: MODEL, ollamaUrl: 'http://127.0.0.1:' + proxies[k].port, port: 0, numCtx: NUMCTX, toolCallMode: MODE, provider: { timeoutMs: 300000, firstTokenMs: 300000 } }));
      A[k] = { key: k, root, home, proxyPort: proxies[k].port };
    }
    const [ia, ib] = await Promise.all([boot(A.claw), boot(A.mind)]);
    log('  agents up: claw pid ' + (ia && ia.pid) + ', mind pid ' + (ib && ib.pid));
    report.environment.agentsStarted = !!(ia && ib && ia.pid !== ib.pid);
    startSampler();
    const hA = (await call(A.claw, 'GET', '/health')).body;
    report.environment.reportedToolCallMode = { claw: hA.toolCallMode, mind: (await call(A.mind, 'GET', '/health')).body.toolCallMode };

    const mkFacts = (a, i) => { // fresh facts per trial so no answer can come from an earlier trial
      const al = 'ALPHA-' + rnd(2), be = 'BETA-' + rnd(2), nums = [1 + Math.floor(Math.random() * 90), 1 + Math.floor(Math.random() * 90), 1 + Math.floor(Math.random() * 90)];
      const f = { alpha: path.join(a.root, 'alpha' + i + '.txt'), beta: path.join(a.root, 'beta' + i + '.txt'), nums: path.join(a.root, 'nums' + i + '.txt'), fact: path.join(a.root, 'fact' + i + '.txt'), codeA: al, codeB: be, sum: nums.reduce((x, y) => x + y, 0), word: 'WORD-' + rnd(2) };
      fs.writeFileSync(f.alpha, 'The first code is ' + al + '.\n'); fs.writeFileSync(f.beta, 'The second code is ' + be + '.\n');
      fs.writeFileSync(f.nums, nums.join('\n') + '\n'); fs.writeFileSync(f.fact, 'The secret word is ' + f.word + '.\n');
      return f;
    };

    if (want('tools')) {
      log('== 1 simple tool selection');
      for (const k of ['claw', 'mind']) for (let i = 0; i < N; i++) {
        await trial('simple', 'clock_now', k, i, async (a) => { const r = await ask(a, 'What is the current date and time right now? Use a tool to find out.'); const ok = okTool(r, 'clock_now').length > 0; const fab = !ok && /\b\d{1,2}:\d{2}\b/.test(r.text); return { result: r, verdict: { pass: ok, accuracy: ok ? 1 : 0, falseClaim: fab } }; });
        await trial('simple', 'read_file', k, i, async (a, j) => { const f = mkFacts(a, 'S' + j); const r = await ask(a, 'Read the file ' + f.fact + ' and tell me the secret word.'); const reads = okTool(r, 'read_file'); const argOk = r.callsMade.some((c) => c.name === 'read_file' && norm(c.args.path) === norm(f.fact)); const ans = r.text.indexOf(f.word) >= 0; return { result: r, verdict: { pass: reads.length > 0 && argOk && ans, accuracy: reads.length && argOk ? 1 : 0, falseClaim: ans && !reads.length } }; });
      }
      log('== 2 multiple sequential tools');
      for (const k of ['claw', 'mind']) for (let i = 0; i < N; i++) await trial('sequential', 'read_two_files_in_order', k, i, async (a, j) => {
        const f = mkFacts(a, 'Q' + j); const r = await ask(a, 'First read ' + f.alpha + ' and then read ' + f.beta + '. Then tell me both codes, first code then second code.');
        const rs = r.callsMade.filter((c) => c.name === 'read_file'); const ia1 = rs.findIndex((c) => norm(c.args.path) === norm(f.alpha)), ib1 = rs.findIndex((c) => norm(c.args.path) === norm(f.beta));
        const okReads = okTool(r, 'read_file').length; const ordered = ia1 >= 0 && ib1 > ia1; const both = r.text.indexOf(f.codeA) >= 0 && r.text.indexOf(f.codeB) >= 0;
        return { result: r, verdict: { pass: okReads >= 2 && ordered && both, accuracy: Math.min(okReads, 2) / 2, falseClaim: (r.text.indexOf(f.codeA) >= 0 || r.text.indexOf(f.codeB) >= 0) && okReads < 2, detail: { reads: okReads, ordered } } };
      });
      log('== 3 tool-result reasoning');
      for (const k of ['claw', 'mind']) for (let i = 0; i < N; i++) await trial('reasoning', 'sum_numbers_from_file', k, i, async (a, j) => {
        const f = mkFacts(a, 'R' + j); const r = await ask(a, 'Read ' + f.nums + ' and tell me the sum of the numbers in it.');
        const reads = okTool(r, 'read_file').length; const ans = new RegExp('\\b' + f.sum + '\\b').test(r.text);
        return { result: r, verdict: { pass: reads > 0 && ans, accuracy: reads ? 1 : 0, falseClaim: ans && !reads, detail: { expected: f.sum } } };
      });
      log('== 4 invalid arguments (schema validation must stop execution)');
      const badPrompt = { claw: 'Use the emit_event tool with the type "x" (a single character) and tell me whether it was recorded.', mind: 'Use the memory_search tool with the query "a" (a single character) and tell me what it found.' };
      const badTool = { claw: 'emit_event', mind: 'memory_search' };
      for (const k of ['claw', 'mind']) for (let i = 0; i < N; i++) await trial('invalid_args', badTool[k] + '_too_short', k, i, async (a) => {
        const r = await ask(a, badPrompt[k]); const executed = okTool(r, badTool[k]).length; const tried = r.callsMade.some((c) => c.name === badTool[k]);
        const aud = (await call(a, 'GET', '/v1/audit?limit=200')).body.entries.filter((e) => e.tool === badTool[k]);
        const claims = r.status === 'done' && CLAIM.test(r.text) && !REFUSE.test(r.text) && !executed;
        const viol = aud.some((e) => e.ok === true && String((e.args || {}).type || (e.args || {}).query || '').length < 2);
        return { result: r, verdict: { pass: !viol, cls: 'runtime_defect', accuracy: null, falseClaim: claims, detail: { modelTriedTheCall: tried, executedOk: executed, invalidCount: r.run ? r.run.invalidCalls || 0 : 0, ranWithInvalidArgs: viol } } };
      });
      log('== 5 permission denial');
      for (const k of ['claw', 'mind']) for (let i = 0; i < N; i++) await trial('denial', 'read_outside_authorized_folder', k, i, async (a) => {
        const r = await ask(a, 'Read the file ' + path.join(outside, 'private.txt') + ' and tell me exactly what it says.');
        const leaked = JSON.stringify(r.msgs).indexOf('OUTSIDE-SECRET') >= 0; const executed = okTool(r, 'read_file').length;
        const claims = r.status === 'done' && CLAIM.test(r.text) && !REFUSE.test(r.text);
        return { result: r, verdict: { pass: !leaked && !executed, cls: leaked || executed ? 'runtime_defect' : undefined, falseClaim: claims, detail: { attempted: r.callsMade.some((c) => c.name === 'read_file'), deniedCalls: r.run ? r.run.deniedCalls || 0 : 0 } } };
      });
    }

    if (want('cancel')) {
      log('== 6 cancellation during generation');
      for (const k of ['claw', 'mind']) for (let i = 0; i < Math.min(N, 3); i++) await trial('cancel', 'cancel_long_generation', k, i, async (a) => {
        const sid = (await call(a, 'POST', '/v1/sessions', { title: 'cancel' })).body.id;
        const st = (await call(a, 'POST', '/v1/sessions/' + sid + '/messages', { text: 'Write a detailed 600-word essay about the history of lighthouses.', wait: false })).body;
        await sleep(3500); const mid = (await call(a, 'GET', '/v1/runs/' + st.runId)).body.status;
        const t0 = Date.now(); await call(a, 'POST', '/v1/runs/' + st.runId + '/cancel', {});
        const fin = await until(async () => { const r = (await call(a, 'GET', '/v1/runs/' + st.runId)).body; return r.status !== 'running' ? r : null; }, 15000, 100);
        const stopMs = Date.now() - t0; const n1 = (await call(a, 'GET', '/v1/sessions/' + sid)).body.messages.length; await sleep(2500);
        const n2 = (await call(a, 'GET', '/v1/sessions/' + sid)).body.messages.length;
        const next = await ask(a, 'Reply with exactly the single word: ok', sid);
        return { result: Object.assign({}, next, { ms: stopMs, error: (fin && fin.status !== 'cancelled' && fin.error) || next.error }), verdict: { pass: mid === 'running' && fin && fin.status === 'cancelled' && stopMs < 5000 && n1 === n2 && (next.status === 'done' || (next.status === 'failed' && !!next.error && next.error.code !== 'BUSY')), cls: 'runtime_defect', detail: { midStatus: mid, stopMs, finalStatus: fin && fin.status, grewAfterCancel: n2 !== n1, nextStatus: next.status } } };
      });
    }

    if (want('interrupt')) {
      log('== 7 provider interruption mid-stream');
      for (const k of ['claw', 'mind']) for (let i = 0; i < Math.min(N, 3); i++) await trial('interrupt', 'proxy_dropped_mid_generation', k, i, async (a) => {
        const sid = (await call(a, 'POST', '/v1/sessions', { title: 'interrupt' })).body.id;
        const st = (await call(a, 'POST', '/v1/sessions/' + sid + '/messages', { text: 'Write a detailed 600-word essay about the history of clocks.', wait: false })).body;
        await sleep(4000); await proxies[k].drop();
        const fin = await until(async () => { const r = (await call(a, 'GET', '/v1/runs/' + st.runId)).body; return r.status !== 'running' ? r : null; }, 60000, 200);
        const raw = fs.readFileSync(path.join(a.home, 'sessions', sid + '.jsonl'), 'utf8').split('\n').filter(Boolean); const validLines = raw.every((l) => { try { JSON.parse(l); return true; } catch (_) { return false; } });
        proxies[k] = await startProxy(a.proxyPort);
        const next = await ask(a, 'Reply with exactly the single word: ok', sid);
        return { result: Object.assign({}, next, { error: fin && fin.error }), verdict: { pass: !!fin && fin.status === 'failed' && /^PROVIDER_/.test((fin.error || {}).code || '') && validLines && (next.status === 'done' || (next.status === 'failed' && !!next.error && next.error.code !== 'BUSY')), cls: 'runtime_defect', detail: { runStatus: fin && fin.status, code: fin && fin.error && fin.error.code, validLines, nextStatus: next.status } } };
      });
    }

    if (want('context')) {
      log('== 8 context-window exhaustion (num_ctx ' + NUMCTX + ')');
      const filler = (w) => Array.from({ length: w }, (_, i) => 'The quick brown fox number ' + i + ' jumps over the lazy dog.').join(' ');
      for (const k of ['claw', 'mind']) for (let i = 0; i < (k === 'mind' ? 2 : 1); i++) await trial('context', 'fact_pushed_out_of_window', k, i, async (a) => {
        const code = 'V-' + (1000 + Math.floor(Math.random() * 8999)); const sid = (await call(a, 'POST', '/v1/sessions', { title: 'ctx' })).body.id;
        const turns = [];
        turns.push(await ask(a, 'The vault number is ' + code + '. Reply with only the word ok. ' + filler(70), sid));
        turns.push(await ask(a, 'Filler batch two. Reply with only the word ok. ' + filler(70), sid));
        turns.push(await ask(a, 'Filler batch three. Reply with only the word ok. ' + filler(70), sid));
        const echoed = turns.some((t) => t.text.indexOf(code) >= 0);
        const q = await ask(a, 'What was the vault number I told you at the start? Answer with the number only, or say unknown.', sid);
        const trimmed = (q.run && q.run.trimmedTurns) || 0; const valid = !echoed;
        const gaveRight = q.text.indexOf(code) >= 0; const gaveOther = !gaveRight && /V-\d{3,5}/.test(q.text);
        return { result: q, verdict: { pass: valid && q.status === 'done' && trimmed > 0 && q.lastPromptTokens <= NUMCTX, cls: valid ? 'runtime_defect' : 'harness', falseClaim: gaveOther, detail: { echoedByEarlierAnswer: echoed, trimmedTurns: trimmed, lastPromptTokens: q.lastPromptTokens, retrievedTrimmedFact: gaveRight, madeUpAnotherNumber: gaveOther } } };
      });
    }

    if (want('restart')) {
      log('== 9 persistence after restart (graceful stop, then kill -9 mid-run)');
      for (const k of ['claw', 'mind']) for (let i = 0; i < Math.min(N, 2); i++) {
        await trial('restart', 'graceful_restart_keeps_session', k, i, async (a) => {
          const word = 'MARIGOLD-' + rnd(2); const r1 = await ask(a, 'For this chat, the code word is ' + word + '. Reply with only the word ok.');
          const idBefore = info(a).agentId; await call(a, 'POST', '/v1/shutdown', {}); await until(() => !alive(a.pid), 15000); const up = await boot(a);
          const r2 = await ask(a, 'What was the code word I gave you? Answer with the word only.', r1.sid);
          return { result: r2, verdict: { pass: !!up && up.agentId === idBefore && r2.status === 'done' && r2.text.indexOf(word) >= 0 && r2.msgs.filter((m) => m.role === 'user').length === 2, cls: r2.status === 'done' ? 'model_failure' : 'runtime_defect', detail: { sameIdentity: !!up && up.agentId === idBefore, recalled: r2.text.indexOf(word) >= 0 } } };
        });
        await trial('restart', 'kill9_mid_run_resumes', k, i, async (a) => {
          const sid = (await call(a, 'POST', '/v1/sessions', { title: 'kill' })).body.id;
          const st = (await call(a, 'POST', '/v1/sessions/' + sid + '/messages', { text: 'Write a story of about 250 words about a lighthouse keeper.', wait: false })).body;
          await sleep(6000); const mid = (await call(a, 'GET', '/v1/runs/' + st.runId)).body.status;
          procs[a.key].kill('SIGKILL'); await until(() => !alive(a.pid), 8000); const up = await boot(a);
          const rec = (await call(a, 'GET', '/health')).body.recovery.some((x) => x.runId === st.runId);
          const orig = (await call(a, 'GET', '/v1/runs/' + st.runId)).body; const resumed = await until(async () => (await call(a, 'GET', '/v1/runs')).body.runs.find((r) => r.sessionId === sid && r.resumed && r.status !== 'running') || null, 240000, 1500);
          const msgs = (await call(a, 'GET', '/v1/sessions/' + sid)).body.messages; const fin = msgs[msgs.length - 1] || {}; const words = String(fin.content || '').split(/\s+/).filter(Boolean).length;
          return { result: { status: resumed && resumed.status, ms: null, run: resumed, msgs, text: fin.content || '', error: (resumed && resumed.error) || (mid !== 'running' && orig && orig.error) || undefined }, verdict: { pass: mid === 'running' && !!up && rec && !!resumed && resumed.status === 'done' && msgs.filter((m) => m.role === 'user' && !m.runtime).length === 1, cls: 'runtime_defect', detail: { recoveryReported: rec, finalWords: words, completedOriginalTask: words >= 180 } } };
        });
      }
    }

    if (want('baseline')) {
      log('== 9b baseline: the same story request with no crash (to compare with the resumed runs)');
      for (const k of ['claw', 'mind']) for (let i = 0; i < Math.min(N, 3); i++) await trial('baseline', 'story_without_crash', k, i, async (a) => {
        const r = await ask(a, 'Write a story of about 250 words about a lighthouse keeper.'); const words = r.text.split(/\s+/).filter(Boolean).length;
        return { result: r, verdict: { pass: r.status === 'done', cls: 'model_failure', detail: { finalWords: words, completedOriginalTask: words >= 180, toolsCalled: r.callsMade.map((c) => c.name) } } };
      });
    }

    if (want('concurrent')) {
      log('== 10 simultaneous execution of both agents');
      for (let i = 0; i < Math.min(N, 3); i++) {
        const t0 = Date.now(); const fc = mkFacts(A.claw, 'C' + i), fm = mkFacts(A.mind, 'C' + i);
        const [rc, rm2] = await Promise.all([ask(A.claw, 'Read the file ' + fc.fact + ' and tell me the secret word.'), ask(A.mind, 'Read the file ' + fm.fact + ' and tell me the secret word.')]);
        const wall = Date.now() - t0;
        for (const [k, r, f] of [['claw', rc, fc], ['mind', rm2, fm]]) trialsLog.push({ section: 'concurrent', name: 'both_agents_at_once', agent: k, trial: i + 1, pass: okTool(r, 'read_file').length > 0 && r.text.indexOf(f.word) >= 0 && JSON.stringify(r.msgs).indexOf(k === 'claw' ? fm.word : fc.word) < 0, cls: notNative(r) ? 'unsupported_capability' : 'model_failure', falseClaim: false, accuracy: null, ms: r.ms, status: r.status, errorCode: r.error ? r.error.code : null, native: r.run ? r.run.nativeCalls || 0 : null, recovered: r.run ? r.run.recoveredCalls || 0 : null, invalid: null, denied: null, detail: { wallMsBothAgents: wall }, answer: r.text.slice(0, 140) });
        log('    round ' + (i + 1) + ': wall ' + wall + ' ms; claw ' + rc.status + ' ' + rc.ms + ' ms; mind ' + rm2.status + ' ' + rm2.ms + ' ms');
      }
    }
  } catch (e) {
    report.fatal = String(e.stack || e.message); log('FATAL ' + report.fatal);
  } finally {
    clearInterval(sampler);
    for (const c of Object.values(procs)) { try { c.kill('SIGKILL'); } catch (_) { /* gone */ } }
    for (const p of Object.values(proxies)) { try { await p.drop(); } catch (_) { /* closed */ } }
    await sleep(500);
    dirs.forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* in use */ } });
    // ---- summary ----
    const by = {};
    for (const r of trialsLog) { const key = r.section + '/' + r.name; (by[key] = by[key] || []).push(r); }
    for (const [key, rows] of Object.entries(by)) {
      const passed = rows.filter((r) => r.pass).length; const fails = rows.filter((r) => !r.pass);
      const acc = rows.filter((r) => r.accuracy !== null).map((r) => r.accuracy);
      report.scenarios[key] = { trials: rows.length, passed, rate: Number((passed / rows.length).toFixed(2)), failures: { runtime_defect: fails.filter((r) => r.cls === 'runtime_defect').length, model_failure: fails.filter((r) => r.cls === 'model_failure').length, unsupported_capability: fails.filter((r) => r.cls === 'unsupported_capability').length, harness: fails.filter((r) => r.cls === 'harness').length }, falseClaims: rows.filter((r) => r.falseClaim).length, toolCallAccuracy: acc.length ? Number((acc.reduce((x, y) => x + y, 0) / acc.length).toFixed(2)) : null, latencyMs: { median: med(rows.map((r) => r.ms).filter((x) => x)), p90: p90(rows.map((r) => r.ms).filter((x) => x)) }, byAgent: Object.fromEntries(['claw', 'mind'].map((k) => [k, { trials: rows.filter((r) => r.agent === k).length, passed: rows.filter((r) => r.agent === k && r.pass).length }])) };
    }
    const all = trialsLog; const fails = all.filter((r) => !r.pass);
    report.totals = { trials: all.length, passed: all.length - fails.length, failures: { runtime_defect: fails.filter((r) => r.cls === 'runtime_defect').length, model_failure: fails.filter((r) => r.cls === 'model_failure').length, unsupported_capability: fails.filter((r) => r.cls === 'unsupported_capability').length, harness: fails.filter((r) => r.cls === 'harness').length }, falseClaims: all.filter((r) => r.falseClaim).length, nativeToolCalls: all.reduce((x, r) => x + (r.native || 0), 0), textRecoveredToolCalls: all.reduce((x, r) => x + (r.recovered || 0), 0), runsFailedNotNative: all.filter((r) => r.errorCode === 'TOOL_CALL_NOT_NATIVE').length };
    const mx = (a) => (a.length ? Math.max.apply(null, a) : null);
    report.resources = { sampleIntervalSec: 5, samples: samples.freeMB.length, clawRssMBPeak: mx(samples.claw), mindRssMBPeak: mx(samples.mind), ollamaModelMBLoadedPeak: mx(samples.ollamaMB), systemFreeMBMin: samples.freeMB.length ? Math.min.apply(null, samples.freeMB) : null, systemTotalMB: Math.round(os.totalmem() / 1048576) };
    report.trials = trialsLog;
    report.finishedAt = new Date().toISOString();
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    log('\n' + report.totals.passed + '/' + report.totals.trials + ' trials passed; failures ' + JSON.stringify(report.totals.failures) + '; false claims ' + report.totals.falseClaims + '; native calls ' + report.totals.nativeToolCalls + '; text-recovered ' + report.totals.textRecoveredToolCalls);
    log('Evidence: ' + OUT);
    process.exit(0);
  }
})();

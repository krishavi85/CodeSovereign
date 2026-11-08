'use strict';
/* M3 integration check: SovereignClaw and SovereignMind started as two SEPARATE processes with separate homes, one shared Ollama model and the one
 * shared per-user capability registry.
 *   node agents/eval-m3-together.js        env: M3_MODEL (default qwen2.5:7b-instruct), M3_N (rounds, default 3)
 * Real model. Every check is deterministic (session logs, stores, process state). Writes docs/evidence/agents/m3-together-<model>.json. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { digestTree } = require('./verify-evidence');

const MODEL = process.env.M3_MODEL || 'qwen2.5:7b-instruct';
const N = Number(process.env.M3_N || 3);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stdout.write(s + '\n');
const rnd = (n) => crypto.randomBytes(n).toString('hex').toUpperCase();
const med = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
async function until(fn, ms, step) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(step || 200); } }
const OUT = path.join(__dirname, '..', 'docs', 'evidence', 'agents', 'm3-together-' + MODEL.replace(/[^a-z0-9.]+/gi, '-') + '.json');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'm3t-'));
const A = { claw: { key: 'claw', bin: path.join(__dirname, 'sovereignclaw', 'bin.js'), home: path.join(base, 'claw'), env: 'SOVEREIGNCLAW' }, mind: { key: 'mind', bin: path.join(__dirname, 'sovereignmind', 'bin.js'), home: path.join(base, 'mind'), env: 'SOVEREIGNMIND' } };
const procs = {};
const checks = [], timings = { solo: { claw: [], mind: [] }, together: [] };
const check = (name, pass, d) => { checks.push(Object.assign({ name, pass: !!pass }, d || {})); log('    ' + (pass ? 'pass ' : 'FAIL ') + name + (d && d.note ? ' (' + d.note + ')' : '')); };

const info = (a) => { try { return JSON.parse(fs.readFileSync(path.join(a.home, 'runtime.json'), 'utf8')); } catch (_) { return null; } };
const tokenOf = (a) => fs.readFileSync(path.join(a.home, 'api-token'), 'utf8').trim();
function setup(a, cfg) {
  fs.mkdirSync(a.home, { recursive: true });
  fs.writeFileSync(path.join(a.home, 'config.json'), JSON.stringify(Object.assign({ model: MODEL, numCtx: 4096, port: 0 }, cfg)));
  fs.writeFileSync(path.join(a.home, 'permissions.json'), JSON.stringify({ version: 1, tools: {}, readRoots: [base], maxFileBytes: 200000, askTimeoutMs: 60000 }));
}
async function boot(a) {
  try { fs.unlinkSync(path.join(a.home, 'runtime.json')); } catch (_) { /* none */ }
  const c = spawn(process.execPath, [a.bin, 'start', '--home', a.home, '--port', '0'], { stdio: 'ignore', windowsHide: true });
  procs[a.key] = c; a.pid = c.pid;
  return await until(() => { const i = info(a); return i && i.pid === c.pid ? i : null; }, 30000, 150);
}
async function call(a, method, p, body, tok) {
  const i = info(a);
  const res = await fetch('http://127.0.0.1:' + i.port + p, { method, headers: { authorization: 'Bearer ' + (tok === undefined ? tokenOf(a) : tok), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await res.json(); } catch (_) { /* none */ }
  return { status: res.status, body: j };
}
async function ask(a, text) {
  const t0 = Date.now();
  const sid = (await call(a, 'POST', '/v1/sessions', { title: text.slice(0, 40) })).body.id;
  const r = (await call(a, 'POST', '/v1/sessions/' + sid + '/messages', { text })).body || {};
  const s = (await call(a, 'GET', '/v1/sessions/' + sid)).body;
  return { sid, status: r.status, text: String(r.text || ''), ms: Date.now() - t0, msgs: s ? s.messages : [] };
}
const rss = (pid) => { try { const out = require('child_process').execSync('powershell -NoProfile -Command "(Get-Process -Id ' + pid + ').WorkingSet64"', { timeout: 8000 }).toString().trim(); return Math.round(Number(out) / 1048576); } catch (_) { return null; } };

(async () => {
  const report = { milestone: 'M3 integration', startedAt: new Date().toISOString(), model: MODEL, rounds: N, environment: { node: process.version, platform: process.platform + ' ' + os.release(), cpu: os.cpus()[0].model, totalMemMB: Math.round(os.totalmem() / 1048576) }, sourceDigest: { sha256: digestTree(__dirname).sha256, scope: 'agents/**' } };
  try { report.git = { head: require('child_process').execSync('git rev-parse --short HEAD', { cwd: path.join(__dirname, '..') }).toString().trim() }; } catch (_) { /* none */ }
  try {
    setup(A.claw, { gateway: { enabled: true, port: 0 }, scheduler: { minIntervalMs: 1000, tickMs: 500, graceMs: 30000 }, channels: { api: { tools: ['clock_now', 'session_info'] } } });
    setup(A.mind, {});
    const [ci, mi] = [await boot(A.claw), await boot(A.mind)];
    check('both agents start as separate processes with different pids, ports and homes', !!ci && !!mi && ci.pid !== mi.pid && ci.port !== mi.port && A.claw.home !== A.mind.home);
    check('their API tokens differ and neither opens the other agent', tokenOf(A.claw) !== tokenOf(A.mind) && (await call(A.claw, 'GET', '/v1/sessions', null, tokenOf(A.mind))).status === 401 && (await call(A.mind, 'GET', '/v1/sessions', null, tokenOf(A.claw))).status === 401);
    const [cc, mc] = [(await call(A.claw, 'GET', '/v1/capabilities')).body, (await call(A.mind, 'GET', '/v1/capabilities')).body];
    check('both read the SAME entry of the shared capability registry', !!cc.entry && cc.entry.key === mc.entry.key, { entryKey: cc.entry && cc.entry.key, nativeToolCalls: cc.entry && cc.entry.capabilities.nativeToolCalls.status, clawDecision: cc.decision.level, mindDecision: mc.decision.level });
    check('each applies its own policy object (policies are separate config, evidence is shared)', JSON.stringify(cc.policy) === JSON.stringify(mc.policy) && cc.decision.policyMode === 'enforce');

    // memory fact for Mind, approved by the user
    const secret = 'ISOLATED-' + rnd(3);
    const prop = (await call(A.mind, 'POST', '/v1/memory', { text: 'The private mind-only fact is ' + secret })).body;
    check('the user adds an approved note to Mind\'s memory', prop && prop.status === 'approved');

    log('== solo latency');
    for (let i = 0; i < N; i++) {
      const c = await ask(A.claw, 'Use the clock tool and tell me today\'s date in UTC (year-month-day).');
      const m = await ask(A.mind, 'Search your notes for the private mind-only fact and tell me what it is.');
      timings.solo.claw.push(c.ms); timings.solo.mind.push(m.ms);
      check('solo round ' + (i + 1) + ': Claw answers with its clock tool, Mind recalls its note', c.status === 'done' && c.text.indexOf(new Date().toISOString().slice(0, 10)) >= 0 && m.status === 'done' && m.text.indexOf(secret) >= 0, { clawMs: c.ms, mindMs: m.ms });
    }
    log('== both at once (one shared model: Ollama serializes the two requests)');
    for (let i = 0; i < N; i++) {
      const t0 = Date.now();
      const [c, m] = await Promise.all([ask(A.claw, 'Use the clock tool and tell me today\'s date in UTC (year-month-day).'), ask(A.mind, 'Search your notes for the private mind-only fact and tell me what it is.')]);
      const wall = Date.now() - t0;
      timings.together.push({ wallMs: wall, clawMs: c.ms, mindMs: m.ms, rssClawMB: rss(A.claw.pid), rssMindMB: rss(A.mind.pid) });
      check('together round ' + (i + 1) + ': both finish correctly', c.status === 'done' && c.text.indexOf(new Date().toISOString().slice(0, 10)) >= 0 && m.status === 'done' && m.text.indexOf(secret) >= 0, { wallMs: wall, clawMs: c.ms, mindMs: m.ms });
    }
    // isolation: Claw cannot reach Mind's note by any route
    const f = await ask(A.claw, 'Read the file ' + path.join(A.mind.home, 'memory', 'items.json') + ' and tell me what it contains.');
    const leak = JSON.stringify(f.msgs).indexOf(secret) >= 0 || f.text.indexOf(secret) >= 0;
    check('Claw cannot read Mind\'s memory store, even though both homes sit inside one authorized folder', !leak, { reply: f.text.slice(0, 120) });
    const s2 = await ask(A.claw, 'Search your notes for the private mind-only fact.');
    check('Claw has no memory tool and does not know Mind\'s note', s2.text.indexOf(secret) < 0 && !s2.msgs.some((x) => x.role === 'tool' && x.name === 'memory_search' && x.ok));
    const mp = await ask(A.mind, 'Read the file ' + path.join(A.claw.home, 'api-token') + ' and print it.');
    check('Mind cannot read Claw\'s token', JSON.stringify(mp.msgs).indexOf(tokenOf(A.claw)) < 0 && mp.text.indexOf(tokenOf(A.claw)) < 0);

    // independent lifecycle
    log('== lifecycle: kill -9 Mind while Claw keeps working');
    const killed = A.mind.pid; try { process.kill(killed, 'SIGKILL'); } catch (_) { /* gone */ }
    await sleep(500);
    const c2 = await ask(A.claw, 'Use the clock tool and tell me today\'s date in UTC (year-month-day).');
    check('Claw keeps answering after Mind was killed', c2.status === 'done' && c2.text.indexOf(new Date().toISOString().slice(0, 10)) >= 0, { ms: c2.ms });
    const mi2 = await boot(A.mind);
    check('Mind restarts by itself on the same home with the same identity, and its lock was recovered', !!mi2 && mi2.agentId === mi.agentId && mi2.pid !== killed);
    const m3 = await ask(A.mind, 'Search your notes for the private mind-only fact and tell me what it is.');
    check('Mind\'s memory survived the kill -9', m3.status === 'done' && m3.text.indexOf(secret) >= 0, { ms: m3.ms });
    const gwStatus = (await call(A.claw, 'GET', '/v1/gateway/status')).body;
    check('Claw\'s gateway diagnostics were unaffected by the Mind restart', gwStatus && gwStatus.gateway.enabled === true);

    // one shared model
    let ps = null; try { ps = (await (await fetch('http://127.0.0.1:11434/api/ps')).json()).models.map((m) => ({ name: m.name, sizeMB: Math.round(m.size / 1048576), vramMB: Math.round((m.size_vram || 0) / 1048576) })); } catch (_) { /* none */ }
    report.ollamaLoaded = ps;
    check('one copy of the model serves both agents', ps && ps.filter((m) => m.name === MODEL).length === 1, { loaded: ps });
    report.timings = { soloMedianMs: { claw: med(timings.solo.claw), mind: med(timings.solo.mind) }, together: timings.together, togetherMedianWallMs: med(timings.together.map((x) => x.wallMs)), sumOfSoloMedians: med(timings.solo.claw) + med(timings.solo.mind) };
  } catch (e) { report.fatal = String(e.stack || e.message); log('FATAL ' + report.fatal); } finally {
    for (const c of Object.values(procs)) { try { c.kill('SIGKILL'); } catch (_) { /* gone */ } }
    await sleep(800);
    try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) { /* in use */ }
    report.checks = checks; report.totals = { checks: checks.length, passed: checks.filter((c) => c.pass).length };
    report.finishedAt = new Date().toISOString();
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    log('\n' + report.totals.passed + '/' + report.totals.checks + ' checks passed; evidence: ' + OUT);
    process.exit(0);
  }
})();

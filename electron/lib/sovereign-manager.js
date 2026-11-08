'use strict';
/*
 * sovereign-manager.js: main-process lifecycle and chat bridge for the two Sovereign agents (SovereignMind, SovereignClaw).
 * Pure Node (no Electron API); driven over IPC from main.js. The page never runs a command and never sees a credential.
 *
 *  - Each agent is the headless service in agents/<name>/bin.js, started as a child of the app with `start --home H --port P` (Electron utilityProcess in the
 *    app, so no system Node is needed and the runAsNode fuse can stay off). It ends with the app.
 *  - The agent's own home folder holds runtime.json (pid, port) and the owner/API tokens. The manager reads the token from there at call time
 *    and uses it only for loopback requests; no token, token path or home path is ever returned to the caller.
 *  - Answers are returned in the M3.16 shape: { modelText, runtimeNotes[] } (never the legacy `text`), so the page can show the model's words and
 *    the runtime's notes as separate things.
 *  - Experimental: every call except status is refused unless enabled() says so. The agents run as the signed-in Windows user; this is NOT OS isolation.
 */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const AGENTS = {
  sovereignmind: { label: 'SovereignMind', bin: ['sovereignmind', 'bin.js'], port: 47602, chat: true },
  sovereignclaw: { label: 'SovereignClaw', bin: ['sovereignclaw', 'bin.js'], port: 47601, chat: false }
};
const SESSION_ID = /^[A-Za-z0-9_-]{1,80}$/;

function createManager(o) {
  o = o || {};
  const agentsDir = o.agentsDir || path.join(__dirname, '..', '..', 'agents');
  const baseHome = o.baseHome;
  if (!baseHome) throw new Error('baseHome is required');
  const enabled = o.enabled || (() => false);
  // launch(binPath, args, env) -> { pid, kill() }. In the app this is Electron's utilityProcess (it works with the runAsNode fuse off); tests use plain Node.
  const launch = o.launch || ((bin, args, env) => { const c = cp.spawn(process.execPath, [bin].concat(args), { env, stdio: 'ignore', windowsHide: true }); return { pid: c.pid, kill: () => { try { c.kill(); } catch (_) { /* gone */ } } }; });
  const procs = new Map(); // agents this manager started (an agent the user started elsewhere is still controlled through its API)
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fetchFn = o.fetch || fetch;
  const pidAlive = o.pidAlive || ((pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } });
  const timeoutMs = o.timeoutMs || 20000;
  const ports = Object.assign({}, o.ports);

  const spec = (name) => { if (!Object.prototype.hasOwnProperty.call(AGENTS, name)) throw new Error('unknown agent'); return AGENTS[name]; };
  const homeOf = (name) => path.join(baseHome, spec(name).bin[0]);
  const binOf = (name) => path.join(agentsDir, ...spec(name).bin);
  const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
  const readTok = (name) => { for (const f of ['owner-token', 'api-token']) { try { const t = fs.readFileSync(path.join(homeOf(name), f), 'utf8').trim(); if (t) return t; } catch (_) { /* next */ } } return ''; };
  const need = () => { if (!enabled()) throw new Error('The experimental Sovereign agents are turned off. Turn them on in Settings, Agents.'); };

  async function http(name, method, p, body, ms) {
    const info = readJson(path.join(homeOf(name), 'runtime.json'));
    if (!info || !pidAlive(info.pid)) throw new Error(spec(name).label + ' is not running');
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), ms || 15000);
    try {
      const r = await fetchFn('http://127.0.0.1:' + info.port + p, { method, signal: ctl.signal, headers: { authorization: 'Bearer ' + readTok(name), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      let j = null; try { j = await r.json(); } catch (_) { /* no body */ }
      if (!r.ok) throw new Error((j && j.error && (j.error.message || j.error)) || ('request failed (' + r.status + ')'));
      return j;
    } finally { clearTimeout(timer); }
  }

  // -> { name, label, state: 'not_installed'|'stopped'|'running'|'unhealthy', pid?, port?, model?, modelServer?: 'reachable'|'unreachable'|'unknown', reason? }
  async function status(name) {
    const s = spec(name), base = { name, label: s.label, enabled: !!enabled() };
    if (!fs.existsSync(binOf(name))) return Object.assign(base, { state: 'not_installed', reason: 'The agent files are not part of this build.' });
    const info = readJson(path.join(homeOf(name), 'runtime.json'));
    if (!info || !pidAlive(info.pid)) return Object.assign(base, { state: 'stopped' });
    try {
      const h = await http(name, 'GET', '/health', null, 4000);
      const prov = h && h.provider;
      const reach = prov && typeof prov === 'object' ? (prov.ok === false || prov.reachable === false ? 'unreachable' : (prov.ok === true || prov.reachable === true ? 'reachable' : 'unknown')) : 'unknown';
      return Object.assign(base, { state: h && h.ready === false ? 'unhealthy' : 'running', pid: info.pid, port: info.port, model: h && h.model, modelServer: reach, sessions: h && h.sessions, reason: h && h.ready === false ? 'The agent is still starting or not ready.' : undefined });
    } catch (e) { return Object.assign(base, { state: 'unhealthy', pid: info.pid, port: info.port, reason: 'The agent process is running but did not answer: ' + String(e.message).slice(0, 120) }); }
  }

  async function start(name) {
    need(); const s = spec(name);
    if (!fs.existsSync(binOf(name))) throw new Error(s.label + ' is not part of this build');
    const cur = await status(name);
    if (cur.state === 'running') return cur;
    fs.mkdirSync(homeOf(name), { recursive: true });
    const env = Object.assign({}, process.env, o.env || {});
    // the agent is a child of the app: it ends with the app instead of lingering as an orphaned service
    const h = launch(binOf(name), ['start', '--home', homeOf(name), '--port', String(ports[name] || s.port)], env);
    procs.set(name, h);
    const until = Date.now() + timeoutMs;
    let st = cur;
    while (Date.now() < until) {
      await sleep(150);
      st = await status(name);
      if (st.state === 'running') return st;
      if (st.state === 'stopped' && h && h.exited) break;
    }
    try { h.kill(); } catch (_) { /* gone */ } procs.delete(name);
    throw new Error(s.label + ' did not become ready (last state: ' + st.state + '). See its log in the agent folder.');
  }

  async function stop(name) {
    need(); spec(name);
    const info = readJson(path.join(homeOf(name), 'runtime.json'));
    if (info && pidAlive(info.pid)) {
      try { await http(name, 'POST', '/v1/shutdown', {}, 5000); } catch (_) { /* fall back to ending the process */ }
      for (let i = 0; i < 40 && pidAlive(info.pid); i++) await sleep(100);
      if (pidAlive(info.pid)) { const h = procs.get(name); if (h) h.kill(); else { try { process.kill(info.pid); } catch (_) { /* gone */ } } }
    }
    procs.delete(name);
    return status(name);
  }

  function shutdown() { for (const h of procs.values()) { try { h.kill(); } catch (_) { /* gone */ } } procs.clear(); }

  const chatOnly = (name) => { if (!spec(name).chat) throw new Error(spec(name).label + ' has no chat in this version'); };
  const sid = (v) => { if (typeof v !== 'string' || !SESSION_ID.test(v)) throw new Error('bad session id'); return v; };
  // only whitelisted fields leave this module
  const pickSession = (s) => ({ id: s.id, title: s.title, updatedAt: s.updatedAt || s.createdAt || null });
  const pickNote = (n) => ({ kind: String(n.kind), source: 'runtime', text: String(n.text) });

  async function sessions(name) { need(); chatOnly(name); const j = await http(name, 'GET', '/v1/sessions'); return (j.sessions || []).map(pickSession); }
  async function createSession(name, title) { need(); chatOnly(name); const j = await http(name, 'POST', '/v1/sessions', { title: String(title || 'New chat').slice(0, 80) }); return pickSession(j); }
  async function transcript(name, id) {
    need(); chatOnly(name);
    const j = await http(name, 'GET', '/v1/sessions/' + sid(id) + '/transcript');
    return (j.transcript || []).map((e) => e.role === 'assistant' ? { role: 'assistant', modelText: String(e.modelText || ''), runtimeNotes: (e.runtimeNotes || []).filter((n) => n && n.source === 'runtime').map(pickNote) } : { role: e.role, text: String(e.text || '') });
  }
  // -> { status, runId, modelText, runtimeNotes[], error? }. The legacy `text` field is never read.
  async function send(name, id, text) {
    need(); chatOnly(name);
    if (typeof text !== 'string' || !text.trim() || text.length > 20000) throw new Error('A message of 1 to 20000 characters is required');
    const r = await http(name, 'POST', '/v1/sessions/' + sid(id) + '/messages', { text }, 10 * 60 * 1000);
    const a = r && r.answer;
    return { status: r && r.status, runId: r && r.runId, modelText: a ? String(a.modelText || '') : '', runtimeNotes: a && Array.isArray(a.runtimeNotes) ? a.runtimeNotes.filter((n) => n && n.source === 'runtime').map(pickNote) : [], error: r && r.error ? { code: r.error.code, message: String(r.error.message || '').slice(0, 300) } : null };
  }
  async function cancel(name, runId) { need(); chatOnly(name); if (typeof runId !== 'string' || !/^run-[a-f0-9]{16}$/.test(runId)) throw new Error('bad run id'); return http(name, 'POST', '/v1/runs/' + runId + '/cancel', {}); }

  return { AGENTS, status, start, stop, shutdown, sessions, createSession, transcript, send, cancel };
}

module.exports = { createManager, AGENTS };

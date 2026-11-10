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
const os = require('os');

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
  const launch = o.launch || ((bin, args, env, opt) => { const c = cp.spawn(process.execPath, [bin].concat(args), { env, stdio: ['ignore', opt && opt.pipe ? 'pipe' : 'ignore', 'ignore'], windowsHide: true }); return { pid: c.pid, exited: false, kill: () => { try { c.kill(); } catch (_) { /* gone */ } }, onData: (cb) => { if (c.stdout) c.stdout.on('data', (d) => cb(String(d))); } }; });
  const procs = new Map(); // agents this manager started (an agent the user started elsewhere is still controlled through its API)
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fetchFn = o.fetch || fetch;
  const pidAlive = o.pidAlive || ((pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } });
  const timeoutMs = o.timeoutMs || 20000;
  const ports = o.ports || {}; // read at start time, so a caller may fill it in later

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

  async function start(name, opt) {
    need(); const s = spec(name);
    if (s.chat && !(opt && opt.skipRevalidate)) { const c = readCfg(name); if (c.appFileAccess === true && c.fileWrite && c.fileWrite.enabled === true) { const v = validateFolder(c.fileWrite.workspace); if (!v.ok || v.real.toLowerCase() !== String(c.fileWrite.workspace).toLowerCase()) { const next = Object.assign({}, c, { fileWrite: Object.assign({}, c.fileWrite, { enabled: false }), appFileAccess: false, appFileAccessNotice: 'File access was switched off because the write folder is no longer valid: ' + (v.ok ? 'its location changed' : v.problems.join(' ')) }); delete next.authz; writeCfg(name, next); } } }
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
    // the last line of the agent's own log helps explain why (the agent folder path is replaced, so no path reaches the page)
    let why = ''; try { const lines = fs.readFileSync(path.join(homeOf(name), 'logs', 'agent.log'), 'utf8').trim().split(/\r?\n/); why = lines[lines.length - 1].split(homeOf(name)).join('<agent folder>').slice(0, 300); } catch (_) { /* no log yet */ }
    throw new Error(s.label + ' did not become ready (last state: ' + st.state + ').' + (why ? ' Last log line: ' + why : ' See its log in the agent folder.'));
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



  /* ---------------- file access (SovereignMind write folder) ---------------- */
  // Off by default. The person picks ONE folder (native dialog in the main process; the page never supplies a path). Enabling writes the agent's own config:
  //   fileWrite: targetMode 'ids' (the model can only name application-issued target ids taken from files the USER named, all inside the folder), the existing broker, no overwrite tool;
  //   authz: a grant for the two create tools on that folder only, approval 'required' (each write goes through the operation-bound approval panel).
  // Application-level controls only: the agent, broker and panel run as the signed-in Windows user. This is not OS isolation.
  // The file broker runs under Node's permission model, so it needs a real Node.js (22 or newer). Under plain Node that is the current executable; inside the app it is the
  // node on this computer (never Electron's own executable). Not found: file access cannot be enabled, with a clear reason. There is no fallback to direct writes.
  function findNode() {
    if (o.nodeForBroker) return o.nodeForBroker();
    if (!process.versions.electron) return { ok: true, path: process.execPath };
    const r = cp.spawnSync(process.platform === 'win32' ? 'where' : 'which', ['node'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    for (const line of String(r.stdout || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
      if (!path.isAbsolute(line) || !/node(\.exe)?$/i.test(line)) continue;
      const v = cp.spawnSync(line, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      const m = /^v(\d+)\./.exec(String(v.stdout || '').trim());
      if (m && Number(m[1]) >= 22) return { ok: true, path: line, version: String(v.stdout).trim() };
    }
    return { ok: false, reason: 'File access needs Node.js 22 or newer installed on this computer (the file broker runs under Node\'s permission model). Install Node.js, then try again.' };
  }
  const cfgFile = (name) => path.join(homeOf(name), 'config.json');
  const readCfg = (name) => readJson(cfgFile(name)) || {};
  const writeCfg = (name, c) => { fs.mkdirSync(homeOf(name), { recursive: true }); const tmpf = cfgFile(name) + '.tmp-' + process.pid; fs.writeFileSync(tmpf, JSON.stringify(c, null, 2), { mode: 0o600 }); fs.renameSync(tmpf, cfgFile(name)); };
  const WRITE_TOOLS = ['write_workspace_file', 'write_workspace_files'];
  const EXT = ['.txt', '.md', '.json', '.csv'], MAX_BYTES = 65536;
  const fwd = (p) => String(p).replace(/\\/g, '/');
  const under = (a, b) => { const r = path.relative(a, b); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

  // -> { ok, real?, items?, problems: [] }. Refuses broad, system, profile and application folders. The agent checks again when it starts (a failed check disables writing; there is no fallback).
  function validateFolder(folder) {
    const problems = [];
    if (typeof folder !== 'string' || !path.isAbsolute(folder) || /^[\\/]{2}/.test(folder)) return { ok: false, problems: ['Choose a folder on a local drive.'] };
    let real;
    try { real = fs.realpathSync.native(folder); if (!fs.statSync(real).isDirectory()) return { ok: false, problems: ['That is not a folder.'] }; } catch (_) { return { ok: false, problems: ['That folder does not exist or cannot be read.'] }; }
    if (path.dirname(real) === real) problems.push('A whole drive cannot be the write folder.');
    const env = process.env, hm = os.homedir();
    const banned = [env.SystemRoot, env.windir, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData, path.dirname(hm), hm, env.APPDATA, env.LOCALAPPDATA, path.join(hm, 'Desktop'), path.join(hm, 'Documents'), path.join(hm, 'Downloads')].filter(Boolean);
    const contains = [];
    for (const b of banned) { let rb; try { rb = fs.realpathSync.native(b); } catch (_) { rb = path.resolve(b); } if (real.toLowerCase() === rb.toLowerCase()) problems.push('Choose a dedicated sub-folder, not ' + rb + ' itself.'); else if (rb.toLowerCase().startsWith(real.toLowerCase() + path.sep)) contains.push(path.basename(rb)); }
    if (contains.length) problems.push('That folder is too broad: it contains protected folders (' + Array.from(new Set(contains)).join(', ') + '). Choose a dedicated sub-folder instead.');
    for (const sys of [env.SystemRoot, env.windir, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData].filter(Boolean)) { let rs; try { rs = fs.realpathSync.native(sys); } catch (_) { rs = path.resolve(sys); } if (under(rs, real) && real.toLowerCase() !== rs.toLowerCase()) problems.push('Folders inside ' + rs + ' are not allowed.'); }
    const appDir = path.resolve(agentsDir, '..');
    for (const guarded of [appDir, baseHome]) { let g; try { g = fs.realpathSync.native(guarded); } catch (_) { g = path.resolve(guarded); } if (under(real, g) || under(g, real)) problems.push('That folder overlaps the application or its agent data.'); }
    let items = 0; try { items = fs.readdirSync(real).length; } catch (_) { problems.push('That folder cannot be read.'); }
    return { ok: problems.length === 0, real, items, problems };
  }

  // -> the file-access state for the page: never a token; the folder path is the person's own choice and is shown to them.
  async function fileAccess(name) {
    chatOnly(name);
    const c = readCfg(name), fw = c.fileWrite || {};
    const out = { enabled: fw.enabled === true && c.appFileAccess === true, workspace: fw.enabled === true && c.appFileAccess === true ? String(fw.workspace || '') : null, extensions: EXT.slice(), maxBytes: MAX_BYTES, overwrite: false, mode: 'application-level controls; runs as your Windows account; not OS isolation', presenter: presenterOk(name), notice: c.appFileAccessNotice || null, customPolicy: !!(c.authz && c.appFileAccess !== true), live: null };
    try { const st = await status(name); if (st.state === 'running') { const j = await http(name, 'GET', '/v1/files/status', null, 4000); out.live = j.enabled === true && WRITE_TOOLS.every((t) => (j.tools || []).includes(t)) && !!(j.broker && j.broker.running && j.broker.confined) && !j.error; if (j.error) out.problem = String(j.error).slice(0, 200); else if (j.enabled && !(j.broker && j.broker.running)) out.problem = 'the file broker is not running'; else if (j.enabled && !(j.broker && j.broker.confined)) out.problem = 'the file broker is not confined'; } } catch (_) { /* not running */ }
    return out;
  }

  // The default wait for an approval is 2 minutes, which a first-time user can easily miss. App-managed file access waits 5 minutes (still bounded, still single-use, and an expired request is declined, never approved).
  function ensureAskTimeout(name) {
    const pf = path.join(homeOf(name), 'permissions.json');
    const p = readJson(pf) || { version: 1, tools: {}, readRoots: [] };
    if (!(Number(p.askTimeoutMs) >= 300000)) { p.askTimeoutMs = 300000; const tmpf = pf + '.tmp-' + process.pid; fs.writeFileSync(tmpf, JSON.stringify(p, null, 2), { mode: 0o600 }); fs.renameSync(tmpf, pf); }
  }
  async function restartIfRunning(name) { const st = await status(name); if (st.state === 'running') { await stop(name); await start(name, { skipRevalidate: true }); } }

  async function enableFileAccess(name, folder) {
    need(); chatOnly(name);
    const c = readCfg(name);
    if (c.authz && c.appFileAccess !== true) throw new Error('This agent already has its own authorization policy. The app will not change it.');
    if (!presenterOk(name)) throw new Error('Set up approvals first: every write needs an approval in the approval window.');
    const v = validateFolder(folder);
    if (!v.ok) throw new Error(v.problems.join(' '));
    const nd = findNode();
    if (!nd.ok) throw new Error(nd.reason);
    const prev = JSON.stringify(c);
    const ws = fwd(v.real);
    const next = Object.assign({}, c, {
      appFileAccess: true, appFileAccessNotice: undefined,
      fileWrite: { enabled: true, workspace: v.real, maxBytes: MAX_BYTES, extensions: EXT, targetMode: 'ids', allowBatch: true, broker: { nodePath: nd.path } },
      authz: { version: 1, user: 'owner', agents: ['sovereignmind'], sandbox: { effects: ['file'] }, workspace: { roots: [v.real], hosts: [] }, grants: WRITE_TOOLS.map((t) => ({ id: 'app-' + t, tool: t, effect: 'file', resources: ['file:' + ws + '/*'], approval: 'required' })) }
    });
    writeCfg(name, next);
    ensureAskTimeout(name);
    try {
      await restartIfRunning(name);
      const st = await fileAccess(name);
      if (st.live !== true) throw new Error('File writing did not start' + (st.problem ? ': ' + st.problem : '') + '. Nothing was changed.');
      return st;
    } catch (e) { fs.writeFileSync(cfgFile(name), prev, { mode: 0o600 }); try { await restartIfRunning(name); } catch (_) { /* best effort */ } throw e; }
  }

  // Stops new writes and drops every pending approval (a restarted agent holds none). The grants are removed from the policy, not just switched off.
  async function disableFileAccess(name, notice) {
    need(); chatOnly(name);
    const c = readCfg(name);
    if (c.appFileAccess === true) {
      const next = Object.assign({}, c, { fileWrite: Object.assign({}, c.fileWrite || {}, { enabled: false }), appFileAccess: false, appFileAccessNotice: notice || undefined });
      delete next.authz;
      writeCfg(name, next);
    }
    closeApprovals(name);
    await restartIfRunning(name);
    return fileAccess(name);
  }

  /* ---------------- builder channel (SovereignMind, read-only advice) ---------------- */
  // A dedicated scoped channel token (origin "relayed", id "builder"). It is accepted only on routes the agent marks channel:true, so it cannot reach owner routes.
  // The token lives in the agent's own config file and is never returned to the page. Removing the channel revokes it (the agent restarts without it).
  const BUILDER_ID = 'builder';
  const builderTok = (name) => { const ch = (readCfg(name).channels || []).find((x) => x && x.id === BUILDER_ID); return ch && typeof ch.token === 'string' && ch.token.length >= 16 ? ch.token : ''; };
  function builderChannel(name) { chatOnly(name); return { enabled: !!builderTok(name) }; }
  async function enableBuilderChannel(name) {
    need(); chatOnly(name);
    if (builderTok(name)) return builderChannel(name);
    const c = readCfg(name), prev = JSON.stringify(c);
    const others = (c.channels || []).filter((x) => x && x.id !== BUILDER_ID);
    writeCfg(name, Object.assign({}, c, { channels: others.concat([{ id: BUILDER_ID, token: require('crypto').randomBytes(24).toString('hex'), origin: 'relayed' }]) }));
    try { await restartIfRunning(name); } catch (e) { fs.writeFileSync(cfgFile(name), prev, { mode: 0o600 }); try { await restartIfRunning(name); } catch (_) { /* best effort */ } throw e; }
    return builderChannel(name);
  }
  async function disableBuilderChannel(name) {
    chatOnly(name);
    const c = readCfg(name);
    if (!builderTok(name)) return builderChannel(name);
    const rest = (c.channels || []).filter((x) => x && x.id !== BUILDER_ID);
    const next = Object.assign({}, c, { channels: rest }); if (!rest.length) delete next.channels;
    writeCfg(name, next);
    if (enabled()) await restartIfRunning(name);
    return builderChannel(name);
  }
  // -> the parsed route answer (status/advice/...). Throws when the channel is not enabled or the agent is not running.
  async function advise(name, payload, route) {
    need(); chatOnly(name);
    if (route !== undefined && route !== 'advise' && route !== 'plan' && route !== 'memory/evidence') throw new Error('unknown builder route');
    const tok = builderTok(name);
    if (!tok) throw new Error('The builder channel is not enabled.');
    const info = readJson(path.join(homeOf(name), 'runtime.json'));
    if (!info || !pidAlive(info.pid)) throw new Error(spec(name).label + ' is not running');
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), o.adviseTimeoutMs || 130000);
    try {
      const r = await fetchFn('http://127.0.0.1:' + info.port + '/v1/' + (route || 'advise'), { method: 'POST', signal: ctl.signal, headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      let j = null; try { j = await r.json(); } catch (_) { /* no body */ }
      if (!r.ok) throw new Error((j && j.error && (j.error.message || j.error)) || ('request failed (' + r.status + ')'));
      return j;
    } finally { clearTimeout(timer); }
  }

  /* ---------------- approvals and receipts (SovereignMind) ---------------- */
  const crypto = require('crypto');
  const panels = new Map(); // agent -> handle of its approval-panel process
  const presenterOk = (name) => { const j = readJson(path.join(homeOf(name), 'presenters.json')); return Array.isArray(j) && j.some((p) => p && typeof p.id === 'string' && typeof p.key === 'string' && p.key.length >= 32); };
  const short = (v, n) => String(v == null ? '' : v).slice(0, n);

  // -> { presenter: boolean, pending: [{ id, tool, operation, expiresAt }] }. Summary only: the full request is shown by the approval panel, never here.
  async function approvals(name) {
    need(); chatOnly(name);
    const j = await http(name, 'GET', '/v1/approvals', null, 6000);
    return { presenter: presenterOk(name), pending: (j.pending || []).slice(0, 50).map((e) => { const d = (e.info && e.info.display) || {}; return { id: short(e.id, 80), tool: short(d.tool || (e.info && e.info.tool), 60), operation: short(d.operation, 80), expiresAt: e.expiresAt }; }) };
  }

  // S4: the few SovereignClaw calls the builder bridge may make, with the owner credential held here (never given to the page). Anything else is refused by name, method and path shape.
  const CLAW_CALLS = [['GET', /^\/v1\/events$/], ['GET', /^\/v1\/schedule\/jobs$/], ['POST', /^\/v1\/events$/], ['POST', /^\/v1\/schedule\/jobs$/], ['POST', /^\/v1\/schedule\/jobs\/job-[0-9a-f]{16}\/delete$/]];
  async function clawCall(name, method, p, body) {
    need();
    if (name !== 'sovereignclaw') throw new Error('not SovereignClaw');
    if (!CLAW_CALLS.some(([m, re]) => m === method && re.test(p))) throw new Error('that SovereignClaw call is not allowed here');
    return http(name, method, p, body, 15000);
  }

  // Notes the BUILDER offered (origin app_evidence) that are still waiting. Only these: model-proposed or user notes are never listed or decided here.
  async function builderNotes(name, status) {
    need(); chatOnly(name);
    const st = status === 'approved' ? 'approved' : 'pending';
    const j = await http(name, 'GET', '/v1/memory?status=' + st, null, 6000);
    return (j.items || []).filter((i) => i && i.provenance && i.provenance.sourceType === 'app_evidence').slice(0, 30).map((i) => ({ id: short(i.id, 80), text: short(i.text, 300) }));
  }
  // decision: 'approve' | 'reject'. The note must be one of the builder's waiting notes (checked again here against the agent's own list). The caller (main process) confirms approvals with the person first.
  async function decideBuilderNote(name, id, decision) {
    need(); chatOnly(name);
    if (decision !== 'approve' && decision !== 'reject' && decision !== 'delete') throw new Error('unknown decision');
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new Error('bad note id');
    // approve/reject act on the builder's WAITING notes; delete acts on the builder's APPROVED notes (so it can undo an approval). No other note can be touched here.
    const mine = await builderNotes(name, decision === 'delete' ? 'approved' : 'pending');
    if (!mine.some((n) => n.id === id)) throw new Error(decision === 'delete' ? 'That is not one of the builder\'s approved notes.' : 'That note is not waiting for approval.');
    await http(name, 'POST', '/v1/memory/' + id + '/' + decision, {}, 6000);
    return { id, decision };
  }

  // Registers a presenter (the key the approval panel uses to attest what was on screen) in the agent's own folder, then restarts the agent so it loads it.
  // The caller (main process) must have asked the person first. Nothing here weakens the binding or attestation: it only creates the registration the panel already requires.
  async function enableApprovals(name) {
    need(); chatOnly(name);
    if (!presenterOk(name)) {
      fs.mkdirSync(homeOf(name), { recursive: true });
      fs.writeFileSync(path.join(homeOf(name), 'presenters.json'), JSON.stringify([{ id: 'codesovereign-app', key: crypto.randomBytes(32).toString('hex') }]), { mode: 0o600 });
      const st = await status(name);
      if (st.state === 'running') { await stop(name); await start(name); }
    }
    return { presenter: presenterOk(name) };
  }

  // Starts the approval panel as its own process (it holds the approver secret and the presenter key, not this module) and returns its one-time launch link.
  // The link is for the main process to load in an isolated window. It must never be returned to the page.
  async function openApprovals(name) {
    need(); chatOnly(name);
    if (!presenterOk(name)) throw new Error('Approvals are not set up for ' + spec(name).label + '. Choose "Set up approvals" first.');
    const st = await status(name);
    if (st.state !== 'running') throw new Error(spec(name).label + ' is not running');
    closeApprovals(name);
    const panelBin = path.join(agentsDir, 'approval-panel.js');
    if (!fs.existsSync(panelBin)) throw new Error('The approval panel is not part of this build');
    const env = Object.assign({}, process.env, o.env || {});
    const h = launch(panelBin, ['--enable', '--home', homeOf(name), '--port', '0'], env, { pipe: true });
    panels.set(name, h);
    const url = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('The approval panel did not start')), 10000);
      if (!h.onData) { clearTimeout(timer); return reject(new Error('The approval panel cannot be read in this environment')); }
      h.onData((d) => { buf += d; const m = /http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]{12}\.[a-f0-9]{48}/.exec(buf); if (m) { clearTimeout(timer); resolve(m[0]); } });
    }).catch((e) => { closeApprovals(name); throw e; });
    return { url };
  }
  function closeApprovals(name) { const h = panels.get(name); if (h) { try { h.kill(); } catch (_) { /* gone */ } panels.delete(name); } }

  // -> [{ tool, state, runId, ts, files: [{ target, path, state }] }]: what the application's own ledger recorded for this chat. Never model text.
  async function receipts(name, id) {
    need(); chatOnly(name);
    const j = await http(name, 'GET', '/v1/sessions/' + sid(id) + '/receipts');
    return (j.receipts || []).slice(-100).map((r) => ({ tool: short(r.tool, 60), state: short(r.state, 30), runId: short(r.runId, 40), ts: short(r.ts, 40), files: (r.files || []).slice(0, 200).map((x) => ({ target: short(x.target, 20), path: short(x.path, 300), state: short(x.state, 20) })) }));
  }

  function shutdown() { for (const n of Array.from(panels.keys())) closeApprovals(n); for (const h of procs.values()) { try { h.kill(); } catch (_) { /* gone */ } } procs.clear(); }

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
  const active = new Map(); // 'agent:session' -> runId of the generation in progress (so it can be cancelled without stopping the agent)
  const pickAnswer = (r) => { const a = r && r.answer; return { status: r && r.status, runId: r && r.runId, modelText: a ? String(a.modelText || '') : '', runtimeNotes: a && Array.isArray(a.runtimeNotes) ? a.runtimeNotes.filter((n) => n && n.source === 'runtime').map(pickNote) : [], error: r && r.error ? { code: r.error.code, message: String(r.error.message || '').slice(0, 300) } : null }; };

  // -> { status, runId, modelText, runtimeNotes[], error? }. The legacy `text` field is never read.
  // Uses the agent's streaming endpoint only to learn the run id early; the answer is taken from its final 'result' event.
  async function send(name, id, text) {
    need(); chatOnly(name);
    if (typeof text !== 'string' || !text.trim() || text.length > 20000) throw new Error('A message of 1 to 20000 characters is required');
    const key = name + ':' + sid(id);
    if (active.has(key)) throw new Error('A reply is already being generated in this chat');
    const info = readJson(path.join(homeOf(name), 'runtime.json'));
    if (!info || !pidAlive(info.pid)) throw new Error(spec(name).label + ' is not running');
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 10 * 60 * 1000);
    active.set(key, { runId: null });
    try {
      const res = await fetchFn('http://127.0.0.1:' + info.port + '/v1/sessions/' + id + '/messages', { method: 'POST', signal: ctl.signal, headers: { authorization: 'Bearer ' + readTok(name), 'content-type': 'application/json' }, body: JSON.stringify({ text, stream: true }) });
      if (!res.ok) { let j = null; try { j = await res.json(); } catch (_) { /* */ } throw new Error((j && j.error && (j.error.message || j.error)) || ('request failed (' + res.status + ')')); }
      let result = null, buf = '';
      const eat = (line) => {
        if (!line.startsWith('data: ')) return;
        let e; try { e = JSON.parse(line.slice(6)); } catch (_) { return; }
        if (e && typeof e.runId === 'string' && /^run-[a-f0-9]{16}$/.test(e.runId)) active.get(key).runId = e.runId;
        if (e && e.type === 'result') result = e.result;
      };
      if (res.body && res.body.getReader) {
        const rd = res.body.getReader(), dec = new TextDecoder();
        for (;;) { const { done, value } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true }); let i; while ((i = buf.indexOf('\n')) >= 0) { eat(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); } }
        if (buf) eat(buf);
      } else { for (const line of (await res.text()).split('\n')) eat(line.replace(/\r$/, '')); }
      if (!result) throw new Error('The agent ended the reply without a result');
      return pickAnswer(result);
    } finally { clearTimeout(timer); active.delete(key); }
  }
  // Ends the generation in progress in this chat. The agent keeps running. -> { cancelled: boolean }
  async function cancel(name, id) {
    need(); chatOnly(name);
    const cur = active.get(name + ':' + sid(id));
    if (!cur || !cur.runId) return { cancelled: false };
    const r = await http(name, 'POST', '/v1/runs/' + cur.runId + '/cancel', {}, 8000);
    return { cancelled: !!(r && r.cancelled) };
  }

  return { AGENTS, builderChannel, enableBuilderChannel, disableBuilderChannel, advise, builderNotes, decideBuilderNote, clawCall, validateFolder, fileAccess, enableFileAccess, disableFileAccess, status, start, stop, shutdown, approvals, enableApprovals, openApprovals, closeApprovals, receipts, sessions, createSession, transcript, send, cancel };
}

module.exports = { createManager, AGENTS };

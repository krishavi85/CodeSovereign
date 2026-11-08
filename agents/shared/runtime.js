'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createStore } = require('./store');
const { createLogger } = require('./log');
const { createAudit } = require('./audit');
const { Permissions, DEFAULT_POLICY } = require('./permissions');
const { ApprovalQueue } = require('./approvals');
const { ToolRegistry } = require('./tools');
const { Runner } = require('./runner');
const { createOllamaProvider } = require('./ollama');
const { createApiServer } = require('./server');
const { atomicWrite, readJson, err, validSessionId, sleep } = require('./util');
const { VERSION } = require('./version');
const { CapabilityRegistry, decide } = require('./capabilities');

function resolveHome(spec) {
  const env = process.env[spec.envPrefix + '_HOME'];
  if (env) return path.resolve(env);
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'CodeSovereign', 'agents', spec.name);
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'codesovereign', 'agents', spec.name);
}

function loadConfig(spec, home) {
  const file = path.join(home, 'config.json');
  const cfg = Object.assign({ model: 'qwen2.5-coder:7b', ollamaUrl: 'http://127.0.0.1:11434', port: spec.defaultPort, numCtx: 8192, limits: {}, autoResume: true }, spec.defaults || {}, readJson(file, {}));
  const e = process.env, p = spec.envPrefix;
  if (e[p + '_MODEL']) cfg.model = e[p + '_MODEL'];
  if (e[p + '_OLLAMA_URL']) cfg.ollamaUrl = e[p + '_OLLAMA_URL'];
  if (e[p + '_PORT'] != null && e[p + '_PORT'] !== '') cfg.port = Number(e[p + '_PORT']);
  return { cfg, file };
}

/* Builds one agent runtime from its spec. All state is under `home`; nothing is shared with another agent except this code. */
async function createRuntime(spec, overrides) {
  const ov = overrides || {};
  const home = ov.home ? path.resolve(ov.home) : resolveHome(spec);
  fs.mkdirSync(home, { recursive: true });
  const store = createStore(home, spec.name);
  const identity = store.identity();
  const { cfg, file: cfgFile } = loadConfig(spec, home);
  if (ov.config) Object.assign(cfg, ov.config);
  if (!fs.existsSync(cfgFile)) atomicWrite(cfgFile, JSON.stringify({ model: cfg.model, ollamaUrl: cfg.ollamaUrl, port: cfg.port }, null, 2));
  const polFile = path.join(home, 'permissions.json');
  if (!fs.existsSync(polFile)) atomicWrite(polFile, JSON.stringify(Object.assign({}, DEFAULT_POLICY, spec.defaultPolicy || {}), null, 2));
  const permissions = new Permissions(readJson(polFile, {}), { dataDir: home });
  const logger = createLogger({ file: path.join(home, 'logs', 'agent.log'), agent: spec.name, echo: !!ov.echoLogs });
  const audit = createAudit(path.join(home, 'logs', 'audit.jsonl'), spec.name);
  const provider = ov.provider || createOllamaProvider(Object.assign({ baseUrl: cfg.ollamaUrl, model: cfg.model, numCtx: cfg.numCtx, toolCallMode: cfg.toolCallMode || 'native' }, cfg.provider || {}));
  const registry = new ToolRegistry();
  const approvals = new ApprovalQueue({ timeoutMs: permissions.policy.askTimeoutMs, onChange: (k, d) => logger.info('approval ' + k, { id: d && d.id, tool: d && d.info && d.info.tool, agent: d && d.info && d.info.agent, decision: d && d.decision }) }); // M3.14: the log never carries the request's arguments or binding
  const tokenFile = path.join(home, 'api-token');
  if (!fs.existsSync(tokenFile)) atomicWrite(tokenFile, crypto.randomBytes(32).toString('hex'), 0o600);
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  // M3.12 remediation: the owner credential (direct authority, may decide privileged approvals) is a different secret from the API token a gateway or relay holds
  const ownerFile = path.join(home, 'owner-token');
  if (!cfg.ownerToken && !fs.existsSync(ownerFile)) atomicWrite(ownerFile, crypto.randomBytes(32).toString('hex'), 0o600);
  const ownerToken = typeof cfg.ownerToken === 'string' && cfg.ownerToken ? cfg.ownerToken : fs.readFileSync(ownerFile, 'utf8').trim();
  if (ownerToken.length < 16 || ownerToken === token) throw new Error('the owner token must be at least 16 characters and different from the API token');
  for (const c of (Array.isArray(cfg.channels) ? cfg.channels : [])) if (c && /^(owner|approver|api|direct)$/i.test(String(c.id))) throw new Error('a channel id may not be "owner", "approver", "api" or "direct" (reserved credential names)');
  for (const c of (Array.isArray(cfg.channels) ? cfg.channels : [])) if (c && c.token === ownerToken) throw new Error('a channel token must differ from the owner token');

  // M3.15: a third, narrow credential for the approval panel. It is never sent over HTTP (requests are signed with it) and opens only the two approval routes.
  const approverFile = path.join(home, 'approver-secret');
  if (!cfg.approverSecret && !fs.existsSync(approverFile)) atomicWrite(approverFile, crypto.randomBytes(32).toString('hex'), 0o600);
  const approverSecret = typeof cfg.approverSecret === 'string' && cfg.approverSecret ? cfg.approverSecret : fs.readFileSync(approverFile, 'utf8').trim();
  if (approverSecret.length < 32 || approverSecret === token || approverSecret === ownerToken) throw new Error('the approver secret must be at least 32 characters and different from the API token and the owner token');
  const rt = { spec, home, store, identity, cfg, permissions, logger, audit, provider, registry, approvals, token, ownerToken, approverSecret, startedAt: null, ready: false, recovery: [], version: VERSION, extra: {} };
  /* Measured model capabilities: shared evidence, read-only here; the policy that uses it is this agent's own (config.capabilityPolicy). */
  const capPolicy = Object.assign({ mode: 'enforce', allowUnsupported: false }, cfg.capabilityPolicy || {});
  const capView = { enabled: cfg.capabilities !== false, registry: cfg.capabilities === false ? null : new CapabilityRegistry({ dir: cfg.capabilityDir, readOnly: true }), identity: null, decision: null, checkedAt: null, error: null };
  rt.capabilityView = capView;
  rt.refreshCapabilities = async function () {
    if (!capView.enabled || typeof provider.identity !== 'function') return capView.decision;
    try {
      const id = await provider.identity();
      capView.identity = id; capView.error = null;
      const lk = capView.registry.lookup(Object.assign({}, id, { config: { numCtx: cfg.numCtx } }));
      capView.decision = decide(lk, { toolCallMode: provider.toolCallMode || 'native', numCtx: cfg.numCtx, policy: capPolicy });
      capView.lookup = lk;
    } catch (e) {
      // provider outage: keep any earlier decision; otherwise say plainly that nothing is known (this never blocks by itself)
      capView.error = String(e.message);
      if (!capView.decision) capView.decision = { level: 'warn', blocked: false, overridden: false, policyMode: capPolicy.mode, toolCallMode: provider.toolCallMode || 'native', match: 'none', reasons: [{ level: 'warn', code: 'PROVIDER_UNREACHABLE', message: 'could not identify the model, so no capability evidence was applied' }], suggestions: [], evidence: {} };
    }
    capView.checkedAt = Date.now();
    return capView.decision;
  };
  rt.runner = new Runner({ gate: () => (capView.enabled ? capView.decision : null), agent: spec.name, provider, registry, store, permissions, approvals, audit, logger, systemPrompt: (r) => spec.systemPrompt(rt, r), limits: cfg.limits, ctxChars: Math.floor(cfg.numCtx * 2.6) });
  spec.registerTools && spec.registerTools(registry, rt);

  function startRun(sessionId, text, extra) {
    if (!validSessionId(sessionId) || !store.sessionMeta(sessionId)) throw err('NOT_FOUND', 'session not found');
    const promise = rt.runner.run(Object.assign({ sessionId, userText: text }, extra || {}));
    const slot = rt.runner.active.get(sessionId);
    return { promise, runId: slot && slot.runId };
  }
  rt.startRun = startRun;
  // M3.12: where a message came from is decided by the credential that carried it (server.js sets c.channel), never by the text. A body may only DOWNGRADE the origin
  // (a relay that holds the owner token can say so); a claim of 'direct' is ignored, and a scoped channel token cannot be upgraded by anything in the request.
  const ORIGINS = ['unscoped', 'relayed', 'schedule', 'webhook', 'retrieved', 'memory', 'specialist', 'unspecified'];
  function originOf(c) {
    const ch = c && c.channel ? c.channel : { id: 'api', origin: 'unscoped' }; // no recognised credential = no authority
    const claim = c && c.body && typeof c.body.origin === 'string' ? c.body.origin : null;
    if (ch.origin !== 'direct') return { kind: ORIGINS.indexOf(ch.origin) >= 0 ? ch.origin : 'unspecified', channel: ch.id };
    return claim && claim !== 'direct' && ORIGINS.indexOf(claim) >= 0 ? { kind: claim, channel: ch.id } : { kind: 'direct', channel: ch.id };
  }
  rt.originOf = originOf;
  const need = (c, m) => { if (!c) throw err('BAD_REQUEST', m); };

  const routes = [
    { method: 'GET', path: '/livez', auth: false, handler: () => ({ ok: true }) },
    { method: 'GET', path: '/readyz', auth: false, handler: (c) => { if (!rt.ready) { c.send(503, { ready: false }); return undefined; } return { ready: true }; } },
    { method: 'GET', path: '/health', handler: async () => {
      const p = await provider.health();
      return { agent: { name: spec.name, id: identity.agentId, version: VERSION }, pid: process.pid, uptimeMs: Date.now() - rt.startedAt, ready: rt.ready, port: rt.api && rt.api.port,
        model: cfg.model, toolCallMode: provider.toolCallMode || null, memory: { rssMB: Math.round(process.memoryUsage().rss / 1048576), heapUsedMB: Math.round(process.memoryUsage().heapUsed / 1048576) }, provider: p, activeRuns: rt.runner.activeRuns().length, sessions: store.listSessions().length, recovery: rt.recovery, tools: registry.names(), dataDir: home };
    } },
    { method: 'GET', path: '/v1/config', handler: () => ({ model: cfg.model, ollamaUrl: cfg.ollamaUrl, numCtx: cfg.numCtx, limits: Object.assign({}, rt.runner.limits), autoResume: cfg.autoResume, permissions: permissions.view() }) },
    { method: 'GET', path: '/v1/sessions', handler: () => ({ sessions: store.listSessions() }) },
    { method: 'POST', path: '/v1/sessions', handler: (c) => store.createSession(c.body.title) },
    { method: 'GET', path: '/v1/sessions/:id', handler: (c) => { need(validSessionId(c.params.id), 'bad session id'); const m = store.sessionMeta(c.params.id); if (!m) throw err('NOT_FOUND', 'session not found'); return { session: m, messages: store.loadMessages(c.params.id), busy: rt.runner.isBusy(c.params.id) }; } },
    { method: 'POST', path: '/v1/sessions/:id/messages', channel: true, handler: async (c) => {
      const text = c.body.text;
      need(typeof text === 'string' && text.trim() && text.length <= 20000, 'text (1-20000 characters) is required');
      const { promise, runId } = startRun(c.params.id, text, { origin: originOf(c) });
      if (c.body.stream) {
        c.res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        const sid = c.params.id;
        const on = (e) => { if (e.sessionId === sid && e.runId === runId) c.res.write('data: ' + JSON.stringify(e) + '\n\n'); };
        rt.runner.on('event', on);
        let finished = false;
        c.res.on('close', () => { if (!finished) rt.runner.cancel(runId); });
        const r = await promise; finished = true;
        rt.runner.off('event', on);
        c.res.write('data: ' + JSON.stringify({ type: 'result', result: r }) + '\n\n'); c.res.end();
        return undefined;
      }
      if (c.body.wait === false) { promise.catch((e) => logger.error('background run failed', { message: e.message })); c.send(202, { runId, status: 'running' }); return undefined; }
      return await promise;
    } },
    { method: 'GET', path: '/v1/runs', handler: () => ({ runs: store.listRuns().slice(0, 100), active: rt.runner.activeRuns() }) },
    { method: 'GET', path: '/v1/runs/:id', handler: (c) => { const r = (/^run-[a-f0-9]{16}$/.test(c.params.id) && store.loadRun(c.params.id)) || null; if (!r) throw err('NOT_FOUND', 'run not found'); return r; } },
    { method: 'POST', path: '/v1/runs/:id/cancel', handler: (c) => ({ cancelled: rt.runner.cancel(c.params.id) }) },
    { method: 'GET', path: '/v1/capabilities', handler: async () => { await rt.refreshCapabilities(); const lk = capView.lookup; return { enabled: capView.enabled, policy: capPolicy, model: cfg.model, numCtx: cfg.numCtx, identity: capView.identity, decision: capView.decision, error: capView.error, entry: lk && lk.entry ? { key: lk.entry.key, capabilities: lk.entry.capabilities, perf: lk.entry.perf, resources: lk.entry.resources } : null, relatedBuilds: lk ? lk.related.map((e) => ({ key: e.key, digest: e.identity.digest, runtimeVersion: e.identity.runtimeVersion, numCtx: e.identity.config.numCtx })) : [] }; } },
    { method: 'GET', path: '/v1/tools', handler: () => ({ tools: registry.describe() }) },
    { method: 'GET', path: '/v1/audit', handler: (c) => ({ entries: audit.tail(Math.min(Number(c.query.limit) || 100, 500)) }) },
    { method: 'GET', path: '/v1/approvals', owner: true, approver: true, handler: () => ({ pending: approvals.list() }) },
    { method: 'POST', path: '/v1/approvals/:id', owner: true, approver: true, handler: (c) => { need(c.body.decision === 'allow' || c.body.decision === 'deny', 'decision must be allow or deny'); need(c.body.bind === undefined || typeof c.body.bind === 'string', 'bind must be a string'); need(c.body.attest === undefined || (c.body.attest && typeof c.body.attest === 'object' && typeof c.body.attest.presenter === 'string' && typeof c.body.attest.mac === 'string'), 'attest must be { presenter, mac }'); const r = approvals.decideDetailed(c.params.id, c.body.decision, c.body.bind, { by: c.channel && c.channel.owner ? 'owner' : (c.channel && c.channel.approver ? 'approver' : (c.channel ? c.channel.id : null)), attest: c.body.attest }); return r.decided ? { decided: true, id: c.params.id } : { decided: false, id: c.params.id, reason: r.reason }; } },
    { method: 'POST', path: '/v1/shutdown', handler: (c) => { setTimeout(() => { rt.stop().then(() => process.exit(0), () => process.exit(1)); }, 50); return { stopping: true }; } }
  ].concat(spec.routes ? spec.routes(rt, need) : []);

  rt.api = createApiServer({ routes, token, ownerToken, approverSecret, audience: spec.name, logger, channels: Array.isArray(cfg.channels) ? cfg.channels : [] });

  rt.start = async function () {
    store.acquireLock();
    try {
      rt.startedAt = Date.now();
      rt.recovery = rt.runner.recover();
      await rt.refreshCapabilities();
      rt.capTimer = capView.enabled ? setInterval(() => { rt.refreshCapabilities().catch(() => {}); }, 60000) : null; if (rt.capTimer && rt.capTimer.unref) rt.capTimer.unref();
      spec.onStart && await spec.onStart(rt);
      const port = await rt.api.listen(cfg.port);
      atomicWrite(path.join(home, 'runtime.json'), JSON.stringify({ pid: process.pid, port, agent: spec.name, agentId: identity.agentId, startedAt: new Date(rt.startedAt).toISOString(), version: VERSION }));
      rt.ready = true;
      logger.info('started', { port, pid: process.pid, recovered: rt.recovery.length });
      if (cfg.autoResume) for (const r of rt.recovery) if (r.action === 'resume') rt.runner.run({ sessionId: r.sessionId, note: r.note, resumed: true, parentRunId: r.runId }).catch((e) => logger.error('resume failed', { runId: r.runId, message: e.message }));
      return { port, home };
    } catch (e) { store.releaseLock(); throw e; }
  };

  rt.stop = async function () {
    if (rt.stopping) return rt.stopping;
    rt.stopping = (async () => {
      rt.ready = false;
      if (rt.capTimer) clearInterval(rt.capTimer);
      approvals.denyAll('shutting down');
      rt.runner.cancelAll();
      for (let i = 0; i < 50 && rt.runner.activeRuns().length; i++) await sleep(100);
      spec.onStop && await spec.onStop(rt);
      await rt.api.close();
      try { fs.unlinkSync(path.join(home, 'runtime.json')); } catch (_) { /* gone */ }
      store.releaseLock();
      logger.info('stopped', {});
    })();
    return rt.stopping;
  };
  return rt;
}

module.exports = { createRuntime, resolveHome };

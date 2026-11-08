'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { err, now, uid } = require('../shared/util');
const { signals } = require('./lint');

const ROLE = /^[a-z][a-z0-9-]{1,30}$/;
// the most a specialist can ever be given. delegate_task, memory_propose and skill_propose are not on this list, so no role can write, propose or delegate.
const GRANTABLE = ['clock_now', 'read_file', 'skill_list', 'skill_view', 'memory_search'];
const MAX_DELEGATIONS = 3;
const HARD_LIMITS = { maxTurns: 8, maxToolCalls: 10, maxMs: 240000, maxTokens: 30000 };

const BUILTIN = {
  researcher: { prompt: 'You are a research specialist. Answer the task using only the tools you have; list what you found and what you could not verify.', tools: ['memory_search', 'skill_list', 'skill_view', 'read_file', 'clock_now'], namespaces: ['general'] },
  reviewer: { prompt: 'You are a critical reviewer. Check the task text and any files you may read for mistakes and unsupported claims; list concrete problems.', tools: ['skill_list', 'skill_view', 'read_file', 'clock_now'], namespaces: [] },
  summarizer: { prompt: 'You are a summarizer. Produce a short, accurate summary of the material you are asked about.', tools: ['read_file', 'clock_now'], namespaces: [] }
};

/* Specialist delegation. A specialist is a bounded, separate run: its own empty session, its own tool list, its own memory namespaces.
 *   - A role's tools are chosen from GRANTABLE only, and never exceed what the parent agent itself has (a role cannot add a tool the agent lacks).
 *   - It cannot delegate (depth 1), write memory or propose skills, and has hard turn/call/time/token ceilings whatever the role file says.
 *   - Its memory search is bound to the namespaces of its role. A role with none has no memory tool at all.
 *   - Its report is another model's output: labelled as such, cut to 3000 characters, never treated as an instruction.
 *   - Every delegation is logged (role, task hash, status, time, tokens, tools) in delegations/log.jsonl, without the task text.
 * Roles come from the built-in set plus config.specialists; a role definition that fails validation is refused and reported, not half-applied. */
function createSpecialists(rt, o) {
  o = o || {};
  const dir = path.join(rt.home, 'delegations');
  fs.mkdirSync(dir, { recursive: true });
  const logFile = path.join(dir, 'log.jsonl');
  const roles = {}, refused = [];
  const have = (n) => rt.registry.has(n);

  function define(name, d) {
    if (!ROLE.test(name)) return refused.push({ role: name, reason: 'bad role name' });
    if (!d || typeof d.prompt !== 'string' || d.prompt.length < 10 || d.prompt.length > 1500) return refused.push({ role: name, reason: 'prompt must be 10-1500 characters' });
    const sig = signals(d.prompt); if (sig.length) return refused.push({ role: name, reason: 'prompt flagged: ' + sig.join(',') });
    const tools = Array.isArray(d.tools) ? d.tools.map(String) : [];
    const bad = tools.filter((t) => GRANTABLE.indexOf(t) < 0 || !have(t));
    if (bad.length) return refused.push({ role: name, reason: 'tools not grantable to a specialist: ' + bad.join(', ') });
    const namespaces = Array.isArray(d.namespaces) ? d.namespaces.map(String) : [];
    if (namespaces.length && tools.indexOf('memory_search') < 0) tools.push('memory_search');
    if (!namespaces.length && tools.indexOf('memory_search') >= 0) tools.splice(tools.indexOf('memory_search'), 1);
    const lim = {}; for (const k of Object.keys(HARD_LIMITS)) lim[k] = Math.min(Number(d[k]) || (k === 'maxTurns' ? 6 : k === 'maxToolCalls' ? 8 : k === 'maxMs' ? 150000 : 20000), HARD_LIMITS[k]);
    roles[name] = { prompt: d.prompt, tools, namespaces, limits: lim };
  }
  for (const k of Object.keys(BUILTIN)) define(k, BUILTIN[k]);
  for (const k of Object.keys(rt.cfg.specialists || {})) define(k, rt.cfg.specialists[k]);

  const counts = new Map();
  const stats = {};
  const append = (rec) => { try { fs.appendFileSync(logFile, JSON.stringify(rec) + '\n'); } catch (_) { /* never block on the log */ } };

  // registry for one role: the shared tools it names, with memory_search rebuilt so it can only read the role's namespaces
  function registryFor(name) {
    const r = roles[name];
    const sub = rt.registry.subset(r.tools.filter((t) => t !== 'memory_search'), { via: 'specialist' });
    if (r.tools.indexOf('memory_search') >= 0) sub.define(o.memoryTool(r.namespaces));
    return sub;
  }

  return {
    roles() { return Object.keys(roles); },
    describe() { return Object.keys(roles).map((n) => ({ role: n, tools: roles[n].tools, namespaces: roles[n].namespaces, limits: roles[n].limits, stats: stats[n] || { calls: 0 } })).concat(refused.map((x) => ({ role: x.role, refused: x.reason }))); },
    refused() { return refused.slice(); },
    log(n) { try { return fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).slice(-(n || 50)).map((l) => JSON.parse(l)).reverse(); } catch (_) { return []; } },

    async delegate(a, ctx) {
      const role = roles[a.role];
      if (!role) throw err('BAD_REQUEST', 'unknown role "' + a.role + '"');
      if ((ctx.depth || 0) >= 1) throw err('DEPTH_LIMIT', 'specialists cannot delegate further');
      const n = (counts.get(ctx.runId) || 0) + 1;
      if (n > MAX_DELEGATIONS) throw err('DELEGATION_LIMIT', 'at most ' + MAX_DELEGATIONS + ' delegations per task');
      counts.set(ctx.runId, n);
      if (counts.size > 500) counts.delete(counts.keys().next().value);
      const s = rt.store.createSession('specialist: ' + a.role, { parentSessionId: ctx.sessionId, parentRunId: ctx.runId, role: a.role });
      const started = Date.now();
      const rec = { id: uid('dlg'), ts: now(), role: a.role, parentRunId: ctx.runId, parentSessionId: ctx.sessionId, sessionId: s.id, taskSha: crypto.createHash('sha256').update(String(a.task)).digest('hex').slice(0, 16), taskChars: String(a.task).length, tools: role.tools, namespaces: role.namespaces };
      stats[a.role] = stats[a.role] || { calls: 0, done: 0, failed: 0, ms: 0 };
      stats[a.role].calls++;
      let r;
      try {
        const p = rt.runner.run({ sessionId: s.id, userText: String(a.task), origin: { kind: 'specialist', channel: 'delegate_task' }, registry: registryFor(a.role), systemPrompt: role.prompt, limits: role.limits, parentRunId: ctx.runId, depth: (ctx.depth || 0) + 1 });
        const slot = rt.runner.active.get(s.id);
        if (slot && ctx.signal) ctx.signal.addEventListener('abort', () => rt.runner.cancel(slot.runId), { once: true });
        r = await p;
      } catch (e) { r = { status: 'failed', error: { code: e.code || 'ERROR', message: e.message } }; }
      const usage = rt.store.loadMessages(s.id).filter((m) => m.role === 'assistant' && m.usage).reduce((acc, m) => acc + (m.usage.promptTokens || 0) + (m.usage.completionTokens || 0), 0);
      rec.status = r.status; rec.ms = Date.now() - started; rec.tokens = usage; rec.error = r.error ? r.error.code : null; rec.reportChars = String(r.text || '').length;
      stats[a.role].ms += rec.ms; stats[a.role][r.status === 'done' ? 'done' : 'failed']++;
      append(rec);
      if (r.status !== 'done') return 'Specialist (' + a.role + ') did not finish: ' + (r.error ? r.error.message : r.status);
      return 'Specialist report (' + a.role + '; separate run with its own context, so check anything important):\n' + String(r.text).slice(0, 3000);
    }
  };
}

module.exports = { createSpecialists, GRANTABLE, BUILTIN, MAX_DELEGATIONS };

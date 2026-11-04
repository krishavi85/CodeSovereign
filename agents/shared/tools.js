'use strict';
const { validate } = require('./validate');
const { err } = require('./util');

const MAX_OUTPUT = 8000;
const PERM_CLASSES = ['own', 'read', 'command', 'network', 'external'];

function summarize(args) {
  const o = {};
  for (const k of Object.keys(args || {})) { const v = args[k]; o[k] = typeof v === 'string' ? (v.length > 120 ? v.slice(0, 120) + '...' : v) : v; }
  return o;
}

// Typed tool registry. Every call goes: lookup -> argument validation -> permission decision (+ approval when asked) -> run with a timeout
// -> bounded output -> audit. Denials come back to the model as ordinary tool results so it can explain them, and are always audited.
class ToolRegistry {
  constructor() { this.tools = new Map(); }
  define(t) {
    if (!t || !/^[a-z][a-z0-9_]{1,40}$/.test(t.name || '')) throw err('BAD_TOOL', 'tool name must be snake_case');
    if (PERM_CLASSES.indexOf(t.perm) < 0) throw err('BAD_TOOL', 'unknown permission class: ' + t.perm);
    if (typeof t.run !== 'function') throw err('BAD_TOOL', 'tool needs run()');
    this.tools.set(t.name, Object.assign({ description: '', parameters: { type: 'object', properties: {} }, timeoutMs: 15000 }, t));
    return this;
  }
  has(name) { return this.tools.has(name); }
  names() { return Array.from(this.tools.keys()); }
  // the subset a specialist may use: names only, no new permissions
  subset(names) { const r = new ToolRegistry(); for (const n of names) if (this.tools.has(n)) r.tools.set(n, this.tools.get(n)); return r; }
  specs() { return Array.from(this.tools.values()).map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })); }
  describe() { return Array.from(this.tools.values()).map((t) => ({ name: t.name, perm: t.perm, description: t.description, parameters: t.parameters })); }

  async call(name, rawArgs, ctx) {
    const started = Date.now();
    const audit = (extra) => { try { ctx.audit && ctx.audit.record(Object.assign({ sessionId: ctx.sessionId, runId: ctx.runId, tool: name, ms: Date.now() - started }, extra)); } catch (_) { /* never block on audit */ } };
    const tool = this.tools.get(name);
    if (!tool) { audit({ decision: 'deny', ok: false, error: 'unknown tool' }); return { ok: false, denied: true, invalid: true, text: 'Error: unknown tool "' + name + '". Available: ' + this.names().join(', ') }; }
    let args = rawArgs;
    if (typeof args === 'string') { try { args = args.trim() ? JSON.parse(args) : {}; } catch (_) { audit({ decision: 'n/a', ok: false, error: 'bad json' }); return { ok: false, invalid: true, text: 'Error: arguments were not valid JSON.' }; } }
    const v = validate(tool.parameters, args || {});
    if (!v.ok) { audit({ decision: 'n/a', ok: false, error: 'invalid arguments', detail: v.errors.slice(0, 5), args: summarize(args) }); return { ok: false, invalid: true, text: 'Error: invalid arguments: ' + v.errors.join('; ') }; }
    args = v.value;
    let d = ctx.permissions.decide(tool, args);
    if (d.decision === 'ask') {
      if (!ctx.approvals) d = { decision: 'deny', reason: 'no approval channel' };
      else {
        ctx.emit && ctx.emit('approval.requested', { tool: name });
        const r = await ctx.approvals.request({ agent: ctx.agent, tool: name, args: summarize(args), sessionId: ctx.sessionId });
        d = { decision: r.decision, reason: r.reason };
      }
    }
    if (d.decision !== 'allow') { audit({ decision: 'deny', reason: d.reason, ok: false, args: summarize(args) }); return { ok: false, denied: true, text: 'Denied: ' + d.reason + '.' }; }
    let timer;
    try {
      const run = Promise.resolve(tool.run(args, ctx));
      const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(err('TOOL_TIMEOUT', 'tool timed out after ' + tool.timeoutMs + ' ms')), tool.timeoutMs); });
      const abort = new Promise((_, rej) => { if (ctx.signal) { if (ctx.signal.aborted) rej(err('ABORTED', 'cancelled')); else ctx.signal.addEventListener('abort', () => rej(err('ABORTED', 'cancelled')), { once: true }); } });
      let out = await Promise.race([run, timeout, abort]);
      if (typeof out !== 'string') out = JSON.stringify(out);
      const clipped = out.length > MAX_OUTPUT;
      if (clipped) out = out.slice(0, MAX_OUTPUT) + '\n[output cut at ' + MAX_OUTPUT + ' characters]';
      audit({ decision: 'allow', ok: true, bytes: out.length, clipped, args: summarize(args) });
      return { ok: true, text: out };
    } catch (e) {
      // a tool that refuses a path (PATH_DENIED) is a permission denial, not a plain failure: audit and count it as one
      const pd = e.code === 'PATH_DENIED';
      audit({ decision: pd ? 'deny' : 'allow', ok: false, error: e.code || 'ERROR', message: String(e.message).slice(0, 200), args: summarize(args) });
      if (e.code === 'ABORTED') throw e;
      return pd ? { ok: false, denied: true, text: 'Denied: ' + e.message } : { ok: false, text: 'Error: ' + e.message };
    } finally { clearTimeout(timer); }
  }
}

module.exports = { ToolRegistry, PERM_CLASSES, MAX_OUTPUT };

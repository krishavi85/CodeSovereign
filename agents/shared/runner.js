'use strict';
const { EventEmitter } = require('events');
const { Budget } = require('./budget');
const { err, now } = require('./util');

const MAX_CALLS_PER_TURN = 8;   // more calls than this in one model turn are dropped (the model is told nothing; they are counted in the run record)
const MAX_INVALID_STREAK = 3;   // consecutive invalid or unknown tool calls end the run
const RUNTIME_NOTE = '[runtime] The process was restarted while you were working. Your task is still the original request above. Continue it from the last step shown; do not start unrelated actions and do not repeat steps that already have results.';

/* One agent's run loop: model call -> tool calls -> model call ... until the model answers without tools, a budget runs out,
 * the run is cancelled, or the provider fails. Everything is written to the session log as it happens, so a crash loses at most
 * the model call that was in flight. Tool calls are executed one at a time, never re-run after a restart. */
class Runner extends EventEmitter {
  constructor(o) {
    super();
    this.agent = o.agent; this.provider = o.provider; this.registry = o.registry; this.store = o.store;
    this.permissions = o.permissions; this.approvals = o.approvals; this.audit = o.audit; this.log = o.logger;
    this.systemPrompt = o.systemPrompt; this.limits = o.limits || {}; this.ctxChars = o.ctxChars || 24000;
    this.active = new Map();
    this.gate = o.gate || null; // () => capability decision {level, blocked, reasons}; may only narrow what runs
  }

  isBusy(sessionId) { return this.active.has(sessionId); }
  activeRuns() { return Array.from(this.active.values()).map((a) => ({ runId: a.runId, sessionId: a.sessionId })); }
  // A cancelled run must not keep waiting for a person: the approvals it opened are declined at once (the safe direction; never an approval), so Stop ends the run now
  // instead of when the approval would have timed out.
  _declineApprovalsOf(runId) {
    const q = this.approvals;
    if (!q || typeof q.list !== 'function' || typeof q._settle !== 'function') return;
    for (const p of q.list()) { const b = p.info && p.info.binding; if ((b && b.runId === runId) || (p.info && p.info.runId === runId)) q._settle(p.id, 'deny', 'the run was cancelled'); }
  }
  cancel(runId) { for (const a of this.active.values()) if (a.runId === runId) { a.cancelled = true; a.controller.abort(); this._declineApprovalsOf(runId); return true; } return false; }
  cancelAll() { for (const a of this.active.values()) { a.cancelled = true; a.controller.abort(); this._declineApprovalsOf(a.runId); } }

  // keep the newest messages that fit in the character budget left after the system prompt and tool definitions (which are sent on every call)
  _fit(history, overhead) {
    const budget = Math.max(2000, this.ctxChars - (overhead || 0));
    let total = 0; const keep = [];
    for (let i = history.length - 1; i >= 0; i--) { const sz = String(history[i].content || '').length + 200; if (total + sz > budget && keep.length) break; total += sz; keep.unshift(history[i]); }
    const trimmed = keep.length < history.length;
    while (keep.length && keep[0].role === 'tool') keep.shift();
    return { messages: keep, trimmed };
  }

  async run(o) {
    const sessionId = o.sessionId;
    if (this.active.has(sessionId)) throw err('BUSY', 'this session already has a run in progress');
    const registry = o.registry || this.registry;
    const sys = typeof (o.systemPrompt || this.systemPrompt) === 'function' ? (o.systemPrompt || this.systemPrompt)(registry) : (o.systemPrompt || this.systemPrompt);
    const budget = new Budget(Object.assign({}, this.limits, o.limits || {}));
    const run = { id: this.store.newRunId(), sessionId, status: 'running', startedAt: now(), step: 0, parentRunId: o.parentRunId || null, resumed: !!o.resumed, error: null };
    this.store.saveRun(run);
    const ctl = new AbortController();
    const slot = { runId: run.id, sessionId, controller: ctl, cancelled: false };
    this.active.set(sessionId, slot);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, budget.limits.maxMs);
    const emit = (type, data) => { try { this.emit('event', Object.assign({ type, runId: run.id, sessionId, ts: now() }, data || {})); } catch (_) { /* listener bugs must not break a run */ } };
    const ctx = { agent: this.agent, sessionId, runId: run.id, permissions: this.permissions, approvals: this.approvals, audit: this.audit, signal: ctl.signal, emit, runner: this, depth: o.depth || 0, registry };
    if (o.userText) this.store.appendMessage(sessionId, o.origin ? { role: 'user', content: o.userText, origin: o.origin } : { role: 'user', content: o.userText }); // M3.12: origin = { kind, channel } assigned by the entry point, never by the text
    if (o.note) this.store.appendMessage(sessionId, { role: 'user', content: o.note, runtime: true });
    this.store.touch(sessionId);
    emit('run.started', { resumed: run.resumed });
    let text = '', lastSig = '', repeats = 0, invalidStreak = 0;
    const overhead = String(sys).length + JSON.stringify(registry.specs()).length;
    const finish = (status, error) => { run.status = status; run.error = error || null; run.finishedAt = now(); run.budget = budget.snapshot(); try { this.store.saveRun(run); } catch (_) { /* disk gone */ } };
    try {
      const gate = this.gate ? this.gate() : null;
      if (gate && gate.level !== 'ok') run.capability = { level: gate.level, codes: gate.reasons.map((r) => r.code), overridden: !!gate.overridden };
      if (gate && gate.blocked) {
        const info = { code: 'CAPABILITY_BLOCKED', message: 'blocked by the model capability policy: ' + gate.reasons.filter((r) => r.level === 'block').map((r) => r.message).join('; ') + (gate.suggestions && gate.suggestions.length ? ' (suggestion: ' + gate.suggestions.map((x) => x.setting + '=' + x.value + (x.requiresExplicitOptIn ? ', explicit opt-in' : '')).join('; ') + ')' : '') };
        finish('failed', info); this.store.appendMessage(sessionId, { role: 'event', kind: 'run.failed', content: 'Stopped: ' + info.message }); emit('run.failed', { error: info });
        return { runId: run.id, status: 'failed', error: info, text: '' };
      }
      for (;;) {
        if (ctl.signal.aborted) throw err('ABORTED', 'cancelled');
        const why = budget.check();
        if (why) { finish('failed', { code: 'BUDGET_EXCEEDED', message: why }); this.store.appendMessage(sessionId, { role: 'event', kind: 'run.failed', content: 'Stopped: ' + why }); emit('run.failed', { error: run.error }); return { runId: run.id, status: 'failed', error: run.error, text }; }
        budget.useTurn();
        const fit = this._fit(this.store.loadMessages(sessionId).filter((m) => m.role !== 'event'), overhead);
        if (fit.trimmed) { run.trimmedTurns = (run.trimmedTurns || 0) + 1; emit('context.trimmed', {}); }
        const res = await this.provider.chat({ messages: [{ role: 'system', content: sys }].concat(fit.messages), tools: registry.specs(), signal: ctl.signal, onDelta: (d) => emit('delta', { text: d }) });
        if (res.usage) budget.addTokens((res.usage.promptTokens || 0) + (res.usage.completionTokens || 0));
        if (res.unparsedToolCall) {
          // the model printed something shaped like a tool call instead of making one. It is never executed in native mode, and the run is
          // not reported as finished: a final answer made of call text would look like success to the user.
          this.store.appendMessage(sessionId, { role: 'assistant', content: res.text || '', unparsedToolCall: res.unparsedToolCall.name, usage: res.usage || undefined });
          const info = { code: 'TOOL_CALL_NOT_NATIVE', message: 'the model wrote a call to "' + res.unparsedToolCall.name + '" as plain text instead of a native tool call; it was not executed (tool-call mode: native)' };
          this.store.appendMessage(sessionId, { role: 'event', kind: 'run.failed', content: 'Failed: ' + info.message });
          finish('failed', info); emit('run.failed', { error: info });
          return { runId: run.id, status: 'failed', error: info, text: '' };
        }
        const all = res.toolCalls || [];
        const calls = all.slice(0, MAX_CALLS_PER_TURN);
        if (all.length > calls.length) run.droppedCalls = (run.droppedCalls || 0) + all.length - calls.length;
        this.store.appendMessage(sessionId, { role: 'assistant', content: res.text || '', tool_calls: calls.length ? calls : undefined, usage: res.usage ? Object.assign({}, res.usage, { ttftMs: res.ttftMs != null ? res.ttftMs : undefined }) : undefined, recoveredFromText: res.recoveredFromText || undefined });
        if (!calls.length) { text = res.text || '(the model returned no text)'; finish('done'); emit('run.finished', { text }); return { runId: run.id, status: 'done', text, budget: budget.snapshot() }; }
        for (const c of calls) {
          const sig = c.name + JSON.stringify(c.arguments || {});
          repeats = sig === lastSig ? repeats + 1 : 1; lastSig = sig;
          let r;
          if (repeats >= 4) { r = { ok: false, text: 'Error: the same call was repeated several times; stopping it.' }; }
          else if (!budget.useTool()) { r = { ok: false, text: 'Error: tool-call budget used up.' }; }
          else { emit('tool.requested', { tool: c.name }); r = await registry.call(c.name, c.arguments, ctx); }
          this.store.appendMessage(sessionId, { role: 'tool', tool_call_id: c.id, name: c.name, content: r.text, ok: r.ok, denied: r.denied || undefined });
          emit(r.denied ? 'tool.denied' : 'tool.result', { tool: c.name, ok: r.ok });
          run.toolCalls = (run.toolCalls || 0) + 1;
          if (res.recoveredFromText) run.recoveredCalls = (run.recoveredCalls || 0) + 1; else run.nativeCalls = (run.nativeCalls || 0) + 1;
          if (r.denied) run.deniedCalls = (run.deniedCalls || 0) + 1;
          if (r.invalid) { run.invalidCalls = (run.invalidCalls || 0) + 1; invalidStreak++; } else invalidStreak = 0;
          if (invalidStreak >= MAX_INVALID_STREAK) { finish('failed', { code: 'TOOL_ARGS_INVALID', message: 'the model sent ' + MAX_INVALID_STREAK + ' invalid tool calls in a row' }); this.store.appendMessage(sessionId, { role: 'event', kind: 'run.failed', content: 'Stopped: repeated invalid tool calls' }); emit('run.failed', { error: run.error }); return { runId: run.id, status: 'failed', error: run.error, text }; }
          if (repeats >= 6) { finish('failed', { code: 'LOOP_DETECTED', message: 'repeated identical tool calls' }); emit('run.failed', { error: run.error }); return { runId: run.id, status: 'failed', error: run.error, text }; }
        }
        run.step++; this.store.saveRun(run);
      }
    } catch (e) {
      if (e.code === 'ABORTED' || ctl.signal.aborted) {
        const code = timedOut ? 'RUN_TIMEOUT' : (slot.cancelled ? 'CANCELLED' : 'ABORTED');
        finish(timedOut ? 'failed' : 'cancelled', timedOut ? { code, message: 'run exceeded its time budget' } : null);
        this.store.appendMessage(sessionId, { role: 'event', kind: 'run.' + (timedOut ? 'failed' : 'cancelled'), content: timedOut ? 'Stopped: time budget used up' : 'Cancelled' });
        emit(timedOut ? 'run.failed' : 'run.cancelled', timedOut ? { error: run.error } : {});
        return { runId: run.id, status: run.status, error: run.error, text };
      }
      const info = { code: e.code || 'ERROR', message: String(e.message).slice(0, 400) };
      this.log && this.log.error('run failed', { runId: run.id, code: info.code, message: info.message });
      finish('failed', info);
      this.store.appendMessage(sessionId, { role: 'event', kind: 'run.failed', content: 'Failed: ' + info.message });
      emit('run.failed', { error: info });
      return { runId: run.id, status: 'failed', error: info, text };
    } finally { clearTimeout(timer); this.active.delete(sessionId); }
  }

  /* After a crash: runs still marked 'running' have no process behind them. Close each one, repair a dangling tool call (the tool is
   * NOT re-run), and say what should happen next: 'resume' (continue the work) or 'closed' (nothing to do). */
  recover() {
    const out = [];
    for (const r of this.store.listRuns()) {
      if (r.status !== 'running') continue;
      const msgs = this.store.loadMessages(r.sessionId).filter((m) => m.role !== 'event');
      const last = msgs[msgs.length - 1];
      let action = 'resume', note = null;
      if (!last) action = 'closed';
      else if (last.role === 'assistant' && !(last.tool_calls && last.tool_calls.length)) action = 'closed';
      else if (last.role === 'assistant') {
        for (const c of last.tool_calls) this.store.appendMessage(r.sessionId, { role: 'tool', tool_call_id: c.id, name: c.name, content: 'Interrupted by a restart; whether this tool call ran is unknown (it may have completed before the restart). For a file operation, check the workspace before repeating it.', ok: false, interrupted: true });
        note = RUNTIME_NOTE;
      } else if (last.role === 'tool') note = RUNTIME_NOTE;
      r.status = 'interrupted'; r.finishedAt = now(); r.recovery = { action, at: now() };
      this.store.saveRun(r);
      out.push({ runId: r.id, sessionId: r.sessionId, action, note, parentRunId: r.parentRunId });
    }
    return out;
  }
}

module.exports = { Runner, RUNTIME_NOTE };

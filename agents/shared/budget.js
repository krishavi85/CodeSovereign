'use strict';
const DEFAULTS = { maxTurns: 12, maxToolCalls: 20, maxMs: 300000, maxTokens: 60000 };

// execution budget for one run: turns (model calls), tool calls, wall time, tokens. check() returns the reason a run must stop, or null
class Budget {
  constructor(limits) {
    this.limits = Object.assign({}, DEFAULTS, limits || {});
    this.turns = 0; this.toolCalls = 0; this.tokens = 0; this.started = Date.now();
  }
  useTurn() { this.turns++; }
  useTool() { this.toolCalls++; return this.toolCalls <= this.limits.maxToolCalls; }
  addTokens(n) { this.tokens += Number(n) || 0; }
  check() {
    if (this.turns >= this.limits.maxTurns) return 'turn budget (' + this.limits.maxTurns + ') used up';
    if (this.tokens >= this.limits.maxTokens) return 'token budget (' + this.limits.maxTokens + ') used up';
    if (Date.now() - this.started >= this.limits.maxMs) return 'time budget (' + this.limits.maxMs + ' ms) used up';
    return null;
  }
  snapshot() { return { turns: this.turns, toolCalls: this.toolCalls, tokens: this.tokens, ms: Date.now() - this.started, limits: this.limits }; }
}

module.exports = { Budget, DEFAULTS };

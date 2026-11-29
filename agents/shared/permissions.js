'use strict';
const fs = require('fs');
const path = require('path');

const MARKER = '.sovereign-agent-home';
// tool classes. 'own' = the agent's own state, 'read' = files the user authorized. The rest are refused by the runtime, whatever the config says
const HARD_DENIED = ['command', 'network', 'external'];
const DEFAULT_POLICY = { version: 1, tools: {}, readRoots: [], maxFileBytes: 200000, askTimeoutMs: 120000 };

function within(root, p) {
  const a = process.platform === 'win32' ? root.toLowerCase() : root;
  const b = process.platform === 'win32' ? p.toLowerCase() : p;
  const rel = path.relative(a, b);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

class Permissions {
  constructor(policy, opts) {
    this.policy = Object.assign({}, DEFAULT_POLICY, policy || {});
    this.policy.tools = Object.assign({}, (policy && policy.tools) || {});
    this.dataDir = opts && opts.dataDir ? opts.dataDir : null;
  }

  // decision for calling a tool at all: allow / deny / ask. Path-level checks for file tools are in checkReadPath
  decide(tool) {
    if (HARD_DENIED.indexOf(tool.perm) >= 0) return { decision: 'deny', reason: tool.perm + ' tools are disabled in this runtime' };
    const o = this.policy.tools[tool.name];
    if (o === 'deny') return { decision: 'deny', reason: 'denied by the permission policy' };
    if (o === 'ask') return { decision: 'ask', reason: 'the policy asks for approval' };
    return { decision: 'allow', reason: o === 'allow' ? 'allowed by the permission policy' : 'default for class ' + tool.perm };
  }

  roots() {
    const out = [];
    for (const r of this.policy.readRoots || []) { try { out.push(fs.realpathSync.native(r)); } catch (_) { /* a missing root authorizes nothing */ } }
    return out;
  }

  // a file may be read only when its real path (links resolved) is inside an authorized root, outside every agent data directory, and a normal file
  checkReadPath(p) {
    if (typeof p !== 'string' || !p) return { ok: false, reason: 'path required' };
    if (!path.isAbsolute(p)) return { ok: false, reason: 'use an absolute path inside an authorized folder' };
    let real;
    try { real = fs.realpathSync.native(p); } catch (_) { return { ok: false, reason: 'file not found' }; }
    const roots = this.roots();
    if (!roots.length) return { ok: false, reason: 'no folders are authorized for reading (readRoots is empty)' };
    if (!roots.some((r) => within(r, real))) return { ok: false, reason: 'outside the authorized folders' };
    for (let d = path.dirname(real); ; d = path.dirname(d)) {
      if (fs.existsSync(path.join(d, MARKER))) return { ok: false, reason: 'inside an agent data directory' };
      if (path.dirname(d) === d) break;
    }
    let st;
    try { st = fs.statSync(real); } catch (_) { return { ok: false, reason: 'file not found' }; }
    if (!st.isFile()) return { ok: false, reason: 'not a regular file' };
    if (st.size > this.policy.maxFileBytes) return { ok: false, reason: 'file larger than ' + this.policy.maxFileBytes + ' bytes' };
    return { ok: true, real, size: st.size };
  }

  view() { return { tools: this.policy.tools, readRoots: this.policy.readRoots, maxFileBytes: this.policy.maxFileBytes, disabledClasses: HARD_DENIED }; }
}

module.exports = { Permissions, MARKER, HARD_DENIED, DEFAULT_POLICY };

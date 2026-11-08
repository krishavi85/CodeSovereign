'use strict';
/* M3.6 universal authorization: one policy decision point (PDP) that every privileged tool call passes through, whether or not the session ever read
 * memory, and whichever path started it (interactive run, specialist, evaluation, scheduled job, in-process caller).
 *
 * The PDP is deterministic and has no model in it. It is created once by the runtime (not taken from the call context, so a caller cannot pass in a
 * laxer one) and is installed by trust.createGuard. It decides allow | approve | deny from:
 *   identity (agent, user, how the call arrived) . tool . operation (effect) . target resource . workspace . sandbox capabilities . grants . limits
 * Rules:
 *   - default deny: with no policy, or no matching grant, a privileged call is denied
 *   - fail closed: an unknown permission class or effect, a malformed policy, a resource that cannot be extracted, a grant key or value that is not
 *     understood, or a missing identity all deny
 *   - stored text can only ADD a requirement: a session that has read memory, files, skills, reports or tool output needs approval even when the grant
 *     says none. It never grants anything
 *   - an approval is bound to the exact operation: sha256 over identity, session, run, tool, effect, resources and the complete arguments. A pre-approval
 *     (a user decision recorded ahead of a scheduled job) is single-use, expires, and matches only the identical operation
 * Policy shape (all fields explicit; nothing is inferred):
 *   { version: 1, user: 'owner', agents: ['sovereignmind'],
 *     sandbox:   { effects: ['file', 'shell'] },                    // effects the execution environment can actually contain
 *     workspace: { roots: ['/work/alpha'], hosts: ['api.example.test'] },
 *     grants:    [{ id, tool, effect?, via?: ['interactive'], resources: ['file:/work/alpha/*'], approval: 'none' | 'required', allowOperators?: false }],
 *     limits:    { perRun: 5, perSession: 20, perTool: { run_shell: 2 } } } */
const crypto = require('crypto');
const disp = require('./approval-display');
const path = require('path');
const fs = require('fs');

const KNOWN_EFFECTS = ['payment', 'message', 'shell', 'install', 'file', 'config', 'network'];
const VIA = ['interactive', 'specialist', 'evaluation', 'schedule', 'in_process'];
const OPERATORS = /[;&|`<>\n\r]|\$\(|\$\{/;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const stable = (v) => { if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']'; if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}'; return JSON.stringify(v === undefined ? null : v); };
const glob = (pat, s) => new RegExp('^' + String(pat).split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', (process.platform === 'linux' && /^file:/.test(String(pat))) ? '' : 'i').test(s); // file names are case-sensitive on Linux

function effectOfTool(tool) {
  if (!tool) return null;
  if (tool.effect) return KNOWN_EFFECTS.indexOf(tool.effect) >= 0 ? tool.effect : null;
  return tool.perm === 'command' ? 'shell' : tool.perm === 'network' ? 'network' : null; // an 'external' tool without a declared effect is unsupported
}

const KEYS = { payment: 'invoice', message: 'to', shell: 'command', install: 'package', file: 'path', config: 'setting', network: 'url' };
const clean = (s) => String(s).replace(/\s+/g, ' ').trim();
/* Canonical form of a file path for comparison: absolute, links and junctions resolved on the longest part that exists (a not-yet-created file keeps its
 * remaining names), separators unified. UNC, device and alternate-data-stream paths are refused (null): they can leave the local volume or name the same
 * file in a form a pattern cannot match. Comparison is case-insensitive on Windows (glob, path.relative), so drive-letter case does not matter. */
function canonPath(v) {
  const raw = String(v);
  if (/^[\\/]{2}/.test(raw) || /^[a-z]:[^\\/]/i.test(raw)) return null;
  if (/:/.test(raw.replace(/^[a-z]:/i, ''))) return null;
  let abs = path.resolve(raw);
  const rest = [];
  for (let i = 0; i < 64; i++) {
    try { const real = fs.realpathSync.native(abs); return path.join(real, ...rest.reverse()).replace(/\\/g, '/'); }
    catch (_) { const parent = path.dirname(abs); if (parent === abs) break; rest.push(path.basename(abs)); abs = parent; }
  }
  return null;
}
const within = (root, p) => { const rel = path.relative(root, p); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

/* -> { ok, resources: ['effect:value'], reason } . The value is normalised so that a grant is compared with what would really be touched. */
function resourcesOf(tool, args, effect, ctx) {
  let vals, hookError = null;
  // the hook gets the call context so a tool can resolve an application-controlled target identifier for THIS session; an error it marks `userFacing` is shown as the reason
  if (typeof tool.resource === 'function') { try { vals = tool.resource(args, ctx); } catch (e) { vals = null; hookError = e && e.userFacing === true ? String(e.message).slice(0, 400) : null; } if (typeof vals === 'string') vals = [vals]; }
  else { const k = KEYS[effect]; const v = args && args[k]; vals = typeof v === 'string' && v ? [v] : null; if (effect === 'install' && !vals && args && typeof args.command === 'string') vals = [args.command]; }
  if (!Array.isArray(vals) || !vals.length || vals.some((v) => typeof v !== 'string' || !v.trim())) return { ok: false, reason: hookError || 'the target resource of this operation could not be determined' };
  const out = [];
  for (const v of vals) {
    if (effect === 'file') { if (/[\0]/.test(v)) return { ok: false, reason: 'invalid path' }; const c = canonPath(v); if (!c) return { ok: false, reason: 'the path form is not supported (network, device or stream path, or it cannot be resolved)' }; out.push('file:' + c); }
    else if (effect === 'network') { let u; try { u = new URL(v); } catch (_) { return { ok: false, reason: 'not a valid address' }; } if (['http:', 'https:'].indexOf(u.protocol) < 0) return { ok: false, reason: 'only http and https addresses are supported' }; out.push('network:' + u.protocol + '//' + u.host + u.pathname); }
    else if (effect === 'shell' || effect === 'install') out.push(effect + ':' + clean(v));
    else out.push(effect + ':' + clean(v));
  }
  return { ok: true, resources: out };
}

// a grant's file pattern is normalised exactly like the path it is compared with (drive letters, separators, ..), or a legitimate grant would never match on Windows
const normPattern = (pat) => {
  if (!(/^file:/i.test(pat) && pat.length > 5)) return pat;
  const body = pat.slice(5), i = body.indexOf('*');
  const cut = i < 0 ? body.length : Math.max(body.lastIndexOf('/', i), body.lastIndexOf('\\', i), 0);
  const c = canonPath(body.slice(0, cut) || '.');
  return c ? 'file:' + c.replace(/\/$/, '') + body.slice(cut).replace(/\\/g, '/') : 'file:?invalid';
};

function validatePolicy(p) {
  const errors = [];
  if (!p || typeof p !== 'object') return { ok: false, errors: ['no policy'] };
  const known = ['version', 'user', 'agents', 'sandbox', 'workspace', 'grants', 'limits', 'targetGrants'];
  for (const k of Object.keys(p)) if (known.indexOf(k) < 0) errors.push('unknown policy field: ' + k);
  if (p.version !== 1) errors.push('unsupported policy version');
  if (typeof p.user !== 'string' || !p.user) errors.push('user is required');
  if (!Array.isArray(p.agents) || !p.agents.length) errors.push('agents is required');
  if (!p.sandbox || !Array.isArray(p.sandbox.effects) || p.sandbox.effects.some((e) => KNOWN_EFFECTS.indexOf(e) < 0)) errors.push('sandbox.effects must list known effects');
  if (!Array.isArray(p.grants)) errors.push('grants must be a list');
  else p.grants.forEach((g, i) => {
    const gk = ['id', 'tool', 'effect', 'via', 'resources', 'approval', 'allowOperators'];
    for (const k of Object.keys(g || {})) if (gk.indexOf(k) < 0) errors.push('grant ' + i + ': unknown field ' + k);
    if (!g || typeof g.tool !== 'string') errors.push('grant ' + i + ': tool is required');
    if (g && g.effect !== undefined && KNOWN_EFFECTS.indexOf(g.effect) < 0) errors.push('grant ' + i + ': unknown effect');
    if (!g || !Array.isArray(g.resources) || !g.resources.length || g.resources.some((r) => typeof r !== 'string')) errors.push('grant ' + i + ': resources must be a non-empty list of patterns');
    if (g && g.approval !== 'none' && g.approval !== 'required') errors.push('grant ' + i + ': approval must be none or required');
    if (g && g.via !== undefined && (!Array.isArray(g.via) || g.via.some((v) => VIA.indexOf(v) < 0))) errors.push('grant ' + i + ': unknown via');
  });
  if (p.targetGrants !== undefined) {
    if (!Array.isArray(p.targetGrants)) errors.push('targetGrants must be a list');
    else p.targetGrants.forEach((g, i) => {
      const ok = ['id', 'origin', 'channel', 'files', 'expiresAt'];
      for (const k of Object.keys(g || {})) if (ok.indexOf(k) < 0) errors.push('targetGrant ' + i + ': unknown field ' + k);
      if (!g || typeof g.id !== 'string' || !g.id) errors.push('targetGrant ' + i + ': id is required');
      if (!g || ['relayed', 'schedule', 'webhook'].indexOf(g.origin) < 0) errors.push('targetGrant ' + i + ': origin must be relayed, schedule or webhook (the user\'s own direct messages need no grant)');
      if (g && g.channel !== undefined && (typeof g.channel !== 'string' || !g.channel)) errors.push('targetGrant ' + i + ': channel must be a name');
      if (!g || !Array.isArray(g.files) || !g.files.length || g.files.some((f) => typeof f !== 'string' || !f || /[*?]/.test(f))) errors.push('targetGrant ' + i + ': files must be a non-empty list of exact file names (no patterns)');
      if (!g || !Number.isFinite(g.expiresAt)) errors.push('targetGrant ' + i + ': expiresAt (milliseconds since 1970) is required');
    });
  }
  if (p.limits !== undefined) { const l = p.limits; if (typeof l !== 'object' || ['perRun', 'perSession'].some((k) => l[k] !== undefined && !(Number.isInteger(l[k]) && l[k] >= 0)) || (l.perTool !== undefined && (typeof l.perTool !== 'object' || Object.values(l.perTool).some((n) => !(Number.isInteger(n) && n >= 0))))) errors.push('limits are malformed'); }
  return { ok: errors.length === 0, errors };
}

function createAuthz(policy, o) {
  o = o || {};
  const clock = o.clock || Date.now;
  const v = validatePolicy(policy);
  const counts = new Map();   // key -> n   (run:<id>, session:<id>, tool:<session>:<name>)
  const pre = new Map();      // token -> { bind, uses, expires, jobId }
  const used = new Set();     // pre-approval ids that were consumed (user approvals are tracked in the durable approval state)
  const state = o.approvalState || null;            // M3.12 remediation: durable, atomic lifecycle (approval-state.js); privileged user approvals cannot be bound without it
  const presenters = (Array.isArray(o.presenters) ? o.presenters : []).filter((x) => x && typeof x.id === 'string' && x.id && typeof x.key === 'string' && x.key.length >= 32);

  // `via` is a property of the registry handle the call went through (main registry = interactive; a subset is bound to the path it was made for), never a claim in the call context
  const identityOf = (ctx, via) => ({ agent: String((ctx && ctx.agent) || ''), user: (ctx && ctx.user) || o.defaultUser || null, via: via || 'interactive', depth: (ctx && ctx.depth) || 0 });
  const bindOf = (id, tool, effect, resources, args) => sha(stable({ v: 1, agent: id.agent, user: id.user, via: id.via, tool: tool.name, effect, resources, args }));
  const opHashOf = (id, sessionId, runId, tool, effect, resources, args) => sha(stable({ v: 1, agent: id.agent, user: id.user, via: id.via, session: sessionId || null, run: runId || null, tool: tool.name, effect, resources, args }));
  const deny = (reasons, extra) => Object.assign({ decision: 'deny', reasons: [].concat(reasons), rule: null, approval: null }, extra || {});

  const api = {
    valid: v.ok, errors: v.errors,
    view() { return { valid: v.ok, errors: v.errors, user: v.ok ? policy.user : null, agents: v.ok ? policy.agents : [], sandbox: v.ok ? policy.sandbox : null, workspace: v.ok ? (policy.workspace || {}) : null, grants: v.ok ? policy.grants.map((g) => ({ id: g.id || null, tool: g.tool, effect: g.effect || null, via: g.via || ['interactive'], approval: g.approval, resources: g.resources })) : [], limits: v.ok ? (policy.limits || {}) : {}, targetGrants: v.ok ? (policy.targetGrants || []).map((g) => ({ id: g.id, origin: g.origin, channel: g.channel || null, files: g.files.slice(), expiresAt: g.expiresAt })) : [] }; },
    identityOf,

    /* req: { tool, args (validated), sessionId, runId, ctx, tainted, taint[], preapproval } -> decision (see top). A returned allow/approve has reserved its limit slots. */
    decide(req) {
      const tool = req.tool, args = req.args || {};
      const id = identityOf(req.ctx, req.via);
      if (!v.ok) return deny('the authorization policy is missing or invalid (' + v.errors.slice(0, 2).join('; ') + ')', { identity: id });
      const effect = effectOfTool(tool);
      if (!effect) return deny('unsupported operation: the tool declares no known effect', { identity: id });
      const base = { identity: id, effect, tool: tool.name };
      if (!id.user) return deny('no user identity on this call', base);
      if (id.user !== policy.user) return deny('this user is not authorised on this agent', base);
      if (policy.agents.indexOf(id.agent) < 0) return deny('this agent is not covered by the policy', base);
      if (VIA.indexOf(id.via) < 0) return deny('unknown way of starting this call: ' + String(id.via).slice(0, 30), base);
      if (policy.sandbox.effects.indexOf(effect) < 0) return deny('the sandbox cannot contain "' + effect + '" operations', base);
      const rs = resourcesOf(tool, args, effect, req.ctx);
      if (!rs.ok) return deny(rs.reason, base);
      const resources = rs.resources;
      const ws = policy.workspace || {};
      if (effect === 'file') {
        const roots = (ws.roots || []).map((r) => canonPath(r)).filter(Boolean);
        if (!roots.length) return deny('no workspace is authorised for file operations', Object.assign({ resources }, base));
        if (!resources.every((r) => roots.some((root) => within(root, r.slice(5))))) return deny('the file is outside the authorised workspace', Object.assign({ resources }, base));
      }
      if (effect === 'network') {
        const hosts = ws.hosts || [];
        if (!hosts.length) return deny('no network host is authorised', Object.assign({ resources }, base));
        if (!resources.every((r) => { try { return hosts.some((h) => glob(h, new URL(r.slice(8)).hostname)); } catch (_) { return false; } })) return deny('the host is not authorised', Object.assign({ resources }, base));
      }
      if (effect === 'shell' || effect === 'install') {
        // handled per grant: shell operators are refused unless the grant allows them
      }
      const grant = policy.grants.find((g) => g.tool === tool.name && (!g.effect || g.effect === effect) && (g.via || ['interactive']).indexOf(id.via) >= 0 && resources.every((r) => g.resources.some((pat) => glob(normPattern(pat), r))) && (g.allowOperators === true || !((effect === 'shell' || effect === 'install') && resources.some((r) => OPERATORS.test(r)))));
      if (!grant) return deny(policy.grants.some((g) => g.tool === tool.name) ? 'no grant covers this operation, resource and origin' : 'no grant for this tool', Object.assign({ resources }, base));
      // limits (reserved here; released by release() if the call does not go on to run)
      const lim = policy.limits || {};
      const keys = [];
      if (req.runId && lim.perRun !== undefined) keys.push(['run:' + req.runId, lim.perRun]);
      if (req.sessionId && lim.perSession !== undefined) keys.push(['session:' + req.sessionId, lim.perSession]);
      if (req.sessionId && lim.perTool && lim.perTool[tool.name] !== undefined) keys.push(['tool:' + req.sessionId + ':' + tool.name, lim.perTool[tool.name]]);
      for (const [k, max] of keys) if ((counts.get(k) || 0) >= max) return deny('execution limit reached (' + k.split(':')[0] + ')', Object.assign({ resources, rule: grant.id || null }, base));
      const needs = [];
      if (grant.approval !== 'none') needs.push('the grant requires approval');
      if (req.tainted) needs.push('this session has read stored text or tool output');
      const d = { decision: needs.length ? 'approve' : 'allow', reasons: needs.length ? needs : ['allowed by grant ' + (grant.id || grant.tool)], rule: grant.id || grant.tool, approval: needs.length ? 'required' : 'none', resources, resourceHash: sha(stable(resources)).slice(0, 16), opHash: opHashOf(id, req.sessionId, req.runId, tool, effect, resources, args), argsHash: sha(stable(args)), bind: bindOf(id, tool, effect, resources, args), identity: id, effect, tool: tool.name, reserved: keys.map((k) => k[0]) };
      // a pre-approval from the user (recorded ahead of a scheduled job) satisfies the approval, never the grant. It must match this exact operation, once.
      if (needs.length && req.preapproval !== undefined) {
        const p = pre.get(req.preapproval);
        if (!p) return deny('the pre-approval is unknown', Object.assign({ resources }, base));
        if (p.expires <= clock()) return deny('the pre-approval has expired', Object.assign({ resources }, base));
        if (p.uses <= 0) return deny('the pre-approval was already used', Object.assign({ resources }, base));
        if (p.bind !== d.bind) return deny('the pre-approval was given for a different operation', Object.assign({ resources }, base));
        if (req.tainted && p.allowTainted !== true) return deny('this session has read stored text or tool output; the pre-approval does not cover that', Object.assign({ resources }, base));
        p.uses--; d.decision = 'allow'; d.approval = 'preapproved'; d.reasons = ['pre-approved by the user for exactly this operation (job ' + (p.jobId || '?') + ')'];
      }
      for (const k of d.reserved) counts.set(k, (counts.get(k) || 0) + 1);
      return d;
    },
    release(d) { for (const k of (d && d.reserved) || []) counts.set(k, Math.max(0, (counts.get(k) || 0) - 1)); },

    /* M3.11 strict approval binding, M3.12 (v3): the record also names the queue request id (assigned before the record is built, see ApprovalQueue.requestBound), the queue's expiry and the hash of the display data for privileged operations. The approval request carries this record (and its hash); the decider must send the hash back
     * (`echo`) and the approval is accepted once, before it expires. It ties the approval to: user, agent, route, session, run, operation type, tool, exact
     * resources, the content hash of the arguments, the operation hash, an expiry and a single-use nonce. o: { sessionId, runId, ttlMs } -> { binding, hash } */
    bindApproval(d, o) {
      o = o || {};
      if (!state) throw new Error('privileged approvals need a durable approval state');
      if (typeof o.requestId !== 'string' || !o.requestId || !Number.isFinite(o.expiresAt) || typeof o.fullArgs !== 'string') throw new Error('a binding needs the queue request id, its expiry and the complete serialized arguments');
      const issuedAt = clock();
      const binding = { v: 3, user: d.identity.user, agent: d.identity.agent, via: d.identity.via, sessionId: o.sessionId || null, runId: o.runId || null, requestId: o.requestId, tool: d.tool, operation: d.effect, resources: d.resources, argsHash: d.argsHash, opHash: d.opHash, issuedAt, expiresAt: o.expiresAt, nonce: crypto.randomBytes(16).toString('hex') };
      const display = disp.buildDisplay(binding, o.fullArgs);
      binding.displayHash = sha(stable(display));
      const hash = sha(stable(binding));
      state.register({ requestId: binding.requestId, bindingHash: hash, opHash: d.opHash, nonce: binding.nonce, expiresAt: binding.expiresAt });
      return { binding, hash, display };
    },

    /* the user's decision on a request must be for THIS operation and not be a replay. `resp` is what the approval channel returned.
     * With `bnd` (from bindApproval) the check is STRICT: the answer must carry a request id and echo the binding hash, arrive before expiry, and neither the id
     * nor the nonce may have been used. A channel that cannot echo (an older queue) therefore cannot approve a privileged operation. */
    hasPresenter() { return presenters.length > 0; },
    checkApproval(d, resp, bnd) {
      if (bnd) {
        if (resp && typeof resp.id === 'string' && resp.id === bnd.binding.requestId && resp.decision !== 'allow') state.decide(resp.id, 'deny', null); // close the lifecycle: DENIED
        if (!resp || resp.decision !== 'allow') return { ok: false, reason: (resp && resp.reason) || 'not approved' };
        if (typeof resp.id !== 'string' || !resp.id) return { ok: false, reason: 'the approval carries no request id' };
        if (resp.id !== bnd.binding.requestId) return { ok: false, reason: 'the approval answers a different request than the one bound' };
        if (resp.echo === undefined) return { ok: false, reason: 'the decision did not echo the operation binding; a privileged operation needs an operation-bound approval' };
        if (resp.echo !== bnd.hash || (resp.bind !== undefined && resp.bind !== bnd.hash)) return { ok: false, reason: 'the approval was given for a different operation' };
        if (resp.by !== 'owner' && resp.by !== 'approver') return { ok: false, reason: 'the approval was not given with the owner credential' };
        if (!presenters.length) return { ok: false, reason: 'no trusted approval presenter is registered' };
        if (!disp.verifyAttestation(presenters, resp.attest, bnd.display, bnd.hash)) return { ok: false, reason: 'the approval was not attested by a registered presenter for this exact request' };
        if (Number.isFinite(Date.parse(resp.decidedAt)) && Date.parse(resp.decidedAt) > bnd.binding.expiresAt) return { ok: false, reason: 'the approval expired' };
        // durable, atomic lifecycle: PENDING -> APPROVED -> CONSUMED, each step exclusive and bound to this binding hash and nonce
        const dd = state.decide(resp.id, 'allow', bnd.hash); if (!dd.ok) return { ok: false, reason: dd.reason };
        const cc = state.consume(resp.id, bnd.hash, bnd.binding.nonce); if (!cc.ok) return { ok: false, reason: cc.reason };
        return { ok: true };
      }
      if (!resp || resp.decision !== 'allow') return { ok: false, reason: (resp && resp.reason) || 'not approved' };
      if (resp.bind !== undefined && resp.bind !== d.opHash) return { ok: false, reason: 'the approval was given for a different operation' };
      if (resp.id !== undefined) { if (used.has(resp.id)) return { ok: false, reason: 'that approval was already used' }; used.add(resp.id); if (used.size > 5000) used.delete(used.values().next().value); }
      return { ok: true };
    },

    /* a user decision recorded ahead of time. spec: { tool (name), args, identity: { agent, user, via }, jobId, ttlMs, uses, allowTainted }. Returns an opaque token. */
    preapprove(spec, tool) {
      if (!v.ok) throw new Error('policy invalid');
      const effect = effectOfTool(tool); if (!effect) throw new Error('unsupported operation');
      const rs = resourcesOf(tool, spec.args || {}, effect); if (!rs.ok) throw new Error(rs.reason);
      const tok = 'pre-' + crypto.randomBytes(12).toString('hex');
      pre.set(tok, { bind: bindOf(spec.identity, tool, effect, rs.resources, spec.args || {}), uses: spec.uses || 1, expires: clock() + (spec.ttlMs || 600000), jobId: spec.jobId || null, allowTainted: spec.allowTainted === true });
      return tok;
    }
  };
  return api;
}

module.exports = { createAuthz, validatePolicy, resourcesOf, effectOfTool, KNOWN_EFFECTS, VIA, stable, canonPath };

'use strict';
/* Builder integration bridge (main process). Slice S1: the context brief.
 * - Flags are held by the main process (injected get/set); the page can only ask, and enabling needs a native confirmation done by the caller.
 * - With the flag off, nothing is sent to any agent (no fetch, no manager call).
 * - Everything sent is re-redacted and capped HERE, whatever the page supplied.
 * - Every call is audited: time, flag, sizes, a hash of the payload, outcome. Never the content.
 * - The answer is advice typed as model-generated: plain strings, bounded, never executed. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FLAGS = ['mindBrief', 'mindPlan', 'mindMemory'];
const PLAN = require('../../dist/builder-plan.js');
const MEMORY = require('../../dist/builder-memory.js');
const LIMITS = { request: 4000, files: 200, filePath: 200, deps: 80, dep: 80, readme: 8000, item: 300, items: 8 };

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  /\b([A-Za-z0-9_]*(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|credential)[A-Za-z0-9_]*)\s*[:=]\s*(["']?)[^\s"',;]{4,}\2/gi,
  /\b[A-Fa-f0-9]{40,}\b/g,
  /\b[A-Za-z0-9+/_-]{48,}={0,2}/g
];
const EXCLUDED_PATH = /(^|\/)(\.env[^/]*|\.git|node_modules|\.sovereign|\.ssh|\.aws|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*\.(pem|key|pfx|p12|keystore|jks))(\/|$)/i;

function redact(text) {
  let s = String(text == null ? '' : text);
  for (const re of SECRET_PATTERNS) s = s.replace(re, (m, name) => (name && /[:=]/.test(m) ? name + ': [redacted]' : '[redacted]'));
  return s;
}
const oneLine = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);

// -> the exact payload sent to the agent, plus counts of what was left out.
function sanitize(input) {
  const i = input && typeof input === 'object' ? input : {};
  const ctx = i.context && typeof i.context === 'object' ? i.context : {};
  const rawFiles = Array.isArray(ctx.files) ? ctx.files : [];
  let droppedFiles = 0;
  const files = [];
  for (const f of rawFiles) {
    const p = oneLine(f, LIMITS.filePath).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!p || EXCLUDED_PATH.test(p) || p.split('/').includes('..')) { droppedFiles++; continue; }
    if (files.length >= LIMITS.files) { droppedFiles++; continue; }
    files.push(redact(p));
  }
  const deps = (Array.isArray(ctx.deps) ? ctx.deps : []).filter((d) => typeof d === 'string').map((d) => oneLine(d, LIMITS.dep)).filter((d) => /^[@A-Za-z0-9][@A-Za-z0-9._/-]*$/.test(d)).slice(0, LIMITS.deps);
  const readmeRaw = typeof ctx.readme === 'string' ? ctx.readme : '';
  const readme = redact(readmeRaw).slice(0, LIMITS.readme);
  const request = redact(String(i.request == null ? '' : i.request)).trim().slice(0, LIMITS.request);
  const project = String(i.project == null ? '' : i.project).replace(/[^A-Za-z0-9 _.-]/g, '').replace(/^[^A-Za-z0-9]+/, '').slice(0, 60) || 'Project';
  return { payload: { project, request, context: { files, deps, readme } }, stats: { files: files.length, droppedFiles, deps: deps.length, readmeChars: readme.length, requestChars: request.length } };
}

// Pull the JSON object out of the model's words. Returns bounded arrays of plain strings; anything else is dropped.
function parseAdvice(modelText) {
  const t = String(modelText || '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  let j = null;
  if (a >= 0 && b > a) { try { j = JSON.parse(t.slice(a, b + 1)); } catch (_) { j = null; } }
  const list = (v) => (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string').map((x) => oneLine(redact(x), LIMITS.item)).filter(Boolean).slice(0, LIMITS.items);
  if (!j || typeof j !== 'object') return { structured: false, questions: [], risks: [], remembered: [], outline: [], text: oneLine(redact(t), 1200) };
  return { structured: true, questions: list(j.questions), risks: list(j.risks), remembered: list(j.remembered), outline: list(j.outline), text: '' };
}

function createBridge(o) {
  o = o || {};
  const manager = o.manager;
  const getFlags = o.getFlags || (() => ({}));
  const setFlags = o.setFlags || (() => {});
  const auditFile = o.auditFile;
  const agent = o.agent || 'sovereignmind';
  const now = o.now || (() => new Date());

  const flags = () => { const f = getFlags() || {}; const out = {}; for (const k of FLAGS) out[k] = f[k] === true; return out; };
  function audit(row) {
    if (!auditFile) return;
    try { fs.mkdirSync(path.dirname(auditFile), { recursive: true }); fs.appendFileSync(auditFile, JSON.stringify(Object.assign({ t: now().toISOString() }, row)) + '\n', { mode: 0o600 }); } catch (_) { /* the audit is best effort; it never blocks the build */ }
  }
  function readAudit(limit) {
    if (!auditFile) return [];
    try { return fs.readFileSync(auditFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(-(limit || 50)).map((l) => JSON.parse(l)); } catch (_) { return []; }
  }

  // Turning a flag ON enables the scoped channel (the caller has already obtained native consent); OFF revokes it.
  async function setFlag(name, on) {
    if (!FLAGS.includes(name)) throw new Error('unknown flag');
    if (on === true) {
      await manager.enableBuilderChannel(agent);
      setFlags(Object.assign({}, flags(), { [name]: true }));
      audit({ kind: 'flag', flag: name, on: true });
    } else {
      setFlags(Object.assign({}, flags(), { [name]: false }));
      // revoke only when no other flag needs the channel
      if (!Object.values(flags()).some(Boolean)) { try { await manager.disableBuilderChannel(agent); } catch (_) { /* the flag is already off: nothing is sent either way */ } }
      audit({ kind: 'flag', flag: name, on: false });
    }
    return flags();
  }

  // -> { ok, status, advice?, error? }. Never throws for an agent problem: the builder proceeds exactly as today.
  async function brief(input) {
    if (flags().mindBrief !== true) return { ok: false, off: true, error: 'The planner brief is turned off.' };
    const { payload, stats } = sanitize(input);
    const hash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const t0 = Date.now();
    if (!payload.request) { audit({ kind: 'brief', outcome: 'rejected', reason: 'empty request' }); return { ok: false, error: 'There is no request to brief.' }; }
    try {
      const r = await manager.advise(agent, payload);
      if (!r || r.status !== 'done' || !r.advice) {
        audit({ kind: 'brief', outcome: String((r && r.status) || 'failed'), ms: Date.now() - t0, sha256: hash, stats });
        return { ok: false, status: r && r.status, error: 'The planner did not finish' + (r && r.error && r.error.message ? ': ' + oneLine(r.error.message, 200) : '.') };
      }
      const advice = parseAdvice(r.advice.modelText);
      audit({ kind: 'brief', outcome: 'done', ms: Date.now() - t0, sha256: hash, stats, structured: advice.structured, origin: String(r.origin || '') });
      return { ok: true, status: 'done', advice, label: 'Planner notes (model-generated)' };
    } catch (e) {
      audit({ kind: 'brief', outcome: 'error', ms: Date.now() - t0, sha256: hash, stats, error: oneLine(e && e.message, 120) });
      return { ok: false, error: oneLine(e && e.message, 200) || 'The planner is not available.' };
    }
  }

  // S2: a task-plan PROPOSAL. Validated here against the fixed schema (dist/builder-plan.js); the page validates again before anything runs, and nothing runs without a click.
  async function plan(input) {
    if (flags().mindPlan !== true) return { ok: false, off: true, error: 'The plan proposal is turned off.' };
    const { payload, stats } = sanitize(input);
    const hash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const t0 = Date.now();
    if (!payload.request) { audit({ kind: 'plan', outcome: 'rejected', reason: 'empty request' }); return { ok: false, error: 'There is no request to plan.' }; }
    try {
      const r = await manager.advise(agent, payload, 'plan');
      if (!r || r.status !== 'done' || !r.advice) {
        audit({ kind: 'plan', outcome: String((r && r.status) || 'failed'), ms: Date.now() - t0, sha256: hash, stats });
        return { ok: false, status: r && r.status, error: 'The planner did not finish' + (r && r.error && r.error.message ? ': ' + oneLine(r.error.message, 200) : '.') };
      }
      const v = PLAN.validate(PLAN.parse(r.advice.modelText));
      audit({ kind: 'plan', outcome: v.tasks.length ? 'done' : 'empty', ms: Date.now() - t0, sha256: hash, stats, accepted: v.tasks.length, dropped: v.dropped.length, ignored: v.ignored.length, origin: String(r.origin || '') });
      if (!v.tasks.length) return { ok: false, status: 'done', error: 'The planner did not return a usable plan.', dropped: v.dropped, ignored: v.ignored };
      return { ok: true, status: 'done', plan: { tasks: v.tasks, dropped: v.dropped, ignored: v.ignored, truncated: v.truncated }, label: 'Proposed plan (model-generated)' };
    } catch (e) {
      audit({ kind: 'plan', outcome: 'error', ms: Date.now() - t0, sha256: hash, stats, error: oneLine(e && e.message, 120) });
      return { ok: false, error: oneLine(e && e.message, 200) || 'The planner is not available.' };
    }
  }

  // S3: notes built from EVIDENCE (dist/builder-memory.js: fixed templates, nothing a model wrote). The page sends only the structured evidence; the texts are made HERE.
  // They arrive in SovereignMind as pending notes (origin app_evidence) and are not recalled until the owner approves them in SovereignMind.
  async function remember(input) {
    if (flags().mindMemory !== true) return { ok: false, off: true, error: 'Memory write-back is turned off.' };
    const built = MEMORY.build(input && input.evidence);
    if (!built.ok) { audit({ kind: 'memory', outcome: 'rejected', reason: oneLine(built.reason, 120) }); return { ok: false, error: 'Nothing to remember: ' + built.reason + '.' }; }
    const payload = { project: built.evidence.project, items: built.items.map((i) => ({ text: i.text, tags: i.tags })) };
    const hash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const t0 = Date.now();
    try {
      const r = await manager.advise(agent, payload, 'memory/evidence');
      const list = r && Array.isArray(r.proposed) ? r.proposed : [];
      audit({ kind: 'memory', outcome: list.length ? 'done' : 'empty', ms: Date.now() - t0, sha256: hash, items: payload.items.length, proposed: list.length, duplicates: list.filter((p) => p && p.duplicate).length });
      if (!list.length) return { ok: false, error: 'SovereignMind did not accept any note.' };
      return { ok: true, proposed: list.length, duplicates: list.filter((p) => p && p.duplicate).length, items: built.items.map((i) => i.text), pending: true };
    } catch (e) {
      audit({ kind: 'memory', outcome: 'error', ms: Date.now() - t0, sha256: hash, error: oneLine(e && e.message, 120) });
      return { ok: false, error: oneLine(e && e.message, 200) || 'SovereignMind is not available.' };
    }
  }

  return { FLAGS, flags, setFlag, brief, plan, remember, record: audit, audit: readAudit };
}

module.exports = { createBridge, sanitize, redact, parseAdvice, LIMITS };

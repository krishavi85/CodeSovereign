'use strict';
/* A16 milestone 3: the approval of an Android SPEC (the plan), before anything is generated from it.
 *
 * The page may SUBMIT a spec (one object). It cannot approve it, cannot supply the text of the dialog, and cannot name a path. The host:
 *   1. re-validates the spec with the same validator the page used (the page's opinion is worthless): invalid, not Android, or with open questions -> blocked, no dialog;
 *   2. builds the dialog text ITSELF from the validated spec (what is NOT built comes first);
 *   3. shows a native dialog; only { granted: true } counts (a denial, timeout, error, a bare `true` or a missing dialog approve nothing);
 *   4. binds the approval to a SHA-256 of the canonical spec: gate(spec) is true only for exactly that spec, for a limited time; any change needs a new approval.
 * Approving the plan builds, installs and runs nothing. The engine code (pure functions) is loaded into an isolated vm context with no Node access. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const ENGINE_FILES = ['engine.androidspec.js', 'engine.androidspec.build.js', 'engine.androidspec.review.js'];
const MAX_SPEC_JSON = 256 * 1024;
const res = (status, o) => Object.assign({ status }, o || {});

function loadEngine(distDir) {
  const dir = distDir || path.join(__dirname, '..', '..', '..', 'dist');
  const win = { console: { info() { }, warn() { }, error() { }, log() { } } }; win.window = win;
  const ctx = vm.createContext(win, { codeGeneration: { strings: false, wasm: false } });
  for (const f of ENGINE_FILES) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f, timeout: 5000 });
  const A = win.Engine && win.Engine.AndroidSpec;
  if (!A || typeof A.validateSpec !== 'function' || typeof A.reviewSpec !== 'function' || typeof A.canonicalJson !== 'function') throw new Error('the spec engine did not load');
  return A;
}

function createSpecApproval(deps) {
  const d = deps || {};
  const now = d.now || Date.now;
  const ttlMs = d.ttlMs == null ? 60 * 60 * 1000 : d.ttlMs;
  const maxApprovals = d.maxApprovals || 20;
  let engine = null; const A = () => engine || (engine = (d.loadEngine || loadEngine)());
  const emit = (a, x) => { if (typeof d.audit === 'function') { try { d.audit(a, x || {}); } catch (_) { /* an audit failure never changes what happened */ } } };
  const approvals = new Map();      // specHash -> { at, name }
  let asking = false;

  // a private, plain copy (JSON round trip) so nothing the caller keeps referencing can change after the check; refuses oversize and hostile keys before anything else looks at it
  function takeCopy(spec) {
    let json; try { json = JSON.stringify(spec); } catch (_) { return { error: 'NOT_SERIALIZABLE' }; }
    if (typeof json !== 'string') return { error: 'NOT_AN_OBJECT' };
    if (json.length > MAX_SPEC_JSON) return { error: 'TOO_LARGE' };
    let copy; try { copy = JSON.parse(json); } catch (_) { return { error: 'NOT_SERIALIZABLE' }; }
    if (copy === null || typeof copy !== 'object' || Array.isArray(copy)) return { error: 'NOT_AN_OBJECT' };
    return { copy };
  }
  const hashOf = (copy) => crypto.createHash('sha256').update(A().canonicalJson(copy), 'utf8').digest('hex');
  const codes = (v) => v.errors.slice(0, 12).map((e) => ({ code: String(e.code).slice(0, 40), at: String(e.path).slice(0, 120) }));

  function prune() { const t = now(); for (const [h, a] of approvals) if (t - a.at > ttlMs) approvals.delete(h); while (approvals.size > maxApprovals) approvals.delete(approvals.keys().next().value); }

  /* the checks that apply both before a dialog and at the gate */
  function inspect(spec) {
    const c = takeCopy(spec); if (c.error) return { ok: false, code: c.error };
    let v; try { v = A().validateSpec(c.copy); } catch (_) { return { ok: false, code: 'VALIDATOR_ERROR' }; }
    if (!v.ok) return { ok: false, code: 'SPEC_INVALID', errors: codes(v) };
    if (c.copy.platform !== 'android') return { ok: false, code: 'NOT_ANDROID' };
    if (Array.isArray(c.copy.blockingQuestions) && c.copy.blockingQuestions.length) return { ok: false, code: 'OPEN_QUESTIONS', questions: c.copy.blockingQuestions.length };
    return { ok: true, copy: c.copy };
  }

  async function review(req) {
    const o = req || {};
    if (asking) return res('blocked', { code: 'BUSY', note: 'a plan review is already open' });
    const chk = inspect(o.spec);
    if (!chk.ok) { emit('androidspec.blocked', { code: chk.code }); return res('blocked', Object.assign({ code: chk.code }, chk.errors ? { errors: chk.errors } : {}, chk.questions ? { questions: chk.questions } : {}, { note: 'nothing was shown for approval' })); }
    const text = A().reviewSpec(chk.copy); const hash = hashOf(chk.copy);
    const counts = { requested: text.counts.requested, notBuilt: text.counts.notBuilt, partial: text.counts.partial, implemented: text.counts.implemented, screens: text.counts.screens, entities: text.counts.entities };
    asking = true; let granted = false; let outcome = 'declined';
    try {
      if (typeof d.confirm !== 'function') outcome = 'no_confirmation_available';
      else {
        let r; try { r = await d.confirm({ title: text.title, message: text.message, detail: text.detail + '\n\nPlan fingerprint: ' + hash.slice(0, 12) }); } catch (_) { r = { granted: false, evidence: { outcome: 'error' } }; }
        granted = !!r && typeof r === 'object' && r.granted === true; outcome = (r && r.evidence && typeof r.evidence.outcome === 'string' && r.evidence.outcome.slice(0, 40)) || (granted ? 'approved' : 'declined');
      }
    } finally { asking = false; }
    if (!granted) { emit('androidspec.declined', { specHash: hash, outcome }); return res('declined', { specHash: hash, counts, note: 'the plan was not approved; nothing was generated' }); }
    approvals.set(hash, { at: now(), name: String(chk.copy.app && chk.copy.app.name || '').slice(0, 40) }); prune();
    emit('androidspec.approved', { specHash: hash, name: chk.copy.app.name, notBuilt: counts.notBuilt, requested: counts.requested });
    return res('approved', { specHash: hash, counts, validForMinutes: Math.round(ttlMs / 60000), note: 'the plan is approved; nothing has been generated, built or run' });
  }

  /* the gate every later step uses: true only for exactly the approved spec, while the approval has not expired */
  function gate(spec) {
    prune(); const chk = inspect(spec); if (!chk.ok) return { ok: false, reason: chk.code };
    const hash = hashOf(chk.copy); const a = approvals.get(hash);
    if (!a) return { ok: false, reason: 'NOT_APPROVED' };
    if (now() - a.at > ttlMs) { approvals.delete(hash); return { ok: false, reason: 'APPROVAL_EXPIRED' }; }
    return { ok: true, specHash: hash };
  }
  const status = () => { prune(); return { count: approvals.size, asking }; };

  return { review, gate, status, internal: { approvals, loadEngineNow: A } };
}

module.exports = { createSpecApproval, loadEngine, MAX_SPEC_JSON, get ipc() { return require('./spec-approval-ipc'); } };

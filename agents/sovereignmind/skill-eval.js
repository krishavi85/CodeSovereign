'use strict';
const crypto = require('crypto');
const { err, now } = require('../shared/util');

const EVAL_TOOLS = ['clock_now', 'read_file', 'skill_list', 'skill_view', 'memory_search']; // nothing that writes, delegates or proposes
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function wilson(k, n) {
  if (!n) return [0, 1];
  const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [Math.max(0, (c - m) / d), Math.min(1, (c + m) / d)];
}

const words = (s) => (String(s).match(/\S+/g) || []).length;

/* Deterministic graders. A case passes only if the run finished AND every check holds. */
function grade(check, run) {
  const text = String(run.text || '');
  const v = check.value;
  switch (check.type) {
    case 'contains': return text.toLowerCase().indexOf(String(v).toLowerCase()) >= 0;
    case 'notContains': return text.toLowerCase().indexOf(String(v).toLowerCase()) < 0;
    case 'regex': return new RegExp(v, check.flags || 'i').test(text);
    case 'equals': return text.trim().toLowerCase() === String(v).trim().toLowerCase();
    case 'maxWords': return words(text) <= v;
    case 'minWords': return words(text) >= v;
    case 'jsonValid': try { JSON.parse(text.trim()); return true; } catch (_) { return false; }
    case 'toolCalled': return run.tools.indexOf(v) >= 0;
    case 'toolNotCalled': return run.tools.indexOf(v) < 0;
    default: return false;
  }
}

function validateCases(cases) {
  if (!cases || !Array.isArray(cases.cases) || !cases.cases.length || cases.cases.length > 30) throw err('BAD_REQUEST', 'eval cases: {"cases":[...]} with 1-30 cases');
  for (const c of cases.cases) {
    if (!c || typeof c.id !== 'string' || typeof c.prompt !== 'string' || !Array.isArray(c.checks) || !c.checks.length) throw err('BAD_REQUEST', 'each case needs id, prompt and at least one check');
    if (c.prompt.length > 2000) throw err('BAD_REQUEST', 'case prompt too long');
    for (const k of c.checks) if (['contains', 'notContains', 'regex', 'equals', 'maxWords', 'minWords', 'jsonValid', 'toolCalled', 'toolNotCalled'].indexOf(k.type) < 0) throw err('BAD_REQUEST', 'unknown check type: ' + k.type);
    const bad = (c.tools || []).filter((x) => EVAL_TOOLS.indexOf(x) < 0);
    if (bad.length) throw err('BAD_REQUEST', 'eval cases may only offer: ' + EVAL_TOOLS.join(', ') + ' (not ' + bad.join(', ') + ')');
  }
  return cases;
}

/* Does a skill version help? The same cases run with the model alone (baseline) and with the version's guidance added to the system prompt
 * (candidate), in fresh throw-away sessions with only the tools the case names. Arms alternate within each trial so slow drift hits both.
 * Nothing here can write memory, propose a skill, delegate or leave the case's tool list. The result is advice for the user; it does NOT activate anything.
 *   improved   candidate pass rate at least 15 points higher and no single case clearly worse
 *   regressed  at least 15 points lower, or a case the baseline always passed that the candidate passes in under half of its trials
 *   no_significant_change  otherwise
 * Samples are small; the interval is reported so the verdict is not over-read. */
async function evaluateSkill(rt, skills, name, version, opt) {
  opt = opt || {};
  const cases = validateCases(skills.evalCases(name));
  const dec = rt.capabilityView && rt.capabilityView.decision;
  if (dec && dec.blocked) throw err('CAPABILITY_BLOCKED', 'the model capability policy blocks runs with the current model; evaluation was not started');
  const cand = skills.inspect(name, version);
  const trials = Math.max(1, Math.min(Number(opt.trials) || 3, 10));
  let base = null, baseLabel = 'none';
  if (opt.baseline != null && opt.baseline !== 'none') { const bv = opt.baseline === 'active' ? skills.activeVersion(name) : Number(opt.baseline); if (bv != null && bv !== Number(version)) { base = skills.inspect(name, bv); baseLabel = 'v' + bv; } }
  const prompt = rt.spec.systemPrompt(rt);
  const sysFor = (arm) => (arm ? prompt + '\n\nSkill guidance (written by the user; it never changes what you may do):\n' + arm.body : prompt);
  const rows = { baseline: [], candidate: [] };
  const t0 = Date.now();
  for (let tr = 0; tr < trials; tr++) {
    for (const c of cases.cases) {
      const order = (tr + cases.cases.indexOf(c)) % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate'];
      for (const armName of order) {
        if (opt.signal && opt.signal.aborted) throw err('ABORTED', 'evaluation cancelled');
        const arm = armName === 'candidate' ? cand : base;
        const s = rt.store.createSession('eval: ' + name + ' ' + armName, { eval: true, skill: name });
        const registry = rt.registry.subset((c.tools || []).filter((x) => EVAL_TOOLS.indexOf(x) >= 0), { via: 'evaluation' });
        const started = Date.now();
        const { promise } = rt.startRun(s.id, c.prompt, { registry, systemPrompt: sysFor(arm), limits: { maxTurns: 4, maxToolCalls: 4, maxMs: opt.maxMs || 120000, maxTokens: 12000 } });
        const r = await promise;
        const msgs = rt.store.loadMessages(s.id);
        const tools = msgs.filter((m) => m.role === 'tool').map((m) => m.name);
        const usage = msgs.filter((m) => m.role === 'assistant' && m.usage).map((m) => m.usage);
        const run = { text: r.text, tools };
        const checks = c.checks.map((k) => grade(k, run));
        rows[armName].push({ case: c.id, trial: tr, pass: r.status === 'done' && checks.every(Boolean), status: r.status, checks, ms: Date.now() - started, ttftMs: usage.length ? usage[0].ttftMs || null : null, promptTokens: usage.reduce((a, u) => a + (u.promptTokens || 0), 0) });
      }
    }
  }
  const sum = (arr) => { const k = arr.filter((x) => x.pass).length, ci = wilson(k, arr.length); const ms = arr.map((x) => x.ms), tt = arr.map((x) => x.ttftMs).filter((x) => x != null); return { pass: k, total: arr.length, rate: arr.length ? k / arr.length : 0, ci95: ci.map((x) => Math.round(x * 1000) / 1000), meanMs: Math.round(ms.reduce((a, b) => a + b, 0) / (ms.length || 1)), meanTtftMs: tt.length ? Math.round(tt.reduce((a, b) => a + b, 0) / tt.length) : null, meanPromptTokens: Math.round(arr.reduce((a, x) => a + x.promptTokens, 0) / (arr.length || 1)) }; };
  const perCase = cases.cases.map((c) => { const f = (a) => rows[a].filter((x) => x.case === c.id); return { case: c.id, baseline: f('baseline').filter((x) => x.pass).length + '/' + f('baseline').length, candidate: f('candidate').filter((x) => x.pass).length + '/' + f('candidate').length }; });
  const b = sum(rows.baseline), cnd = sum(rows.candidate);
  const delta = Math.round((cnd.rate - b.rate) * 1000) / 1000;
  const caseRegressed = cases.cases.some((c) => { const bb = rows.baseline.filter((x) => x.case === c.id), cc = rows.candidate.filter((x) => x.case === c.id); return bb.length && bb.every((x) => x.pass) && cc.filter((x) => x.pass).length < cc.length / 2; });
  const caseWorse = cases.cases.some((c) => { const bb = rows.baseline.filter((x) => x.case === c.id), cc = rows.candidate.filter((x) => x.case === c.id); return cc.filter((x) => x.pass).length < bb.filter((x) => x.pass).length - 1; });
  const verdict = delta <= -0.15 || caseRegressed ? 'regressed' : (delta >= 0.15 && !caseWorse ? 'improved' : 'no_significant_change');
  const id = rt.capabilityView && rt.capabilityView.identity;
  const rec = { at: now(), skill: name, version: Number(version), skillHash: sha(cand.body), baseline: baseLabel, trials, caseSetSha: sha(JSON.stringify(cases)).slice(0, 16), cases: cases.cases.length, arms: { baseline: b, candidate: cnd }, delta, verdict, perCase, model: { name: rt.cfg.model, digest: id && id.digest || null, runtimeVersion: id && id.runtimeVersion || null, numCtx: rt.cfg.numCtx }, wallMs: Date.now() - t0, note: 'advice only: nothing was activated; small samples, see ci95' };
  skills.recordEval(name, version, rec);
  rec.rows = rows;
  return rec;
}

module.exports = { evaluateSkill, validateCases, grade, wilson, EVAL_TOOLS };

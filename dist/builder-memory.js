/* builder-memory.js - turns the builder's own EVIDENCE into memory proposals (builder integration, slice S3).
   One file, used by BOTH the main process (require) and the page (script tag). Pure: no I/O, no model.
   The note texts are fixed templates. The only things filled in are values that pass a strict pattern or come from a short list (entity names, stack choices, counts), so no sentence
   written by a model, and no free text from the project, can reach a note. A verdict of "verified" is required; without it nothing is built. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.BuilderMemory = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var LIMITS = { items: 4, text: 300, tags: 4, entities: 8, count: 9999 };
  var NAME = /^[a-z][a-z0-9_]{0,30}$/;
  var PROJECT = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,59}$/;
  var STACK = {
    frontend: ['vanilla', 'react', 'vue', 'svelte', 'angular', 'nextjs', 'none'],
    backend: ['node', 'python', 'none'],
    storage: ['json', 'sqlite', 'postgres', 'none']
  };

  function int(v) { var n = Number(v); return isFinite(n) && n >= 0 && n <= LIMITS.count && Math.floor(n) === n ? n : null; }
  function pick(list, v) { v = String(v == null ? '' : v).toLowerCase(); return list.indexOf(v) >= 0 ? v : null; }

  // -> { ok, reason?, evidence? } the cleaned evidence, or why there is none
  function cleanEvidence(ev) {
    if (!ev || typeof ev !== 'object') return { ok: false, reason: 'there is no evidence' };
    if (ev.verified !== true) return { ok: false, reason: 'the run was not SOVEREIGN VERIFIED, so there is nothing to remember' };
    var project = String(ev.project == null ? '' : ev.project).replace(/[^A-Za-z0-9 _.-]/g, '').replace(/^[^A-Za-z0-9]+/, '').slice(0, 60);
    if (!PROJECT.test(project)) return { ok: false, reason: 'the project name is not usable' };
    var ents = (Array.isArray(ev.entities) ? ev.entities : []).map(function (e) { return String(e == null ? '' : e); }).filter(function (e) { return NAME.test(e); });
    var seen = {}; ents = ents.filter(function (e) { if (seen[e]) return false; seen[e] = 1; return true; }).slice(0, LIMITS.entities);
    if (!ents.length) return { ok: false, reason: 'the evidence names no entities' };
    var s = ev.stack && typeof ev.stack === 'object' ? ev.stack : {};
    var met = int(ev.criteriaMet), total = int(ev.criteriaTotal);
    if (met === null || total === null || total === 0 || met !== total) return { ok: false, reason: 'the checks are not all met' };
    return { ok: true, evidence: {
      project: project, entities: ents,
      stack: { frontend: pick(STACK.frontend, s.frontend) || 'none', backend: pick(STACK.backend, s.backend) || 'none', storage: pick(STACK.storage, s.storage) || 'none', auth: s.auth === true },
      criteriaMet: met, criteriaTotal: total, assertions: int(ev.assertions)
    } };
  }

  // -> { ok, reason?, items: [{ kind, text, tags }] }
  function build(ev) {
    var c = cleanEvidence(ev);
    if (!c.ok) return { ok: false, reason: c.reason, items: [] };
    var e = c.evidence, st = e.stack, list = e.entities.join(', ');
    var items = [];
    items.push({ kind: 'verified-build', tags: ['builder', 'verified'],
      text: 'Builder result for "' + e.project + '": a web app with ' + list + ' passed all ' + e.criteriaTotal + ' Definition-of-Done checks (SOVEREIGN VERIFIED).' });
    items.push({ kind: 'stack', tags: ['builder', 'stack'],
      text: 'Stack that verified for "' + e.project + '": frontend ' + st.frontend + ', backend ' + st.backend + ', storage ' + st.storage + ', ' + (st.auth ? 'with sign-in' : 'without sign-in') + '.' });
    items.push({ kind: 'how-to-verify', tags: ['builder', 'verify'],
      text: 'To verify "' + e.project + '" again: open the project in the builder and run its checks, or run npm test in the generated folder' + (e.assertions ? ' (' + e.assertions + ' assertions were recorded in the last run)' : '') + '.' });
    return { ok: true, items: items.slice(0, LIMITS.items).map(function (i) { return { kind: i.kind, text: i.text.slice(0, LIMITS.text), tags: i.tags.slice(0, LIMITS.tags) }; }), evidence: e };
  }

  return { LIMITS: LIMITS, cleanEvidence: cleanEvidence, build: build };
});

/* builder-plan.js - the schema a model-proposed task plan must satisfy before the builder will show it as runnable (builder integration, slice S2).
   One file, used by BOTH the main process (require) and the page (script tag), so the same rules apply twice. Pure: no I/O.
   A proposal is DATA. Only four fields survive: id, name, agent, dependsOn. A proposal cannot carry code, a prompt, a template, a scaffold spec or a generator:
   such fields are ignored and reported. "agent" must name one of the builder's own deterministic specialists in ALLOWED. Anything invalid is dropped with a reason. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.BuilderPlan = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // Deliberately NOT included: repair (the orchestrator calls it itself for a failing check), deploy (generates IaC) and release (certificate); they are never started by a proposal.
  var ALLOWED = ['product', 'architect', 'scaffold', 'design', 'integration', 'test', 'security', 'verify', 'docs'];
  var LABEL = { product: 'Product (contract)', architect: 'Architecture', scaffold: 'Scaffold (DB, backend, auth, frontend)', design: 'UI / design system', integration: 'Integrations', test: 'Testing', security: 'Security', verify: 'Verify (build, run, observe)', docs: 'Documentation' };
  var LIMITS = { tasks: 12, name: 80, deps: 6, id: 31 };
  var KEEP = { id: 1, name: 1, agent: 1, dependsOn: 1 };
  var ID = /^[A-Za-z][A-Za-z0-9_-]{0,30}$/;

  function clean(v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n); }
  function agentOf(v) { return clean(v, 40).toLowerCase().replace(/-agent$/, ''); }

  // -> { tasks: [{id,name,agent,dependsOn}], dropped: [{index,id,reason}], ignored: [field names that were present and discarded], truncated: boolean }
  function validate(raw) {
    var out = { tasks: [], dropped: [], ignored: [], truncated: false };
    var list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.tasks) ? raw.tasks : null);
    if (!list) { out.dropped.push({ index: -1, id: '', reason: 'the proposal is not a list of tasks' }); return out; }
    if (list.length > LIMITS.tasks) out.truncated = true;
    var seen = {}, ignored = {};
    var accepted = [];
    list.forEach(function (t, i) {
      if (i >= LIMITS.tasks) { out.dropped.push({ index: i, id: '', reason: 'more than ' + LIMITS.tasks + ' tasks' }); return; }
      if (!t || typeof t !== 'object' || Array.isArray(t)) { out.dropped.push({ index: i, id: '', reason: 'not an object' }); return; }
      Object.keys(t).forEach(function (k) { if (!KEEP[k]) ignored[k] = 1; });
      var id = typeof t.id === 'string' ? t.id.trim() : '';
      if (!ID.test(id)) { out.dropped.push({ index: i, id: clean(id, 31), reason: 'bad id (letters, digits, dash, underscore; starts with a letter)' }); return; }
      if (seen[id]) { out.dropped.push({ index: i, id: id, reason: 'duplicate id' }); return; }
      var agent = agentOf(t.agent);
      if (ALLOWED.indexOf(agent) < 0) { out.dropped.push({ index: i, id: id, reason: 'not an allowed specialist: "' + clean(t.agent, 30) + '"' }); return; }
      var name = clean(t.name, LIMITS.name);
      if (name.length < 3) { out.dropped.push({ index: i, id: id, reason: 'missing name' }); return; }
      var deps = t.dependsOn == null ? [] : t.dependsOn;
      if (!Array.isArray(deps) || deps.length > LIMITS.deps || deps.some(function (d) { return typeof d !== 'string' || !ID.test(d.trim()); })) { out.dropped.push({ index: i, id: id, reason: 'bad dependsOn' }); return; }
      seen[id] = 1;
      accepted.push({ index: i, id: id, name: name, agent: agent, dependsOn: deps.map(function (d) { return d.trim(); }).filter(function (d, j, a) { return a.indexOf(d) === j; }) });
    });
    // drop tasks that depend on something unknown or dropped, on themselves, or that sit on a cycle; repeat until stable (dropping one can orphan another)
    var changed = true;
    while (changed) {
      changed = false;
      var ids = {}; accepted.forEach(function (t) { ids[t.id] = t; });
      accepted = accepted.filter(function (t) {
        var bad = t.dependsOn.filter(function (d) { return d === t.id || !ids[d]; })[0];
        if (bad !== undefined) { out.dropped.push({ index: t.index, id: t.id, reason: bad === t.id ? 'depends on itself' : 'depends on "' + bad + '", which is not in the plan' }); changed = true; return false; }
        return true;
      });
      var state = {}, cyc = {};
      var byId = {}; accepted.forEach(function (t) { byId[t.id] = t; });
      var visit = function (id, stack) {
        if (state[id] === 2 || !byId[id]) return;   // an id dropped in this same pass: the next pass handles its dependants
        if (state[id] === 1) { stack.slice(stack.indexOf(id)).forEach(function (x) { cyc[x] = 1; }); return; }
        state[id] = 1; stack.push(id);
        byId[id].dependsOn.forEach(function (d) { visit(d, stack); });
        stack.pop(); state[id] = 2;
      };
      accepted.forEach(function (t) { visit(t.id, []); });
      if (Object.keys(cyc).length) {
        accepted = accepted.filter(function (t) { if (cyc[t.id]) { out.dropped.push({ index: t.index, id: t.id, reason: 'part of a dependency cycle' }); return false; } return true; });
        changed = true;
      }
    }
    out.tasks = accepted.map(function (t) { return { id: t.id, name: t.name, agent: t.agent, dependsOn: t.dependsOn }; });
    out.ignored = Object.keys(ignored).map(function (k) { return clean(k, 30); }).slice(0, 10);
    out.dropped.sort(function (a, b) { return a.index - b.index; });
    return out;
  }

  // Pull the JSON object out of the model's words (prose around it is fine).
  function parse(modelText) {
    var t = String(modelText || ''), a = t.indexOf('{'), b = t.lastIndexOf('}'), j = null;
    if (a >= 0 && b > a) { try { j = JSON.parse(t.slice(a, b + 1)); } catch (_) { j = null; } }
    if (!j) { var a2 = t.indexOf('['), b2 = t.lastIndexOf(']'); if (a2 >= 0 && b2 > a2) { try { j = JSON.parse(t.slice(a2, b2 + 1)); } catch (_) { j = null; } } }
    return j;
  }

  return { ALLOWED: ALLOWED, LABEL: LABEL, LIMITS: LIMITS, validate: validate, parse: parse };
});

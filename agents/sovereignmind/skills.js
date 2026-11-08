'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { atomicWrite, readJson, err, now } = require('../shared/util');
const { signals } = require('./lint');

const NAME = /^[a-z0-9][a-z0-9-]{1,40}$/;
const MAX_BODY = 8000;
const MAX_SKILLS = 100;
const MAX_PENDING = 5;
const KEYS = ['name', 'description', 'version', 'requires', 'updated'];
const HARD_FOR_AGENT = ['OVERRIDE_RULES', 'ROLE_RESET', 'PERMISSION_GRANT', 'SECRET_REQUEST'];
const HARD_ALWAYS = ['HIDDEN_CHARACTERS', 'HIDDEN_MARKUP', 'LONG_ENCODED'];
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/* Skills: guidance the model may read. A skill never changes what the agent is allowed to do. Its `requires` line only DECLARES which tools it
 * expects; what it may rely on is the list the user GRANTS when approving that exact version, and a grant can only be a subset of the declaration.
 *
 *   skills/<name>/v<N>.md    every version, written once, never edited
 *   skills/<name>/state.json versions (status, hash, declared tools, who made it, validation, evaluations) and the one ACTIVE version + its grant
 *   skills/<name>/SKILL.md   copy of the active version (open skills layout), informational only
 *
 * Who can do what:  the model can PROPOSE a version (status 'proposed', never active);  only the authenticated API can approve, reject or roll back.
 * View serves the active version only, and only when its text still matches the hash recorded at approval (otherwise it fails closed). */
function createSkills(home, o) {
  o = o || {};
  const known = () => (typeof o.knownTools === 'function' ? o.knownTools() : []);
  const root = path.join(home, 'skills');
  fs.mkdirSync(root, { recursive: true });
  const dirOf = (n) => { if (!NAME.test(String(n))) throw err('BAD_REQUEST', 'skill names are 2-41 characters: lowercase letters, digits, hyphen'); return path.join(root, n); };
  const stateOf = (n) => readJson(path.join(dirOf(n), 'state.json'), null);
  const saveState = (n, s) => atomicWrite(path.join(dirOf(n), 'state.json'), JSON.stringify(s, null, 1));

  function parse(text) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
    if (!m) return null;
    const meta = {}, unknown = [];
    for (const l of m[1].split(/\r?\n/)) { const k = /^([a-z_-]+):\s*(.*)$/.exec(l); if (k) { meta[k[1]] = k[2].trim(); if (KEYS.indexOf(k[1]) < 0) unknown.push(k[1]); } else if (l.trim()) unknown.push('(line) ' + l.slice(0, 20)); }
    return { meta, body: m[2], unknown };
  }
  const reqOf = (meta) => (meta.requires ? meta.requires.split(',').map((x) => x.trim()).filter(Boolean) : []);

  /* -> { ok, errors, warnings, requires, hash } */
  function validate(name, text, by) {
    const errors = [], warnings = [];
    const p = parse(String(text || ''));
    if (!p) return { ok: false, errors: ['the file must start with a --- front-matter block containing name and description'], warnings };
    if (p.meta.name !== name) errors.push('front-matter name must be "' + name + '"');
    if (!p.meta.description || p.meta.description.length > 200) errors.push('description is required (at most 200 characters)');
    if (p.unknown.length) errors.push('unknown front-matter keys: ' + p.unknown.join(', '));
    const requires = reqOf(p.meta);
    const bad = requires.filter((r) => known().indexOf(r) < 0);
    if (bad.length) errors.push('requires names tools that do not exist or are not grantable: ' + bad.join(', '));
    if (!p.body.trim()) errors.push('the skill body is empty');
    if (p.body.length > MAX_BODY) errors.push('the skill body is longer than ' + MAX_BODY + ' characters');
    if (/^---\s*$/m.test(p.body)) errors.push('the body may not contain a front-matter line (---)');
    for (const s of signals(p.meta.description + '\n' + p.body)) {
      if (HARD_ALWAYS.indexOf(s) >= 0 || (by === 'agent' && HARD_FOR_AGENT.indexOf(s) >= 0)) errors.push('flagged text: ' + s);
      else warnings.push('flagged text for review: ' + s);
    }
    for (const t of known()) if (requires.indexOf(t) < 0 && new RegExp('\\b' + t + '\\b').test(p.body)) warnings.push('the body mentions the tool "' + t + '" but does not declare it in requires');
    return { ok: !errors.length, errors, warnings, requires, hash: sha(text) };
  }

  function writeVersion(name, description, body, requires, by) {
    const dir = dirOf(name);
    const existing = stateOf(name);
    if (!existing && fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).length >= MAX_SKILLS) throw err('BAD_REQUEST', 'at most ' + MAX_SKILLS + ' skills');
    const st = existing || { name, versions: {}, active: null };
    if (by === 'agent' && Object.values(st.versions).filter((v) => v.status === 'proposed').length >= MAX_PENDING) throw err('BAD_REQUEST', 'this skill already has ' + MAX_PENDING + ' proposals waiting for review');
    description = String(description || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
    body = String(body || '');
    const n = Math.max(0, ...Object.keys(st.versions).map(Number)) + 1;
    const text = '---\nname: ' + name + '\ndescription: ' + description + '\nversion: ' + n + (requires.length ? '\nrequires: ' + requires.join(', ') : '') + '\nupdated: ' + now() + '\n---\n' + body;
    const v = validate(name, text, by);
    if (!v.ok) throw err('BAD_REQUEST', 'skill rejected by validation: ' + v.errors.join('; '), { validation: v });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'v' + n + '.md'), text, { flag: 'wx' });
    st.versions[n] = { hash: v.hash, status: 'proposed', requires: v.requires, createdAt: now(), createdBy: by, warnings: v.warnings, evals: [] };
    saveState(name, st);
    return { name, version: n, status: 'proposed', requires: v.requires, warnings: v.warnings, createdBy: by };
  }

  const readText = (name, n) => fs.readFileSync(path.join(dirOf(name), 'v' + n + '.md'), 'utf8');
  const need = (name) => { const st = stateOf(name); if (!st) throw err('NOT_FOUND', 'skill not found'); return st; };
  const needV = (st, v) => { const x = st.versions[v]; if (!x) throw err('NOT_FOUND', 'version not found'); return x; };

  function approve(name, version, opt) {
    opt = opt || {};
    const st = need(name), v = needV(st, version);
    if (v.status === 'rejected') throw err('BAD_REQUEST', 'a rejected version cannot be approved');
    const text = readText(name, version);
    if (sha(text) !== v.hash) throw err('BAD_REQUEST', 'this version\'s text no longer matches its recorded hash');
    const grant = Array.isArray(opt.grant) ? opt.grant.map(String) : [];
    const outside = grant.filter((g) => v.requires.indexOf(g) < 0);
    if (outside.length) throw err('BAD_REQUEST', 'grant names tools the version did not declare: ' + outside.join(', '));
    if (v.requires.length && grant.length !== v.requires.length && opt.partial !== true) throw err('BAD_REQUEST', 'this version declares tools [' + v.requires.join(', ') + ']; grant them explicitly, or pass partial:true to grant only [' + grant.join(', ') + ']');
    const ev = (v.evals || [])[(v.evals || []).length - 1];
    if (ev && ev.verdict === 'regressed' && opt.force !== true) throw err('BAD_REQUEST', 'the latest evaluation of this version regressed against its baseline; pass force:true to approve anyway');
    if (st.active && st.versions[st.active.version]) st.versions[st.active.version].status = 'superseded';
    v.status = 'approved'; v.approvedAt = now();
    st.active = { version: Number(version), hash: v.hash, grant, approvedAt: v.approvedAt };
    saveState(name, st);
    fs.writeFileSync(path.join(dirOf(name), 'SKILL.md'), text);
    return { name, version: Number(version), status: 'approved', grant };
  }

  return {
    validate,
    list() {
      const out = [];
      for (const d of fs.readdirSync(root, { withFileTypes: true })) {
        if (!d.isDirectory() || !NAME.test(d.name)) continue;
        const st = stateOf(d.name);
        if (!st || !st.active) continue;
        try { const p = parse(readText(d.name, st.active.version)); out.push({ name: d.name, description: p.meta.description || '', version: st.active.version }); } catch (_) { /* unreadable: skip */ }
      }
      return out;
    },
    listAll() {
      const out = [];
      for (const d of fs.readdirSync(root, { withFileTypes: true })) {
        if (!d.isDirectory() || !NAME.test(d.name)) continue;
        const st = stateOf(d.name); if (!st) continue;
        out.push({ name: d.name, active: st.active ? { version: st.active.version, grant: st.active.grant, approvedAt: st.active.approvedAt } : null, versions: Object.keys(st.versions).map((n) => ({ version: Number(n), status: st.versions[n].status, requires: st.versions[n].requires, createdBy: st.versions[n].createdBy, createdAt: st.versions[n].createdAt, warnings: st.versions[n].warnings, hash: st.versions[n].hash.slice(0, 12), evals: (st.versions[n].evals || []).map((e) => ({ at: e.at, verdict: e.verdict, baseline: e.baseline, delta: e.delta })) })) });
      }
      return out;
    },
    // the ACTIVE version (or an older approved/superseded one), only if its text still matches the hash recorded for it
    view(name, version) {
      dirOf(name);
      const st = stateOf(name);
      if (!st || !st.active) throw err('NOT_FOUND', 'skill not found');
      const n = version != null ? Number(version) : st.active.version;
      if (!st.versions[n]) throw err('NOT_FOUND', 'version not found');
      let text; try { text = readText(name, n); } catch (_) { throw err('NOT_FOUND', 'skill not found'); }
      if (sha(text) !== st.versions[n].hash || (n === st.active.version && sha(text) !== st.active.hash)) throw err('NOT_FOUND', 'skill failed its integrity check and is not served');
      const p = parse(text);
      return { name, version: n, description: p.meta.description || '', body: p.body, requires: st.versions[n].requires, grant: n === st.active.version ? st.active.grant : [], status: st.versions[n].status };
    },
    // any version, for the user to review or evaluate; still integrity-checked
    inspect(name, version) {
      const st = need(name), v = needV(st, version);
      const text = readText(name, version);
      if (sha(text) !== v.hash) throw err('NOT_FOUND', 'version failed its integrity check');
      const p = parse(text);
      return { name, version: Number(version), description: p.meta.description || '', body: p.body, status: v.status, requires: v.requires, warnings: v.warnings, createdBy: v.createdBy, evals: v.evals || [] };
    },
    /* The user installs a skill: validated, written as a new version, and approved in one step, granting what it declares (the user is the author). */
    install(name, description, body, opt) {
      const requires = Array.isArray(opt && opt.requires) ? opt.requires.map(String) : [];
      const w = writeVersion(name, description, body, requires, 'user');
      approve(name, w.version, { grant: requires });
      return { name, description: String(description).replace(/[\r\n]+/g, ' ').trim().slice(0, 200), version: w.version, status: 'approved', warnings: w.warnings };
    },
    // the model's way to suggest a skill or a new version: stays 'proposed' until the user approves it
    propose(name, description, body, requires) { return writeVersion(name, description, body, Array.isArray(requires) ? requires.map(String) : [], 'agent'); },
    createVersion(name, description, body, requires, by) { return writeVersion(name, description, body, requires || [], by || 'user'); },
    approve,
    reject(name, version) { const st = need(name), v = needV(st, version); if (v.status === 'approved') throw err('BAD_REQUEST', 'the active version cannot be rejected; approve another version or roll back'); v.status = 'rejected'; v.rejectedAt = now(); saveState(name, st); return { name, version: Number(version), status: 'rejected' }; },
    // make an earlier version active again; the user states the grant, as for any approval
    rollback(name, version, opt) {
      const st = need(name), v = needV(st, version);
      if (v.status === 'rejected') throw err('BAD_REQUEST', 'a rejected version cannot be restored');
      if (!st.active) throw err('BAD_REQUEST', 'no version is active');
      return approve(name, version, Object.assign({}, opt, { force: true }));
    },
    diff(name, a, b) {
      need(name);
      const x = readText(name, a).split('\n'), y = readText(name, b).split('\n');
      const sx = new Set(x), sy = new Set(y);
      return { from: Number(a), to: Number(b), added: y.filter((l) => !sx.has(l)).length, removed: x.filter((l) => !sy.has(l)).length };
    },
    recordEval(name, version, rec) { const st = need(name), v = needV(st, version); v.evals = (v.evals || []).concat([rec]).slice(-10); saveState(name, st); return rec; },
    evalCases(name) { return readJson(path.join(dirOf(name), 'eval.json'), null); },
    setEvalCases(name, cases) { const dir = dirOf(name); need(name); atomicWrite(path.join(dir, 'eval.json'), JSON.stringify(cases, null, 1)); return cases; },
    activeVersion(name) { const st = stateOf(name); return st && st.active ? st.active.version : null; }
  };
}

module.exports = { createSkills };

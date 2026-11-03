'use strict';
const fs = require('fs');
const path = require('path');
const { err, now } = require('../shared/util');

const NAME = /^[a-z0-9][a-z0-9-]{1,40}$/;
const MAX_BODY = 8000;

/* Skills infrastructure: `skills/<name>/SKILL.md` with `name` and `description` front matter (the open agent-skills layout).
 * Skills are installed by the user through the authenticated API; the model can list and read them but cannot create or change one in M2.
 * Replacing a skill keeps the old text under `history/`. Skill text is guidance only: it never changes permissions. */
function createSkills(home) {
  const root = path.join(home, 'skills');
  fs.mkdirSync(root, { recursive: true });
  const dirOf = (n) => { if (!NAME.test(String(n))) throw err('BAD_REQUEST', 'skill names are 2-41 characters: lowercase letters, digits, hyphen'); return path.join(root, n); };

  function parse(text) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
    if (!m) return null;
    const meta = {};
    for (const l of m[1].split(/\r?\n/)) { const k = /^([a-z_-]+):\s*(.*)$/.exec(l); if (k) meta[k[1]] = k[2].trim(); }
    return { meta, body: m[2] };
  }

  return {
    list() {
      const out = [];
      for (const d of fs.readdirSync(root, { withFileTypes: true })) {
        if (!d.isDirectory() || !NAME.test(d.name)) continue;
        try { const p = parse(fs.readFileSync(path.join(root, d.name, 'SKILL.md'), 'utf8')); if (p && p.meta.name === d.name) out.push({ name: d.name, description: p.meta.description || '' }); } catch (_) { /* skip unreadable */ }
      }
      return out;
    },
    view(name) {
      let text;
      try { text = fs.readFileSync(path.join(dirOf(name), 'SKILL.md'), 'utf8'); } catch (e) { if (e.code === 'BAD_REQUEST') throw e; throw err('NOT_FOUND', 'skill not found'); }
      const p = parse(text);
      if (!p) throw err('NOT_FOUND', 'skill file is malformed');
      return { name, description: p.meta.description || '', body: p.body };
    },
    install(name, description, body) {
      const dir = dirOf(name);
      description = String(description || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
      body = String(body || '');
      if (!description) throw err('BAD_REQUEST', 'description is required');
      if (!body.trim() || body.length > MAX_BODY) throw err('BAD_REQUEST', 'body must be 1-' + MAX_BODY + ' characters');
      if (/^---\s*$/m.test(body)) throw err('BAD_REQUEST', 'body may not contain a front-matter line (---)');
      fs.mkdirSync(path.join(dir, 'history'), { recursive: true });
      const f = path.join(dir, 'SKILL.md');
      let version = 1;
      if (fs.existsSync(f)) { const n = fs.readdirSync(path.join(dir, 'history')).length + 1; fs.copyFileSync(f, path.join(dir, 'history', 'v' + n + '.md')); version = n + 1; }
      fs.writeFileSync(f, '---\nname: ' + name + '\ndescription: ' + description + '\nversion: ' + version + '\nupdated: ' + now() + '\n---\n' + body);
      return { name, description, version };
    }
  };
}

module.exports = { createSkills };

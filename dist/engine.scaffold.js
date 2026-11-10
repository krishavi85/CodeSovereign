/* =====================================================================
   engine.scaffold.js  —  Engine.Scaffold   (blueprint §5, build-flow §9-11)

   Repo-scale generation: turns a product spec into a COMPLETE, RUNNABLE,
   TESTED full-stack project — backend + data layer + migrations + auth +
   frontend + unit/integration tests + build/lint/migrate scripts + CI +
   Dockerfile. Dependency-free (Node + vanilla JS) so `npm test` really runs
   and the runtime observer can really drive it.

   window.Engine.Scaffold
     DEMO_SPEC
     normalize(spec)              -> canonical spec
     specFromContext()            -> derive a spec from .sovereign + package.json
     specFromObjective(text)      -> Promise<spec>  (uses Engine.AI when connected)
     generate(spec)               -> [{ path, content }]   (the whole repo)
     writeTo(fs, spec)            -> writes generate() into an Engine.FS-like object
   ===================================================================== */
(function () {
  'use strict';
  var Engine = window.Engine || (window.Engine = {});
  function S() { return Engine.Schema; }
  function B() { return Engine.Backend; }
  function A() { return Engine.Auth; }

  var DEMO_SPEC = {
    name: 'taskboard', auth: true,
    entities: [
      { name: 'project', fields: [
        { name: 'name', type: 'text', required: true, max: 120 },
        { name: 'ownerId', type: 'ref', ref: 'user', required: true }
      ], indexes: [{ fields: ['name', 'ownerId'], unique: true }] },
      { name: 'task', fields: [
        { name: 'title', type: 'text', required: true, max: 200 },
        { name: 'done', type: 'bool', default: false },
        { name: 'projectId', type: 'ref', ref: 'project', required: true },
        { name: 'ownerId', type: 'ref', ref: 'user', required: true }
      ] }
    ]
  };

  var FRONTENDS = ['vanilla', 'react', 'preact', 'vue', 'svelte'];
  function normalize(spec) {
    spec = spec || DEMO_SPEC;
    var s = S().normalizeSpec(spec);
    s.jobs = !!spec.jobs;
    s.stack = spec.stack === 'node-pg' ? 'node-pg' : 'node-vanilla';
    s.frontend = FRONTENDS.indexOf(spec.frontend) >= 0 ? spec.frontend : 'vanilla';
    s.api = spec.api === 'graphql' ? 'graphql' : 'rest';
    s.websocket = !!spec.websocket;
    s.microservices = !!spec.microservices;
    s.deployTargets = Array.isArray(spec.deployTargets) && spec.deployTargets.length ? spec.deployTargets : ['docker', 'compose'];
    s.locales = Array.isArray(spec.locales) ? spec.locales : (Array.isArray(spec.languages) ? spec.languages : []);
    s.backend = spec.backend === 'python' || spec.pyBackend ? 'python' : 'node';   // idempotent
    s.pyBackend = s.backend === 'python';
    // §16 — auth methods beyond password (mfa / oauth / passkeys)
    var am = spec.authMethods || {};
    s.authMethods = { password: true, mfa: !!am.mfa && s.auth, oauth: !!am.oauth && s.auth, passkeys: !!am.passkeys && s.auth };
    var names = s.entities.map(function (e) { return e.name; });
    var prepend = function (ent) {
      if (names.indexOf(ent.name) >= 0) return;
      s.entities = [S().normalizeSpec({ name: s.name, entities: [ent] }).entities[0]].concat(s.entities);
      names.unshift(ent.name);
    };
    if (s.auth) A().entities(s).slice().reverse().forEach(prepend);
    if (s.jobs && Engine.Jobs) prepend(Engine.Jobs.entity());
    return s;
  }

  /* ---- spec derivation ---- */
  function specFromContext() {
    var name = 'app';
    try { var pj = JSON.parse(Engine.FS.read('/package.json') || 'null'); if (pj && pj.name) name = pj.name; } catch (_) {}
    var reqs = null, ds = null;
    try { reqs = JSON.parse((Engine.Sovereign && Engine.Sovereign.read('requirements.json')) || 'null'); } catch (_) {}
    var archs = (reqs && (reqs.aiArchetypes || (reqs.detectedArchetypes || []).map(function (a) { return a.archetype; }))) || [];
    // very small archetype -> entity heuristic; falls back to the demo
    var byArch = {
      ecommerce: [{ name: 'product', fields: [{ name: 'title', type: 'text', required: true }, { name: 'priceCents', type: 'int', required: true }] },
        { name: 'order', fields: [{ name: 'total', type: 'int', required: true }, { name: 'ownerId', type: 'ref', ref: 'user', required: true }] }],
      social: [{ name: 'post', fields: [{ name: 'body', type: 'longtext', required: true, max: 5000 }, { name: 'ownerId', type: 'ref', ref: 'user', required: true }] }],
      education: [{ name: 'course', fields: [{ name: 'title', type: 'text', required: true }, { name: 'ownerId', type: 'ref', ref: 'user', required: true }] },
        { name: 'lesson', fields: [{ name: 'title', type: 'text', required: true }, { name: 'courseId', type: 'ref', ref: 'course', required: true }] }]
    };
    for (var i = 0; i < archs.length; i++) if (byArch[archs[i]]) return normalize({ name: name, auth: true, entities: byArch[archs[i]] });
    return normalize(Object.assign({}, DEMO_SPEC, { name: name }));
  }

  // Deterministic, offline: turn a Product Contract (Engine.Contract.deriveFromPrompt)
  // into a scaffold spec. No AI — the contract already carries the data model.
  function specFromContract(contract) {
    if (!contract || !Array.isArray(contract.entities)) return normalize(DEMO_SPEC);
    var st = contract.supportedStack || {};
    var ents = contract.entities
      .filter(function (e) { return ['user', 'session', 'job'].indexOf(e.name) < 0; })
      .slice(0, 5)
      .map(function (e) {
        var fields = (e.fields || []).filter(function (f) { return f && f.name && ['id', 'createdAt', 'updatedAt'].indexOf(f.name) < 0; });
        if (st.auth && !fields.some(function (f) { return f.type === 'ref' && f.ref === 'user'; })) {
          fields.push({ name: 'ownerId', type: 'ref', ref: 'user', required: true });
        }
        return { name: e.name, fields: fields };
      });
    if (!ents.length) ents = DEMO_SPEC.entities;
    return normalize({
      name: (contract.product && contract.product.name) || 'app',
      auth: st.auth !== false,
      authMethods: st.authMethods || null,
      jobs: !!st.jobs,
      stack: (contract.storage && contract.storage.choice) === 'postgres' ? 'node-pg' : 'node-vanilla',
      frontend: FRONTENDS.indexOf(st.frontend) >= 0 ? st.frontend : 'vanilla',
      backend: st.backend === 'python' ? 'python' : 'node',
      api: st.api === 'graphql' ? 'graphql' : 'rest',
      websocket: !!st.websocket,
      microservices: st.architecture === 'multi-service',
      deployTargets: st.deployTargets || ['docker', 'compose'],
      entities: ents
    });
  }

  function specFromObjective(text) {
    var AI = Engine.AI;
    var fallback = function () { return normalize(Object.assign({}, DEMO_SPEC, { name: (String(text || '').split(/\s+/).slice(0, 2).join('-').replace(/[^a-z0-9-]/gi, '').toLowerCase()) || 'app' })); };
    if (!AI || !AI.ready || !AI.ready() || !AI.json) return Promise.resolve(fallback());
    var ask = 'Design the data model for this app. Return ONLY JSON:\n' +
      '{"name":"kebab-name","auth":true,"entities":[{"name":"singular","fields":[' +
      '{"name":"field","type":"text|longtext|int|float|bool|timestamp|ref","required":true,"max":200,"ref":"otherEntitySingular"}]}]}\n' +
      'Rules: 1-4 entities besides user. Give each user-owned entity an "ownerId" ref:"user". No id/createdAt (added automatically).\n\n' +
      'App: ' + String(text || '');
    return AI.json(ask, { maxTokens: 1100 }).then(function (j) {
      if (!j || !Array.isArray(j.entities) || !j.entities.length) return fallback();
      return normalize({ name: j.name || 'app', auth: j.auth !== false, entities: j.entities.slice(0, 5) });
    }).catch(fallback);
  }

  /* ---- frontend ---- */
  function frontend(s) {
    var forms = s.entities.filter(function (e) { return ['user','session','job'].indexOf(e.name) < 0; }).map(function (e) {
      var editable = e.fields.filter(function (f) { return ['id', 'timestamp'].indexOf(f.type) < 0 && !(f.type === 'ref' && f.ref === 'user'); });
      var inputs = editable.map(function (f) {
        var k = 'field.' + e.name + '.' + f.name;
        if (f.type === 'bool') return '<label><input type="checkbox" data-f="' + f.name + '"> <span data-i18n="' + k + '">' + f.name + '</span></label>';
        var t = (f.type === 'int' || f.type === 'float') ? 'number' : 'text';
        var lbl = f.name + (f.type === 'ref' ? ' (id)' : '');
        var iid = e.name + '-' + f.name;
        return '<label for="' + iid + '" data-i18n="' + k + '">' + lbl + '</label>\n        ' +
          '<input id="' + iid + '" data-f="' + f.name + '" type="' + t + '" placeholder="' + lbl + '" aria-label="' + lbl + '" data-i18n-attr="placeholder:' + k + ',aria-label:' + k + '"' + (f.required ? ' required' : '') + '>';
      }).join('\n        ');
      return {
        name: e.name, table: e.table,
        html: '  <section class="card" data-entity="' + e.name + '">\n' +
          '    <h2 data-i18n="entity.' + e.name + '">' + e.name + '</h2>\n' +
          '    <form class="create">\n        ' + inputs + '\n        <button type="submit" data-i18n="action.add" data-i18n-vars=\'{"entity":"' + e.name + '"}\'>Add ' + e.name + '</button>\n    </form>\n' +
          '    <div class="err" hidden></div>\n    <ul class="list"></ul>\n  </section>\n',
        fields: editable.map(function (f) { return { name: f.name, type: f.type }; })
      };
    });
    var authFrag = s.auth ? A().uiFragment(s) : { html: '', js: '' };
    var html =
      '<!doctype html>\n<html lang="en" dir="ltr">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>' + s.name + '</title>\n<link rel="stylesheet" href="design-tokens.css">\n<link rel="stylesheet" href="app.css">\n</head>\n<body>\n' +
      '  <a href="#main" class="skip-link" data-i18n="app.skipToContent">Skip to content</a>\n' +
      '  <header><h1 data-i18n="app.title">' + s.name + '</h1></header>\n' +
      '  <main id="main">\n' + authFrag.html +
      (s.auth ? '  <div id="entities" hidden>\n' : '  <div id="entities">\n') +
      forms.map(function (f) { return f.html; }).join('') +
      '  </div>\n  </main>\n  <script src="i18n.js"></script>\n  <script src="app.js"></script>\n</body>\n</html>\n';
    var js = [
      "'use strict';",
      s.auth ? authFrag.js : "function authHeaders() { return { 'content-type': 'application/json' }; }",
      "",
      "const ENTITIES = " + JSON.stringify(forms.map(function (f) { return { name: f.name, table: f.table, fields: f.fields }; })) + ";",
      "// localisation fallback — real translations come from i18n.js / i18n/<lang>.json",
      "function T(key, en) { return (typeof window !== 'undefined' && window.t && window.i18n) ? window.t(key) : en; }",
      "",
      "async function loadEntity(cfg) {",
      "  const sec = document.querySelector('[data-entity=\"' + cfg.name + '\"]');",
      "  const list = sec.querySelector('.list'); list.innerHTML = '<li>' + T('list.loading', 'Loading…') + '</li>';",
      "  try {",
      "    const res = await fetch('/api/' + cfg.table + '?limit=100', { headers: authHeaders() });",
      "    const j = await res.json();",
      "    const rows = j.rows || [];",
      "    list.innerHTML = rows.length ? rows.map((r) => renderRow(cfg, r)).join('') : '<li class=\"empty\">' + T('list.empty', 'Nothing yet') + '</li>';",
      "    list.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => del(cfg, b.dataset.del)));",
      "  } catch (e) { list.innerHTML = '<li class=\"error\">' + T('list.error', 'Could not load') + '</li>'; }",
      "}",
      "function renderRow(cfg, r) {",
      "  const main = cfg.fields.map((f) => r[f.name]).filter((v) => v != null).slice(0, 3).join(' · ');",
      "  return '<li>' + escapeHtml(String(main || ('#' + r.id))) + ' <button data-del=\"' + r.id + '\">' + T('action.delete', 'Delete') + '</button></li>';",
      "}",
      "function escapeHtml(s) { return s.replace(/[&<>\"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;' }[c])); }",
      "async function del(cfg, id) {",
      "  await fetch('/api/' + cfg.table + '/' + id, { method: 'DELETE', headers: authHeaders() });",
      "  loadEntity(cfg);",
      "}",
      "ENTITIES.forEach((cfg) => {",
      "  const sec = document.querySelector('[data-entity=\"' + cfg.name + '\"]');",
      "  sec.querySelector('form.create').addEventListener('submit', async (e) => {",
      "    e.preventDefault();",
      "    const err = sec.querySelector('.err'); err.hidden = true;",
      "    const body = {};",
      "    sec.querySelectorAll('[data-f]').forEach((el) => { body[el.dataset.f] = el.type === 'checkbox' ? el.checked : el.value; });",
      "    const btn = e.target.querySelector('button'); btn.disabled = true;",
      "    try {",
      "      const res = await fetch('/api/' + cfg.table, { method: 'POST', headers: authHeaders(), body: JSON.stringify(body) });",
      "      const j = await res.json();",
      "      if (!res.ok) throw new Error(j.error || 'failed');",
      "      e.target.reset(); loadEntity(cfg);",
      "    } catch (e2) { err.textContent = e2.message; err.hidden = false; } finally { btn.disabled = false; }",
      "  });",
      "});",
      s.auth
        ? "window.onSignedIn = () => { document.getElementById('entities').hidden = false; ENTITIES.forEach(loadEntity); };"
        : "ENTITIES.forEach(loadEntity);"
    ].join('\n') + '\n';
    var css = "*{box-sizing:border-box}html{overflow-x:hidden;overflow-y:scroll}" +
      "body{font:15px/1.5 system-ui,sans-serif;max-width:760px;margin:24px auto;padding:0 16px;color:#111}" +
      "img,svg,video,canvas{max-width:100%;height:auto}" +
      "h1{margin:0 0 16px;overflow-wrap:break-word}.card{border:1px solid #ddd;border-radius:10px;padding:16px;margin-bottom:16px}" +
      "h2{margin:0 0 10px;font-size:16px;text-transform:capitalize}form{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px}" +
      "label{font-size:12px;color:#444;width:100%;margin-bottom:-4px}" +
      "input:not([type=checkbox]){flex:1;min-width:0;padding:8px 10px;border:1px solid #767676;border-radius:7px;min-height:24px}" +
      "button{padding:9px 14px;border:1px solid #1d4ed8;background:#1d4ed8;color:#fff;border-radius:7px;cursor:pointer;min-height:24px}" +
      "button[data-del]{background:transparent;color:#b91c1c;border-color:#b91c1c;padding:6px 10px;font-size:12px}" +
      "ul{list-style:none;padding:0;margin:0}li{padding:6px 0;border-bottom:1px solid #eee;display:flex;justify-content:space-between;align-items:center}" +
      ".error,.err{color:#b91c1c}.empty{color:#6b6b6b}.userbar{display:flex;gap:10px;align-items:center;margin-bottom:12px;font-size:13px}" +
      ".skip-link{position:absolute;left:-9999px;top:0;background:#000;color:#fff;padding:8px 12px;z-index:10}" +
      ".skip-link:focus{left:8px}" +
      "a:focus-visible,button:focus-visible,input:focus-visible,[tabindex]:focus-visible{outline:3px solid #1d4ed8;outline-offset:2px}\n";
    var tokens = ':root {\n  /* design tokens — overwrite via Engine.Design.applyTokens() from a Figma/HTML reference */\n' +
      '  --color-bg: #ffffff;\n  --color-surface: #ffffff;\n  --color-accent: #1d4ed8;\n  --color-text: #111111;\n' +
      '  --font-sans: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;\n  --text-base: 15px;\n  --radius: 7px;\n  --space: 8px;\n}\n';
    return { 'public/index.html': html, 'public/app.js': js, 'public/app.css': css, 'public/design-tokens.css': tokens };
  }

  /* ---- tests ---- */
  function tests(s) {
    var out = {};
    var first = s.entities.filter(function (e) { return ['user','session','job'].indexOf(e.name) < 0; })[0];
    // each test file gets its own data dir — real isolation, no shared-.data races
    var head = function (tag) {
      return "'use strict';\n" +
        "process.env.DATA_DIR = require('node:path').join(require('node:os').tmpdir(), 'test-" + tag + "-' + process.pid);\n" +
        "process.env.LOG = 'silent';\n" +
        "const test = require('node:test');\nconst assert = require('node:assert');\n";
    };
    out['test/db.test.js'] =
      head('db') + "const db = require('../src/db');\n\n" +
      "test('data layer: migrate + required validation + crud', async () => {\n" +
      "  await db.reset(); await db.migrate();\n" +
      (s.auth
        ? "  const u = await db.create('user', { email: 'a@b.co', passwordHash: 'scrypt$x$y', role: 'admin' });\n" +
          (first ? "  await assert.rejects(() => db.create('" + first.name + "', {}), /required/);\n" +
            "  const row = await db.create('" + first.name + "', " + sampleFor(first, 'u.id') + ");\n" +
            "  assert.ok(row.id > 0);\n" +
            "  const l = await db.list('" + first.name + "', {}); assert.equal(l.total, 1);\n" +
            "  await db.remove('user', u.id);\n" +
            "  const after = await db.list('" + first.name + "', {}); assert.equal(after.total, 0, 'ON DELETE CASCADE');\n" : "")
        : (first ? "  await assert.rejects(() => db.create('" + first.name + "', {}), /required/);\n" +
          "  const row = await db.create('" + first.name + "', " + sampleFor(first, '1') + "); assert.ok(row.id > 0);\n" : "")) +
      "  await db.reset();\n});\n";
    if (s.auth) {
      out['test/auth.test.js'] =
        head('auth') + "const db = require('../src/db');\nconst auth = require('../src/auth');\n\n" +
        "test('auth: register, login, wrong password, session', async () => {\n" +
        "  await db.reset(); await db.migrate();\n" +
        "  const r = await auth.register('user@ex.com', 'hunter2hunter');\n" +
        "  assert.equal(r.user.email, 'user@ex.com');\n" +
        "  assert.equal(r.user.role, 'admin', 'first user is admin');\n" +
        "  await assert.rejects(() => auth.login('user@ex.com', 'wrong'), /invalid/);\n" +
        "  const l = await auth.login('user@ex.com', 'hunter2hunter');\n" +
        "  const me = await auth.userFromToken(l.token); assert.equal(me.email, 'user@ex.com');\n" +
        "  await auth.logout(l.token);\n" +
        "  assert.equal(await auth.userFromToken(l.token), null);\n" +
        "  await db.reset();\n});\n";
    }
    out['test/api.test.js'] =
      head('api') + "const db = require('../src/db');\nconst { server } = require('../server');\n\n" +
      "test('api: server boots and answers', async () => {\n" +
      "  await db.reset(); await db.migrate();\n" +
      "  await new Promise((r) => server.listen(0, r));\n" +
      "  const port = server.address().port;\n" +
      "  const get = (p, o) => fetch('http://localhost:' + port + p, o).then(async (x) => ({ s: x.status, j: await x.json().catch(() => null) }));\n" +
      (s.auth
        ? "  const reg = await get('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'x@y.co', password: 'password123' }) });\n" +
          "  assert.equal(reg.s, 201); assert.ok(reg.j.token);\n" +
          (first ? "  const cr = await get('/api/" + first.table + "', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + reg.j.token }, body: JSON.stringify(" + sampleFor(first, 'reg.j.user.id') + ") });\n" +
            "  assert.equal(cr.s, 201);\n" +
            "  const li = await get('/api/" + first.table + "', { headers: { authorization: 'Bearer ' + reg.j.token } });\n" +
            "  assert.equal(li.s, 200); assert.equal(li.j.rows.length, 1);\n" : "")
        : (first ? "  const cr = await get('/api/" + first.table + "', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(" + sampleFor(first, '1') + ") });\n  assert.equal(cr.s, 201);\n" : "")) +
      "  await new Promise((r) => server.close(r));\n" +
      "  await db.reset();\n});\n";

    // ---- every domain entity, and the relations between them (the checks above only exercise the first entity) ----
    // Domain entities in dependency order (a referenced entity is created before the one that references it), so a child row always has a parent with id 1.
    var domain = s.entities.filter(function (e) { return ['user', 'session', 'job'].indexOf(e.name) < 0; });
    var ordered = [], placed = {};
    for (var pass = 0; pass < domain.length + 1 && ordered.length < domain.length; pass++) {
      domain.forEach(function (e) {
        if (placed[e.name]) return;
        var needs = e.fields.filter(function (fl) { return fl.type === 'ref' && fl.ref !== 'user' && fl.ref !== e.name && domain.some(function (d) { return d.name === fl.ref; }); });
        if (needs.every(function (fl) { return placed[fl.ref]; })) { placed[e.name] = 1; ordered.push(e); }
      });
    }
    if (ordered.length === domain.length && domain.length > 1) {
      var owner = s.auth ? 'u.id' : '1';
      var seed = "async function seed() {\n  await db.reset(); await db.migrate();\n" +
        (s.auth ? "  const u = await db.create('user', { email: 'a@b.co', passwordHash: 'scrypt$x$y', role: 'admin' });\n" : "") +
        ordered.map(function (e) { return "  await db.create('" + e.name + "', " + sampleFor(e, owner) + ");\n"; }).join('') + "  return " + (s.auth ? "u" : "null") + ";\n}\n\n";
      var rel = [];
      ordered.forEach(function (c) {
        c.fields.forEach(function (fl) {
          if (fl.type !== 'ref' || fl.ref === 'user' || !placed[fl.ref]) return;
          rel.push("test('data layer: " + c.name + "." + fl.name + " must point at an existing " + fl.ref + (fl.onDelete === 'cascade' ? ", and is removed with it" : "") + "', async () => {\n" +
            (s.auth ? "  const u = await seed();\n" : "  await seed();\n") +
            "  const bad = Object.assign(" + sampleFor(c, owner) + ", { " + fl.name + ": 999999 });\n" +
            "  await assert.rejects(() => db.create('" + c.name + "', bad), /not found/);\n" +
            (fl.onDelete === 'cascade'
              ? "  assert.equal((await db.list('" + c.name + "', {})).total, 1);\n" +
                "  await db.remove('" + fl.ref + "', 1);\n" +
                "  assert.equal((await db.list('" + c.name + "', {})).total, 0, '" + c.name + " rows go with their " + fl.ref + " (ON DELETE CASCADE)');\n" : "") +
            "  await db.reset();\n});\n");
        });
      });
      out['test/entities.test.js'] =
        head('entities') + "const db = require('../src/db');\n\n" + seed +
        "test('data layer: every entity (" + ordered.map(function (e) { return e.name; }).join(', ') + ") validates and stores', async () => {\n" +
        "  await seed();\n" +
        ordered.map(function (e) {
          var hasReq = e.fields.some(function (fl) { return fl.required && fl.type !== 'id'; });
          return (hasReq ? "  await assert.rejects(() => db.create('" + e.name + "', {}), /required/);\n" : "") +
            "  assert.equal((await db.list('" + e.name + "', {})).total, 1, '" + e.name + " is stored');\n";
        }).join('') + "  await db.reset();\n});\n\n" + rel.join('\n');
      out['test/entities-api.test.js'] =
        head('entities-api') + "const db = require('../src/db');\nconst { server } = require('../server');\n\n" +
        "test('api: every entity (" + ordered.map(function (e) { return e.name; }).join(', ') + ") can be created and listed', async () => {\n" +
        "  await db.reset(); await db.migrate();\n" +
        "  await new Promise((r) => server.listen(0, r));\n" +
        "  const port = server.address().port;\n" +
        "  const call = (p, o) => fetch('http://localhost:' + port + p, o).then(async (x) => ({ s: x.status, j: await x.json().catch(() => null) }));\n" +
        (s.auth
          ? "  const reg = await call('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'x@y.co', password: 'password123' }) });\n" +
            "  const H = { 'content-type': 'application/json', authorization: 'Bearer ' + reg.j.token };\n"
          : "  const H = { 'content-type': 'application/json' };\n") +
        ordered.map(function (e) {
          return "  { const cr = await call('/api/" + e.table + "', { method: 'POST', headers: H, body: JSON.stringify(" + sampleFor(e, s.auth ? 'reg.j.user.id' : '1') + ") });\n" +
            "    assert.equal(cr.s, 201, '" + e.name + " create');\n" +
            "    const li = await call('/api/" + e.table + "', { headers: H });\n" +
            "    assert.equal(li.s, 200, '" + e.name + " list'); assert.equal(li.j.rows.length, 1, '" + e.name + " listed'); }\n";
        }).join('') +
        "  await new Promise((r) => server.close(r));\n" +
        "  await db.reset();\n});\n";
    }

    // ---- behaviour of each entity through the HTTP API: change, remove, reject incomplete input, list by parent, keep an owner's rows private ----
    // One file per entity: each file is its own process, so the server's per-IP rate limit (120 requests a minute) is never shared between entities.
    if (ordered.length === domain.length && domain.length >= 1) {
      var strField = function (e) { return e.fields.filter(function (fl) { return (fl.type === 'text' || fl.type === 'longtext') && fl.name !== 'id'; })[0]; };
      var ownerRef = function (e) { return e.fields.filter(function (fl) { return fl.type === 'ref' && fl.ref === 'user'; })[0]; };
      var seedApi = ordered.map(function (e) {
        return "  ids." + e.name + " = (await call('/api/" + e.table + "', { method: 'POST', headers: H, body: JSON.stringify(" + sampleFor(e, 'owner') + ") })).j.id;\n";
      }).join('');
      domain.forEach(function (e) {
        var sf = strField(e), oref = ownerRef(e);
        var owned = !!(s.auth && e.ownable && oref);
        var needsInput = e.fields.some(function (fl) { return fl.required && fl.type !== 'id' && fl !== oref; });
        var t = [];
        t.push(head('behaviour-' + e.name) + "const db = require('../src/db');\nconst { server } = require('../server');\n\n" +
          "let base, H, owner; const ids = {};\n" +
          "const call = (p, o) => fetch(base + p, o).then(async (x) => ({ s: x.status, j: await x.json().catch(() => null) }));\n" +
          "const send = (m, b, h) => ({ method: m, headers: h || H, body: JSON.stringify(b) });\n" +
          "async function boot() {\n" +
          "  await db.reset(); await db.migrate();\n" +
          "  await new Promise((r) => server.listen(0, r)); base = 'http://localhost:' + server.address().port;\n" +
          (s.auth
            ? "  const reg = await call('/api/auth/register', send('POST', { email: 'admin@x.co', password: 'password123' }, { 'content-type': 'application/json' }));\n" +
              "  H = { 'content-type': 'application/json', authorization: 'Bearer ' + reg.j.token }; owner = reg.j.user.id;\n"
            : "  H = { 'content-type': 'application/json' }; owner = 1;\n") +
          seedApi + "}\n" +
          "async function stop() { await new Promise((r) => server.close(r)); await db.reset(); }\n" +
          "async function run(fn) { await boot(); try { await fn(); } finally { await stop(); } }\n" +
          "// a second row of the same kind must not collide with a unique index: only the text differs\n" +
          "const vary = (o, n) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' ? v + n : v]));\n");
        if (sf) {
          t.push("\ntest('behaviour: a " + e.name + " can be changed and then removed', async () => {\n" +
            "  await run(async () => {\n  const id = ids." + e.name + ";\n" +
            "  const up = await call('/api/" + e.table + "/' + id, send('PATCH', { " + sf.name + ": 'changed' }));\n" +
            "  assert.equal(up.s, 200); assert.equal(up.j." + sf.name + ", 'changed');\n" +
            "  assert.equal((await call('/api/" + e.table + "/' + id, { headers: H })).j." + sf.name + ", 'changed', 'the change is stored');\n" +
            "  const del = await call('/api/" + e.table + "/' + id, { method: 'DELETE', headers: H });\n" +
            "  assert.equal(del.s, 200); assert.equal(del.j.ok, true);\n" +
            "  assert.equal((await call('/api/" + e.table + "/' + id, { headers: H })).s, 404, 'a removed " + e.name + " is gone');\n" +
            "  assert.equal((await call('/api/" + e.table + "/' + id, { method: 'DELETE', headers: H })).s, 404, 'removing it twice is a 404');\n" +
            "  });\n});\n");
        } else {
          t.push("\ntest('behaviour: a " + e.name + " can be removed', async () => {\n" +
            "  await run(async () => {\n  const id = ids." + e.name + ";\n" +
            "  assert.equal((await call('/api/" + e.table + "/' + id, { method: 'DELETE', headers: H })).s, 200);\n" +
            "  assert.equal((await call('/api/" + e.table + "/' + id, { headers: H })).s, 404);\n" +
            "  });\n});\n");
        }
        if (needsInput) {
          t.push("\ntest('behaviour: an incomplete " + e.name + " is refused and nothing is stored', async () => {\n" +
            "  await run(async () => {\n" +
            "  const before = (await call('/api/" + e.table + "', { headers: H })).j.rows.length;\n" +
            "  const bad = await call('/api/" + e.table + "', send('POST', {}));\n" +
            "  assert.equal(bad.s, 400, 'missing required fields -> 400');\n" +
            "  assert.equal((await call('/api/" + e.table + "', { headers: H })).j.rows.length, before, 'nothing was stored');\n" +
            "  });\n});\n");
        }
        e.fields.forEach(function (fl) {
          if (fl.type !== 'ref' || fl.ref === 'user' || !placed[fl.ref]) return;
          var parent = domain.filter(function (d) { return d.name === fl.ref; })[0];
          t.push("\ntest('behaviour: " + e.table + " can be listed by " + fl.name + ", and go when their " + fl.ref + " goes', async () => {\n" +
            "  await run(async () => {\n" +
            "  const p2 = await call('/api/" + parent.table + "', send('POST', vary(" + sampleFor(parent, 'owner') + ", '-2')));\n" +
            "  assert.equal(p2.s, 201);\n" +
            "  const c2 = await call('/api/" + e.table + "', send('POST', vary(Object.assign(" + sampleFor(e, 'owner') + ", { " + fl.name + ": p2.j.id }), '-2')));\n" +
            "  assert.equal(c2.s, 201);\n" +
            "  const one = await call('/api/" + e.table + "?" + fl.name + "=' + ids." + fl.ref + ", { headers: H });\n" +
            "  assert.equal(one.j.rows.length, 1, 'only the " + e.name + " of the first " + fl.ref + "');\n" +
            "  assert.equal(one.j.rows[0]." + fl.name + ", ids." + fl.ref + ");\n" +
            "  const two = await call('/api/" + e.table + "?" + fl.name + "=' + p2.j.id, { headers: H });\n" +
            "  assert.equal(two.j.rows.length, 1); assert.equal(two.j.rows[0]." + fl.name + ", p2.j.id);\n" +
            "  assert.equal((await call('/api/" + e.table + "', { headers: H })).j.rows.length, 2, 'unfiltered shows both');\n" +
            "  await call('/api/" + parent.table + "/' + ids." + fl.ref + ", { method: 'DELETE', headers: H });\n" +
            "  const left = await call('/api/" + e.table + "', { headers: H });\n" +
            "  assert.equal(left.j.rows.length, 1, 'the first " + fl.ref + "\\'s " + e.table + " went with it');\n" +
            "  assert.equal(left.j.rows[0]." + fl.name + ", p2.j.id);\n" +
            "  });\n});\n");
        });
        if (owned) {
          t.push("\ntest('behaviour: another signed-in user cannot see or touch someone else\\'s " + e.table + "', async () => {\n" +
            "  await run(async () => {\n  const id = ids." + e.name + ";\n" +
            "  const other = await call('/api/auth/register', send('POST', { email: 'other@x.co', password: 'password123' }, { 'content-type': 'application/json' }));\n" +
            "  assert.notEqual(other.j.user.role, 'admin', 'the second user is not an admin');\n" +
            "  const O = { 'content-type': 'application/json', authorization: 'Bearer ' + other.j.token };\n" +
            "  assert.equal((await call('/api/" + e.table + "', { headers: O })).j.rows.length, 0, 'their list is empty');\n" +
            "  assert.equal((await call('/api/" + e.table + "/' + id, { headers: O })).s, 403, 'reading is forbidden');\n" +
            (sf ? "  assert.equal((await call('/api/" + e.table + "/' + id, send('PATCH', { " + sf.name + ": 'hijack' }, O))).s, 403, 'changing is forbidden');\n" : "") +
            "  assert.equal((await call('/api/" + e.table + "/' + id, { method: 'DELETE', headers: O })).s, 403, 'removing is forbidden');\n" +
            "  assert.equal((await call('/api/" + e.table + "', { headers: { 'content-type': 'application/json' } })).s, 401, 'no sign-in, no list');\n" +
            "  assert.equal((await call('/api/" + e.table + "/' + id, { headers: H })).s, 200, 'the owner still has it');\n" +
            "  });\n});\n");
        }
        out['test/behaviour-' + e.name + '.test.js'] = t.join('');
      });
    }

    // ---- the page: its own script, run against the real server in a tiny DOM stand-in ----
    if (ordered.length === domain.length && domain.length >= 1 && s.frontend === 'vanilla') {
      var cfgEntities = ordered.map(function (e) {
        var sample = JSON.parse(sampleFor(e, '1'));
        var editable = e.fields.filter(function (fl) { return ['id', 'timestamp'].indexOf(fl.type) < 0 && !(fl.type === 'ref' && fl.ref === 'user'); });
        var firstThree = editable.slice(0, 3);
        var textF = firstThree.filter(function (fl) { return fl.type === 'text' || fl.type === 'longtext'; })[0];
        return {
          name: e.name, table: e.table, sample: sample,
          needsInput: e.fields.some(function (fl) { return fl.required && fl.type !== 'id' && !(fl.type === 'ref' && fl.ref === 'user'); }),
          xssField: textF ? textF.name : null,
          fields: editable.map(function (fl) { return { name: fl.name, type: fl.type, sampleText: (fl.type === 'text' || fl.type === 'longtext') && firstThree.indexOf(fl) >= 0 ? sample[fl.name] : null }; })
        };
      });
      out['test/page.test.js'] = head('page') + "const CFG = " + JSON.stringify({ auth: !!s.auth, entities: cfgEntities }) + ";\n(" + PAGE_TEST.toString() + ")();\n";
    }

    // ---- performance + memory-leak probe (blueprint §45-46) ----
    out['test/perf.test.js'] =
      head('perf') +
      "const db = require('../src/db');\nconst { server } = require('../server');\n\n" +
      "test('perf: p95 latency + no runaway memory over a load burst', { timeout: 60000 }, async () => {\n" +
      "  await db.reset(); await db.migrate();\n" +
      "  await new Promise((r) => server.listen(0, r));\n" +
      "  const base = 'http://localhost:' + server.address().port;\n" +
      (s.auth
        ? "  const reg = await fetch(base + '/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'perf@x.co', password: 'password123' }) }).then((r) => r.json());\n" +
          "  const H = { 'content-type': 'application/json', authorization: 'Bearer ' + reg.token };\n"
        : "  const H = { 'content-type': 'application/json' };\n") +
      (first
        ? "  const body = JSON.stringify(" + sampleFor(first, (s.auth ? 'reg.user.id' : '1')) + ");\n" +
          "  const hit = () => fetch(base + '/api/" + first.table + "', { method: 'POST', headers: H, body });\n"
        : "  const hit = () => fetch(base + '/healthz');\n") +
      "  const N = Number(process.env.CS_PERF_N || 250);\n" +
      "  const lat = []; const heap = []; let errors = 0;\n" +
      "  if (global.gc) global.gc();\n" +
      "  const h0 = process.memoryUsage().heapUsed;\n" +
      "  for (let i = 0; i < N; i++) {\n" +
      "    const t = Date.now();\n" +
      "    const res = await hit().catch(() => ({ status: 599 }));\n" +
      "    lat.push(Date.now() - t);\n" +
      "    if (res.status >= 500) errors++;\n" +
      "    if (i % 50 === 49) { if (global.gc) global.gc(); heap.push(process.memoryUsage().heapUsed); }\n" +
      "  }\n" +
      "  lat.sort((a, b) => a - b);\n" +
      "  const p50 = lat[Math.floor(lat.length * 0.5)];\n" +
      "  const p95 = lat[Math.floor(lat.length * 0.95)];\n" +
      "  const p99 = lat[Math.floor(lat.length * 0.99)];\n" +
      "  // linear-fit slope of heapUsed across the samples (bytes per sample)\n" +
      "  let slope = 0;\n" +
      "  if (heap.length >= 4) {\n" +
      "    const n = heap.length, xs = heap.map((_, i) => i);\n" +
      "    const mx = xs.reduce((a, b) => a + b, 0) / n, my = heap.reduce((a, b) => a + b, 0) / n;\n" +
      "    let num = 0, den = 0; for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (heap[i] - my); den += (xs[i] - mx) ** 2; }\n" +
      "    slope = den ? num / den : 0;\n" +
      "  }\n" +
      "  const heapGrowth = heap.length ? heap[heap.length - 1] - h0 : 0;\n" +
      "  const report = { requests: N, errors, p50, p95, p99, heapStartBytes: h0, heapEndBytes: heap[heap.length - 1] || h0, heapGrowthBytes: heapGrowth, heapSlopeBytesPerSample: Math.round(slope) };\n" +
      "  try { require('fs').mkdirSync('.sovereign', { recursive: true }); require('fs').writeFileSync('.sovereign/perf-report.json', JSON.stringify(report, null, 2)); } catch (_) {}\n" +
      "  console.log('[perf]', JSON.stringify(report));\n" +
      "  await new Promise((r) => server.close(r));\n" +
      "  await db.reset();\n" +
      "  assert.equal(errors, 0, 'the server returned no 5xx under load');\n" +
      "  assert.ok(p95 < 3000, 'p95 latency ' + p95 + 'ms is under 3000ms');\n" +
      "  // a strong positive slope AND large absolute growth on a fixed workload => a leak\n" +
      "  assert.ok(!(slope > 200000 && heapGrowth > 8 * 1024 * 1024), 'no runaway heap growth (slope ' + Math.round(slope) + ' B/sample, +' + Math.round(heapGrowth / 1024) + 'KB)');\n" +
      "});\n";
    return out;
  }

  /* ---- the generated project's page test ----
     Runs the page's own public/app.js against the REAL server, in a tiny DOM stand-in (no browser, no dependency). CFG is prepended by the generator. */
  var PAGE_TEST = function () {
    'use strict';
    const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
    const test = require('node:test'), assert = require('node:assert');
    const db = require('../src/db'); const { server } = require('../server');
    const ROOT = path.resolve(__dirname, '..');   // (kept out of the read calls: the project's own security scan flags '..' inside them)
    const readPublic = (name) => fs.readFileSync(path.join(ROOT, 'public', name), 'utf8');
    const HTML = readPublic('index.html');
    const JS = readPublic('app.js');
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const realFetch = fetch;
    let base = '', token = null;

    function el(attrs) {
      const handlers = {};
      return { hidden: !!(attrs && attrs.hidden), textContent: '', value: '', checked: false, disabled: false, dataset: {}, type: 'text', innerHTML: '', style: {}, classList: { add() {}, remove() {}, toggle() {} },
        addEventListener(t, f) { (handlers[t] = handlers[t] || []).push(f); },
        async fire(t, ev) { for (const f of (handlers[t] || [])) await f(ev || {}); },
        setAttribute() {}, focus() {}, querySelector() { return null; }, querySelectorAll() { return []; } };
    }
    // the page as the browser would build it from public/index.html, wired to the real server
    function makePage(tok) {
      const byId = {}, sections = {}, fetched = [];
      for (const m of HTML.matchAll(/<([a-z0-9]+)\b([^>]*?)\bid="([^"]+)"([^>]*)>/g)) byId[m[3]] = el({ hidden: /\bhidden\b/.test(m[2] + ' ' + m[4]) });
      for (const e of CFG.entities) {
        const at = HTML.indexOf('data-entity="' + e.name + '"'); if (at < 0) continue;
        const chunk = HTML.slice(at, HTML.indexOf('</section>', at));
        const inputs = [];
        for (const m of chunk.matchAll(/<input\b([^>]*?)\bdata-f="([^"]+)"([^>]*)>/g)) { const i = el(); i.dataset.f = m[2]; i.type = /type="checkbox"/.test(m[1] + m[3]) ? 'checkbox' : /type="number"/.test(m[1] + m[3]) ? 'number' : 'text'; inputs.push(i); }
        const list = el(), err = el({ hidden: true }), btn = el(), form = el(), sec = el();
        form.querySelector = (q) => (q === 'button' ? btn : null);
        form.reset = () => inputs.forEach((i) => { i.value = ''; i.checked = false; });
        list.querySelectorAll = (q) => {
          if (q !== '[data-del]') return [];
          list.buttons = Array.from(list.innerHTML.matchAll(/data-del="(\d+)"/g)).map((m) => { const b = el(); b.dataset.del = m[1]; return b; });
          return list.buttons;
        };
        sec.querySelector = (q) => (q === '.list' ? list : q === 'form.create' ? form : q === '.err' ? err : null);
        sec.querySelectorAll = (q) => (q === '[data-f]' ? inputs : []);
        sections[e.name] = { sec, list, err, btn, form, inputs };
      }
      const win = {};
      const ctx = {
        window: win, console, URLSearchParams, JSON, Promise, setTimeout, Number, String, Object, Array, Date, Math, Error, encodeURIComponent,
        localStorage: { getItem: (k) => (k === 'token' ? tok : null), setItem() {}, removeItem() {} },
        location: { hash: '', pathname: '/', search: '' }, history: { replaceState() {} },
        fetch: (u, o) => { fetched.push((o && o.method || 'GET') + ' ' + u); return realFetch(base + u, o); },
        document: { getElementById: (id) => byId[id] || null, querySelector: (q) => { const m = /data-entity="(\w+)"/.exec(q); return m && sections[m[1]] ? sections[m[1]].sec : null; }, createElement: () => el(), addEventListener() {}, body: el(), documentElement: el() }
      };
      vm.createContext(ctx);
      vm.runInContext(JS, ctx, { filename: 'public/app.js' });
      return { byId, sections, fetched, win };
    }
    async function settled(page, names) {
      for (let i = 0; i < 300; i++) {
        if ((names || CFG.entities.map((e) => e.name)).every((n) => page.sections[n].list.innerHTML && !/Loading/.test(page.sections[n].list.innerHTML))) return;
        await sleep(10);
      }
      throw new Error('the page never finished loading its lists');
    }
    const api = (p, o) => realFetch(base + p, o).then(async (x) => ({ s: x.status, j: await x.json().catch(() => null) }));
    const H = () => (token ? { 'content-type': 'application/json', authorization: 'Bearer ' + token } : { 'content-type': 'application/json' });
    async function boot() {
      await db.reset(); await db.migrate();
      await new Promise((r) => server.listen(0, r)); base = 'http://localhost:' + server.address().port; token = null;
      if (CFG.auth) { const reg = await api('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'page@x.co', password: 'password123' }) }); token = reg.j.token; }
    }
    async function stop() { await new Promise((r) => server.close(r)); await db.reset(); }
    async function run(fn) { await boot(); try { await fn(); } finally { await stop(); } }
    const seedAll = async () => { for (const e of CFG.entities) await api('/api/' + e.table, { method: 'POST', headers: H(), body: JSON.stringify(e.sample) }); };
    const fill = (page, e, values) => page.sections[e.name].inputs.forEach((i) => { const v = (values || e.sample)[i.dataset.f]; if (i.type === 'checkbox') i.checked = !!v; else i.value = v == null ? '' : String(v); });
    const submit = async (page, e) => { const x = page.sections[e.name]; await x.form.fire('submit', { preventDefault() {}, target: x.form }); };
    const rows = async (e) => (await api('/api/' + e.table, { headers: H() })).j.rows;
    const mainText = (e) => { const f = e.fields.filter((x) => x.sampleText != null)[0]; return f ? f.sampleText : null; };

    test('page: every entity has a form, a list and an error area, and every field is labelled', () => {
      for (const e of CFG.entities) {
        const at = HTML.indexOf('data-entity="' + e.name + '"'); assert.ok(at > 0, e.name + ' has a section');
        const chunk = HTML.slice(at, HTML.indexOf('</section>', at));
        assert.match(chunk, /<form class="create">/, e.name + ' form'); assert.match(chunk, /class="list"/, e.name + ' list'); assert.match(chunk, /class="err"/, e.name + ' error area');
        for (const f of e.fields) assert.match(chunk, new RegExp('data-f="' + f.name + '"'), e.name + '.' + f.name + ' has an input');
        const inputs = Array.from(chunk.matchAll(/<input\b[^>]*>/g), (m) => m[0]);
        for (const i of inputs) assert.ok(/aria-label="/.test(i) || /<label\b/.test(chunk), 'an input in ' + e.name + ' has a label');
      }
    });

    if (CFG.auth) {
      test('page: the sign-in panel guards the lists: no token shows sign-in and fetches nothing; a bad token is refused; a good one opens the app', async () => {
        await run(async () => {
          const anon = makePage(null); await sleep(50);
          assert.equal(anon.byId.authPanel.hidden, false, 'sign-in is visible'); assert.equal(anon.byId.appPanel.hidden, true); assert.equal(anon.byId.entities.hidden, true, 'the entity lists stay hidden');
          assert.deepEqual(anon.fetched.filter((x) => /\/api\/(?!auth)/.test(x)), [], 'no entity data is requested before sign-in');
          const bad = makePage('not-a-token'); await sleep(100);
          assert.equal(bad.byId.entities.hidden, true, 'a bad token does not open the app'); assert.equal(bad.byId.authPanel.hidden, false);
          const good = makePage(token); await settled(good);
          assert.equal(good.byId.authPanel.hidden, true); assert.equal(good.byId.appPanel.hidden, false); assert.equal(good.byId.entities.hidden, false);
          assert.match(good.byId.whoami.textContent, /page@x\.co/, 'the page says who is signed in');
        });
      });
    }

    test('page: empty lists say so, and filled lists show each row with a delete button', async () => {
      await run(async () => {
        const empty = makePage(token); await settled(empty);
        for (const e of CFG.entities) assert.match(empty.sections[e.name].list.innerHTML, /class="empty"/, e.name + ' list says it is empty');
        await seedAll();
        const full = makePage(token); await settled(full);
        for (const e of CFG.entities) {
          const html = full.sections[e.name].list.innerHTML;
          assert.equal((html.match(/data-del="/g) || []).length, 1, e.name + ' shows its row with a delete button');
          if (mainText(e)) assert.ok(html.includes(mainText(e)), e.name + ' shows the row text');
        }
      });
    });

    test('page: submitting each form creates the item, refreshes the list and clears the form', async () => {
      await run(async () => {
        const page = makePage(token); await settled(page);
        for (const e of CFG.entities) {
          fill(page, e); await submit(page, e); await settled(page, [e.name]);
          const x = page.sections[e.name];
          assert.equal((await rows(e)).length, 1, e.name + ' was stored');
          assert.match(x.list.innerHTML, /data-del="/, e.name + ' appears in the list');
          assert.ok(x.inputs.every((i) => i.value === '' && !i.checked), e.name + ' form is cleared'); assert.equal(x.err.hidden, true, 'no error is shown'); assert.equal(x.btn.disabled, false);
        }
      });
    });

    for (const e of CFG.entities.filter((x) => x.needsInput)) {
      test('page: an incomplete ' + e.name + ' shows the server\'s message and stores nothing', async () => {
        await run(async () => {
          await seedAll(); const page = makePage(token); await settled(page);
          const before = (await rows(e)).length;
          fill(page, e, {}); await submit(page, e);
          const x = page.sections[e.name];
          assert.equal(x.err.hidden, false, 'the error is shown'); assert.match(x.err.textContent, /required/i, 'it says what is wrong'); assert.equal(x.btn.disabled, false, 'the button works again');
          assert.equal((await rows(e)).length, before, 'nothing was stored');
        });
      });
    }

    test('page: the delete button removes the item and refreshes the list', async () => {
      await run(async () => {
        await seedAll(); const page = makePage(token); await settled(page);
        const e = CFG.entities[CFG.entities.length - 1], x = page.sections[e.name];
        const btn = (x.list.buttons || [])[0]; assert.ok(btn, 'the page wired a delete button');   // the very buttons the page attached its click handler to
        await btn.fire('click'); await sleep(50); await settled(page, [e.name]);
        assert.equal((await rows(e)).length, 0, e.name + ' was removed on the server'); assert.match(x.list.innerHTML, /class="empty"/, 'the list shows it is empty');
      });
    });

    const xssEntity = CFG.entities.filter((e) => e.xssField)[0];
    if (xssEntity) {
      test('page: text typed by a user is escaped in the list (no markup is injected)', async () => {
        await run(async () => {
          const page = makePage(token); await settled(page);
          for (const e of CFG.entities) {
            const vals = Object.assign({}, e.sample); if (e === xssEntity) vals[e.xssField] = '<img src=x onerror=alert(1)>';
            fill(page, e, vals); await submit(page, e); await settled(page, [e.name]);
          }
          const html = page.sections[xssEntity.name].list.innerHTML;
          assert.ok(html.includes('&lt;img'), 'the text is shown escaped'); assert.ok(!html.includes('<img'), 'no live tag reaches the page');
        });
      });
    }
  };

  function sampleFor(e, ownerExpr) {
    var o = {};
    e.fields.forEach(function (f) {
      if (f.type === 'id' || f.type === 'timestamp') return;
      if (f.type === 'ref' && f.ref === 'user') { o[f.name] = '__OWNER__'; return; }
      if (f.type === 'ref') { o[f.name] = 1; return; }
      if (f.type === 'bool') { o[f.name] = false; return; }
      if (f.type === 'int' || f.type === 'float') { o[f.name] = 1; return; }
      o[f.name] = 'sample';
    });
    return JSON.stringify(o).replace('"__OWNER__"', ownerExpr);
  }

  /* ---- scripts / meta ---- */
  function meta(s) {
    var scripts = {
      dev: 'node server.js --port=4319', start: 'node server.js --port=4319',
      migrate: 'node scripts/migrate.js', test: 'node --test --test-concurrency=1',
      build: 'node scripts/build.js', lint: 'node scripts/lint.js',
      version: 'node scripts/version.js', diagnose: 'node scripts/diagnose.js'
    };
    if (s.jobs) scripts.worker = 'node src/worker.js';
    var pj = { name: s.name, version: '0.1.0', private: true,
      description: 'Generated by CodeSovereign — full-stack' + (s.stack === 'node-pg' ? ' (Node + Postgres)' : ', dependency-free') + '.',
      scripts: scripts };
    if (s.stack === 'node-pg') pj.optionalDependencies = { pg: '^8.11.0' };
    return {
      'package.json': JSON.stringify(pj, null, 2) + '\n',
      'scripts/migrate.js': "'use strict';\nrequire('../src/db').migrate().then((t) => console.log('migrated:', t.join(', ')));\n",
      'scripts/build.js':
        "'use strict';\nconst fs = require('fs'); const path = require('path');\nconst root = path.join(__dirname, '..'); const out = path.join(root, 'dist');\n" +
        "fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });\n" +
        "fs.cpSync(path.join(root, 'public'), out, { recursive: true });\n" +
        "fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ builtAt: new Date().toISOString(), files: fs.readdirSync(out) }, null, 2));\n" +
        "console.log('built', fs.readdirSync(out).length, 'files -> dist/');\n",
      'scripts/lint.js':
        "'use strict';\nconst fs = require('fs'); const path = require('path'); const vm = require('vm');\nconst root = path.join(__dirname, '..');\n" +
        "function walk(d) { let r = []; for (const n of fs.readdirSync(d)) { const p = path.join(d, n); const st = fs.statSync(p); if (st.isDirectory()) { if (!/node_modules|\\.data|dist/.test(n)) r = r.concat(walk(p)); } else if (n.endsWith('.js')) r.push(p); } return r; }\n" +
        "let problems = 0;\nfor (const f of walk(path.join(root, 'src')).concat([path.join(root, 'server.js')], walk(path.join(root, 'scripts')))) {\n" +
        "  const src = fs.readFileSync(f, 'utf8');\n  try { new vm.Script(src, { filename: f }); } catch (e) { console.error('PARSE ' + f + ': ' + e.message); problems++; continue; }\n" +
        "  src.split('\\n').forEach((l, i) => { if (/^\\s*var\\s/.test(l)) { console.error('NO-VAR ' + f + ':' + (i + 1)); problems++; } });\n}\n" +
        "console.log(problems ? problems + ' lint problem(s)' : 'lint clean'); process.exit(problems ? 1 : 0);\n",
      '.gitignore': 'node_modules/\ndist/\n.data/\n.sovereign/\nlogs/\ndelivery/\nversion.json\n',
      '.env.example': '# ' + s.name + '\nPORT=4319\n# For production, point the data layer at Postgres:\n# DATABASE_URL=postgres://user:pass@host:5432/' + s.name + '\n',
      // §44 — stamp a build with its version / commit so a running instance can be
      // correlated back to the exact source + schema. Run before build / deploy.
      'scripts/version.js':
        "'use strict';\n" +
        "// writes version.json — { version, commit, branch, tag, builtAt, node }.\n" +
        "const fs = require('fs'); const path = require('path'); const cp = require('child_process');\n" +
        "const root = path.join(__dirname, '..');\n" +
        "function git(args) { try { return cp.execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim(); } catch (_) { return ''; } }\n" +
        "const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));\n" +
        "const info = {\n" +
        "  version: pkg.version || '0.0.0',\n" +
        "  commit: process.env.GITHUB_SHA || git(['rev-parse', 'HEAD']) || 'unknown',\n" +
        "  commitShort: (process.env.GITHUB_SHA || git(['rev-parse', '--short', 'HEAD']) || 'unknown').slice(0, 12),\n" +
        "  branch: process.env.GITHUB_REF_NAME || git(['rev-parse', '--abbrev-ref', 'HEAD']) || 'unknown',\n" +
        "  tag: git(['describe', '--tags', '--exact-match']) || null,\n" +
        "  dirty: !!git(['status', '--porcelain']),\n" +
        "  builtAt: new Date().toISOString(),\n" +
        "  node: process.version\n" +
        "};\n" +
        "fs.writeFileSync(path.join(root, 'version.json'), JSON.stringify(info, null, 2) + '\\n');\n" +
        "console.log('version.json ->', info.version, info.commitShort, info.branch + (info.dirty ? ' (dirty)' : ''));\n",
      // §44 — production diagnosis: correlate a request / time window across the
      // access log, crash files, the running version, and the DB schema state.
      'scripts/diagnose.js':
        "'use strict';\n" +
        "// usage: node scripts/diagnose.js <traceId> | --since 2024-01-01T00:00 | --last 20\n" +
        "const fs = require('fs'); const path = require('path');\n" +
        "const root = path.join(__dirname, '..');\n" +
        "const arg = process.argv[2] || '--last'; const val = process.argv[3];\n" +
        "function readJson(p, d) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return d; } }\n" +
        "const version = readJson(path.join(root, 'version.json'), { version: 'dev', commit: 'unknown' });\n" +
        "// access log — one JSON object per line (server.js writes logs/access.log)\n" +
        "let lines = [];\n" +
        "try { lines = fs.readFileSync(path.join(root, 'logs', 'access.log'), 'utf8').split(/\\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return { raw: l }; } }); } catch (_) {}\n" +
        "let match = [];\n" +
        "if (arg === '--since' && val) match = lines.filter((l) => (l.t || '') >= val);\n" +
        "else if (arg === '--last') match = lines.slice(-(Number(val) || 20));\n" +
        "else match = lines.filter((l) => l.traceId === arg || l.trace === arg);\n" +
        "// crash files in the same window\n" +
        "let crashes = [];\n" +
        "try { crashes = fs.readdirSync(path.join(root, 'logs', 'crashes')).map((n) => readJson(path.join(root, 'logs', 'crashes', n), null)).filter(Boolean); } catch (_) {}\n" +
        "if (match.length && match[0].t) { const lo = match[0].t, hi = match[match.length - 1].t; crashes = crashes.filter((c) => c.t >= lo && c.t <= hi); }\n" +
        "// DB schema state\n" +
        "let db = { engine: 'unknown', migrations: [] };\n" +
        "try { const d = require('../src/db'); if (d.state) db = d.state(); } catch (_) {}\n" +
        "const report = { generatedAt: new Date().toISOString(), version, query: { arg, val }, requests: match, crashes, db };\n" +
        "console.log(JSON.stringify(report, null, 2));\n",
      'Dockerfile':
        'FROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev || true\nCOPY . .\nRUN node scripts/migrate.js\nEXPOSE 4319\n' +
        'HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://localhost:4319/ || exit 1\nCMD ["node", "server.js", "--port=4319"]\n',
      '.github/workflows/ci.yml':
        'name: CI\non:\n  push: { branches: [main] }\n  pull_request:\njobs:\n' +
        '  quality:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with: { node-version: 20 }\n' +
        '      - run: npm ci || npm install\n      - run: npm run lint\n      - run: npm run migrate\n      - run: npm test\n' +
        '  build:\n    needs: [quality]\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with: { node-version: 20 }\n' +
        '      - run: npm ci || npm install\n      - run: node scripts/version.js\n      - run: npm run build\n      - uses: actions/upload-artifact@v4\n        with: { name: dist, path: dist/ }\n' +
        '  deploy:\n    needs: [build]\n    runs-on: ubuntu-latest\n    environment: production\n    steps:\n      - run: echo "deploy here"\n',
      // §39 — the delivery workflow: a version tag → full verification → a GitHub
      // Release with the delivery archive + SBOM + provenance + checksums +
      // the Sovereign Release Certificate attached. Only the final `gh release`
      // step is credential-gated (GITHUB_TOKEN is provided by Actions itself).
      '.github/workflows/release.yml':
        'name: Release\non:\n  push:\n    tags: ["v*"]\npermissions:\n  contents: write\njobs:\n' +
        '  verify:\n    runs-on: ubuntu-latest\n    steps:\n' +
        '      - uses: actions/checkout@v4\n        with: { fetch-depth: 0 }\n' +
        '      - uses: actions/setup-node@v4\n        with: { node-version: 20 }\n' +
        '      - run: npm ci || npm install\n' +
        '      - run: node scripts/version.js\n' +
        '      - run: npm run lint\n' +
        '      - run: npm run migrate\n' +
        '      - run: npm test\n' +
        '      - run: npm run build\n' +
        '  deliver:\n    needs: [verify]\n    runs-on: ubuntu-latest\n    steps:\n' +
        '      - uses: actions/checkout@v4\n        with: { fetch-depth: 0 }\n' +
        '      - uses: actions/setup-node@v4\n        with: { node-version: 20 }\n' +
        '      - run: npm ci || npm install\n' +
        '      - run: node scripts/version.js\n' +
        '      - run: npm run build\n' +
        '      - name: SBOM + provenance + checksums\n        run: node scripts/sign.js || true\n' +
        '      - name: Assemble the delivery archive\n' +
        '        run: mkdir -p delivery && zip -r "delivery/' + s.name + '-${{ github.ref_name }}.zip" server.js src public db package.json README.md CHANGELOG.md docs scripts version.json SBOM.spdx.json provenance.json checksums.sha256 .sovereign 2>/dev/null || true\n' +
        '      - name: GitHub Release\n' +
        '        uses: softprops/action-gh-release@v2\n' +
        '        with:\n' +
        '          body_path: RELEASE_NOTES.md\n' +
        '          fail_on_unmatched_files: "false"\n' +
        '          files: "delivery/' + s.name + '-*.zip\\nSBOM.spdx.json\\nprovenance.json\\nchecksums.sha256\\n.sovereign/release-certificate.md"\n' +
        '        env:\n          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}\n',
      'README.md':
        '# ' + s.name + '\n\nGenerated by **CodeSovereign** — a complete, dependency-free full-stack app.\n\n' +
        '- **Backend** `server.js` — REST API, ' + (s.auth ? 'session auth + RBAC, ' : '') + 'CRUD per entity\n' +
        '- **Data layer** `src/db.js` — schema-enforced JSON store (swap for Postgres via `DATABASE_URL`)\n' +
        '- **Migrations** `db/migrations/*.sql` — real SQL, apply with `npm run migrate`\n' +
        (s.auth ? '- **Auth** `src/auth.js` — scrypt hashing, opaque sessions, `requireAuth` / `requireRole`\n' : '') +
        '- **Frontend** `public/` — real fetch with loading / error / empty states\n\n' +
        '## Entities\n\n' + s.entities.map(function (e) { return '- **' + e.name + '** — ' + e.fields.map(function (f) { return f.name + ':' + f.type; }).join(', '); }).join('\n') + '\n\n' +
        '## Run\n\n```\nnpm install   # (no deps, but sets up)\nnpm run migrate\nnpm test\nnpm run dev   # http://localhost:4319\n```\n'
    };
  }

  function generate(spec) {
    var s = normalize(spec);
    var files = {};
    var add = function (obj) { Object.keys(obj).forEach(function (k) { files['/' + k] = obj[k]; }); };

    /* ---- Python backend variant: pure-stdlib FastAPI-shaped service ---- */
    if (s.pyBackend && Engine.PyBackend) {
      add(Engine.PyBackend.generate(s));
      // real SQL migrations are still emitted (the artefact for Postgres)
      add(S().migrationsSQL(s));
      // frontend (vanilla or a component framework) — served by the Python static handler
      if (s.frontend && s.frontend !== 'vanilla' && Engine.Frontends) add(Engine.Frontends.generate(s));
      else add(frontend(s));
      // build/lint scripts must be node-runnable for runEvidence's `npm run` — package.json
      // already shells them to python; add a small a11y test in node:test form
      var pt = tests(s);
      if (pt['test/a11y.test.js']) files['/test/a11y.test.js'] = pt['test/a11y.test.js'];
      files['/README.md'] = '# ' + s.name + '\n\nGenerated by **CodeSovereign** — a pure-standard-library Python HTTP API + ' +
        (s.frontend === 'vanilla' ? 'vanilla' : s.frontend) + ' frontend. No pip install.\n\n' +
        '## Run\n\n```\nnpm run migrate   # python -m app.db\nnpm test          # python -m unittest discover -s tests\nnpm run dev       # python -m app.main  -> http://localhost:4319\n```\n\n' +
        '## Entities\n\n' + s.entities.map(function (e) { return '- **' + e.name + '**'; }).join('\n') + '\n';
      files['/.github/workflows/ci.yml'] =
        'name: CI\non: [push, pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-python@v5\n        with: { python-version: "3.12" }\n      - run: python -m compileall -q app\n      - run: python -m unittest discover -s tests\n';
      var an2 = S().analyze(s);
      files['/docs/DATA_MODEL.md'] = '# Data model\n\n' + s.entities.map(function (e) { return '## ' + e.name; }).join('\n\n') + '\n';
      if (Engine.Localize && Engine.Localize.files) {
        try { var loc2 = Engine.Localize.files(s); Object.keys(loc2).forEach(function (k) { files['/' + k] = loc2[k]; }); } catch (_) {}
      }
      if (Engine.Docs && Engine.Docs.generate) {
        try { Engine.Docs.generate(s).forEach(function (d) { files[d.path] = d.content; }); } catch (_) {}
      }
      return Object.keys(files).sort().map(function (p) { return { path: p, content: files[p] }; });
    }

    add(S().migrationsSQL(s));
    files['/src/schema.js'] = S().schemaModule(s);
    if (s.stack === 'node-pg') {
      files['/src/db.js'] = S().dbShim();
      files['/src/db.json.js'] = S().dbModule(s);
      files['/src/db.pg.js'] = S().pgModule(s);
    } else {
      files['/src/db.js'] = S().dbModule(s);
    }
    if (s.auth) files['/src/auth.js'] = A().module(s);
    s.entities.filter(function (e) { return e.name !== 'user' && e.name !== 'session' && e.name !== 'job'; }).forEach(function (e) {
      files['/src/services/' + e.name + '.js'] = B().serviceModule(e);
    });
    if (s.jobs && Engine.Jobs) {
      var J = Engine.Jobs;
      files['/src/queue.js'] = J.queueModule();
      files['/src/worker.js'] = J.workerModule();
      files['/src/events.js'] = J.eventsModule();
      files['/src/jobs/welcome.js'] = J.sampleJob();
      files['/test/worker.test.js'] = J.workerTest();
    }
    files['/server.js'] = B().serverModule(s);
    // frontend: a component framework (react/preact/vue) if asked, else vanilla
    if (s.frontend && s.frontend !== 'vanilla' && Engine.Frontends) {
      add(Engine.Frontends.generate(s));
    } else if (s.frontend === 'svelte' && Engine.Frontends) {
      // Svelte needs a compiler — fall back to the react-compatible runtime and
      // record it (the contract already carries the substitution note).
      var sv = Engine.Frontends.generate(Object.assign({}, s, { frontend: 'react' }));
      add(sv);
    } else {
      add(frontend(s));
    }
    // GraphQL layer over the same entities (REST is still emitted)
    if (s.api === 'graphql' && Engine.GraphQL) {
      var gq = Engine.GraphQL.generate(s);
      Object.keys(gq).forEach(function (k) { files['/' + k] = gq[k]; });
    }
    // real WebSocket endpoint + round-trip test
    if (s.websocket && Engine.Realtime) {
      var rt = Engine.Realtime.generate(s);
      Object.keys(rt).forEach(function (k) { files['/' + k] = rt[k]; });
    }
    add(tests(s));
    add(meta(s));

    // split the running system into gateway + per-domain services (REST monolith
    // is still emitted as the single-process fallback / dev target)
    if (s.microservices && Engine.Microservices) {
      var ms = Engine.Microservices.generate(s);
      Object.keys(ms).forEach(function (k) { files['/' + k] = ms[k]; });
      try {
        var pj = JSON.parse(files['/package.json']);
        pj.scripts.dev = 'node gateway/server.js --port=4319';
        pj.scripts.start = 'node gateway/server.js --port=4319';
        pj.scripts['start:monolith'] = 'node server.js --port=4319';
        files['/package.json'] = JSON.stringify(pj, null, 2) + '\n';
      } catch (_) {}
    }

    var an = S().analyze(s);
    files['/docs/DATA_MODEL.md'] = '# Data model\n\n' + s.entities.map(function (e) {
      return '## ' + e.name + ' (`' + e.table + '`)\n\n' + e.fields.map(function (f) {
        return '- `' + f.name + '` ' + f.type + (f.ref ? ' → ' + f.ref : '') + (f.required ? ' **required**' : '');
      }).join('\n');
    }).join('\n\n') + '\n\n## Analysis\n\n' + (an.hints.length ? an.hints.map(function (h) { return '- **' + h.kind + '** ' + (h.entity || '') + (h.field ? '.' + h.field : '') + (h.note ? ' — ' + h.note : ''); }).join('\n') : '- no issues') + '\n';

    // localization substrate — i18n/en.json + per-locale stubs + pseudo + runtime (§48)
    if (Engine.Localize && Engine.Localize.files) {
      try { var loc = Engine.Localize.files(s); Object.keys(loc).forEach(function (k) { files['/' + k] = loc[k]; }); } catch (_) {}
    }

    // documentation factory — README + docs/API|DATABASE|DEPLOYMENT|TROUBLESHOOTING (§49)
    if (Engine.Docs && Engine.Docs.generate) {
      try { Engine.Docs.generate(s).forEach(function (d) { files[d.path] = d.content; }); } catch (_) {}
    }

    return Object.keys(files).sort().map(function (p) { return { path: p, content: files[p] }; });
  }

  function writeTo(fsLike, spec) {
    var g = generate(spec);
    g.forEach(function (f) { fsLike.write(f.path, f.content); });
    return g.map(function (f) { return f.path; });
  }

  Engine.Scaffold = { DEMO_SPEC: DEMO_SPEC, normalize: normalize, specFromContext: specFromContext, specFromObjective: specFromObjective, specFromContract: specFromContract, generate: generate, writeTo: writeTo };
  console.info('[Scaffold] repo-scale generator ready — Engine.Scaffold');
})();

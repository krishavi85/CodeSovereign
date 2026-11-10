'use strict';
/* The generated project's own tests must cover EVERY entity and the relations between them, not only the first entity.
 * (Real-workspace finding: a "notes app with tags" got a tags table and API, but its generated tests never touched tags.)
 * The generated project is written to a temp folder and its own `node --test` is run; then its data layer is broken on purpose
 * (references not checked / no cascade) and the tests must fail, so they are shown to have teeth. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const cp = require('child_process');

module.exports = async function (t) {
  const dist = path.join(__dirname, '..', 'dist');
  const load = (n) => fs.readFileSync(path.join(dist, n), 'utf8');
  const data = {}, sov = {};
  const FS = { _data: data, isFile: (p) => !!data[p], exists: (p) => p in data, read: (p) => (data[p] ? data[p].content : null), write: (p, c) => { data[p] = { type: 'file', content: String(c) }; }, count: () => Object.keys(data).length, __flush: () => Promise.resolve() };
  const Sovereign = { read: (p) => { const r = sov[p]; return r == null ? null : (/\.json$/.test(p) ? JSON.parse(r) : r); }, write: (p, d) => { sov[p] = typeof d === 'string' ? d : JSON.stringify(d); } };
  const win = { console };
  win.window = win;
  win.localStorage = (() => { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } }; })();
  win.Engine = { FS, Sovereign };
  vm.createContext(win);
  for (const f of ['engine.schema.js', 'engine.auth.js', 'engine.jobs.js', 'engine.backend.js', 'engine.scaffold.js']) vm.runInContext(load(f), win, { filename: f });
  const SC = win.Engine.Scaffold;

  const spec = (auth) => ({ name: 'notes', auth, entities: [
    { name: 'note', fields: [{ name: 'body', type: 'longtext', required: true, max: 5000 }].concat(auth ? [{ name: 'ownerId', type: 'ref', ref: 'user', required: true }] : []) },   // as the contract-derived spec does
    { name: 'tag', fields: [{ name: 'title', type: 'text', required: true, max: 200 }, { name: 'noteId', type: 'ref', ref: 'note', required: true }] }
  ] });
  const writeProject = (files) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-scaffold-')); for (const f of files) { const p = path.join(dir, f.path); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, f.content); } return dir; };
  const runTests = (dir) => cp.spawnSync(process.execPath, ['--test', '--test-concurrency=1'], { cwd: dir, encoding: 'utf8', timeout: 180000, env: Object.assign({}, process.env, { CS_PERF_N: '30' }) });
  const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };

  for (const auth of [true, false]) {
    const label = auth ? 'with sign-in' : 'without sign-in';
    const files = SC.generate(spec(auth));
    const names = files.map((f) => f.path);
    t.ok('generated (' + label + '): entity test files exist for the domain entities', names.includes('/test/entities.test.js') && names.includes('/test/entities-api.test.js'));
    const ent = files.find((f) => f.path === '/test/entities.test.js').content;
    t.ok('generated (' + label + '): the data-layer test names note AND tag, checks required fields, checks the tag->note reference and the cascade', /every entity \(note, tag\)/.test(ent) && /db\.create\('tag', \{\}\)/.test(ent) && /tag\.noteId must point at an existing note, and is removed with it/.test(ent) && /ON DELETE CASCADE/.test(ent));
    const dir = writeProject(files);
    try {
      const r = runTests(dir);
      const out = String(r.stdout || '') + String(r.stderr || '');
      t.ok('generated (' + label + '): the project\'s own tests pass (node --test, exit ' + r.status + ')', r.status === 0, out.slice(-500));
      t.ok('generated (' + label + '): the entity tests really ran (every entity validates and stores; tag.noteId reference; api create and list)', /every entity \(note, tag\) validates and stores/.test(out) && /tag\.noteId must point at an existing note/.test(out) && /api: every entity \(note, tag\) can be created and listed/.test(out));
      if (auth) {
        // mutation 1: the data layer stops checking references
        const dbFile = path.join(dir, 'src', 'db.js');
        const orig = fs.readFileSync(dbFile, 'utf8');
        fs.writeFileSync(dbFile, orig.replace('await checkFKs(e, obj); checkUnique', 'checkUnique'));
        const m1 = runTests(dir);
        t.ok('mutation: if references are no longer checked, the generated tests FAIL (a tag may not point at a missing note)', m1.status !== 0 && /must point at an existing note/.test(String(m1.stdout) + String(m1.stderr)));
        // mutation 2: deleting a note leaves its tags behind
        fs.writeFileSync(dbFile, orig.replace("(f.onDelete === 'cascade')", '(false)'));
        const m2 = runTests(dir);
        t.ok('mutation: if deleting a note leaves its tags behind, the generated tests FAIL', m2.status !== 0 && /ON DELETE CASCADE/.test(String(m2.stdout) + String(m2.stderr)));
        // mutation 3: the server stops routing /api/tags (its route map is written into server.js)
        fs.writeFileSync(dbFile, orig);
        const srvFile = path.join(dir, 'server.js');
        const srv = fs.readFileSync(srvFile, 'utf8');
        const brokenSrv = srv.split("'tags': {").join("'tagz': {");
        t.ok('mutation 3 set-up: server.js routes the tags resource (so the break below is real)', brokenSrv !== srv);
        fs.writeFileSync(srvFile, brokenSrv);
        const m3 = runTests(dir);
        t.ok('mutation: if the tags API stops answering, the generated tests FAIL', m3.status !== 0 && /tag/.test(String(m3.stdout) + String(m3.stderr)));
        fs.writeFileSync(srvFile, srv);

        // ---- behaviour tests (one file per entity) ----
        t.ok('behaviour: a file per entity is generated', files.some((f) => f.path === '/test/behaviour-note.test.js') && files.some((f) => f.path === '/test/behaviour-tag.test.js'));
        t.ok('behaviour: they really ran (change and remove, refuse incomplete, list by parent, keep an owner\'s rows private)', /a note can be changed and then removed/.test(out) && /a tag can be changed and then removed/.test(out) && /an incomplete tag is refused/.test(out) && /tags can be listed by noteId, and go when their note goes/.test(out) && /another signed-in user cannot see or touch someone else's notes/.test(out));
        const mutate = (file, from, to, why) => { const p = path.join(dir, 'src', 'services', file); const o = fs.readFileSync(p, 'utf8'); const n = o.replace(from, to); t.ok('behaviour mutation set-up: ' + why + ' (the break is real)', n !== o); fs.writeFileSync(p, n); return () => fs.writeFileSync(p, o); };
        const failsWith = (rx) => { const r2 = runTests(dir); return r2.status !== 0 && rx.test(String(r2.stdout) + String(r2.stderr)); };
        let undo = mutate('note.js', "user.role !== 'admin' && row.ownerId !== user.id", 'false', 'the owner check is removed from the note service');
        t.ok('behaviour mutation: if anyone can read or change someone else\'s note, the generated tests FAIL', failsWith(/someone else's notes/));
        undo();
        undo = mutate('tag.js', "where[k] = query[k]", 'void k', 'the tag list stops filtering by query');
        t.ok('behaviour mutation: if listing tags ignores ?noteId=, the generated tests FAIL', failsWith(/tags can be listed by noteId/));
        undo();
        undo = mutate('note.js', 'return db.update(ENTITY, id, input);', 'return row;', 'updating a note no longer stores the change');
        t.ok('behaviour mutation: if a change to a note is not stored, the generated tests FAIL', failsWith(/a note can be changed and then removed/));
        undo();
        t.ok('after undoing every break the generated tests pass again (the failures above were caused by the breaks)', runTests(dir).status === 0);
      }
    } finally { rm(dir); }
  }

  // the builder's own demo spec (project, and task with a reference to project AND an owner): owner references inside the relation tests must resolve (a bug found by acceptance:build)
  const demoFiles = SC.generate(SC.DEMO_SPEC);
  t.ok('demo spec: entity test files are generated', demoFiles.some((f) => f.path === '/test/entities.test.js'));
  const demoDir = writeProject(demoFiles);
  try {
    const r = runTests(demoDir);
    t.ok('demo spec (project, task -> project, owner references): the generated project\'s own tests pass (exit ' + r.status + ')', r.status === 0, (String(r.stdout) + String(r.stderr)).split('\n').filter((l) => /✖|Error|actual|expected/.test(l)).slice(0, 8).join(' | '));
  } finally { rm(demoDir); }

  // unchanged for a single-entity project: no extra files
  const one = SC.generate({ name: 'solo', auth: true, entities: [{ name: 'note', fields: [{ name: 'body', type: 'longtext', required: true }] }] }).map((f) => f.path);
  t.ok('a single-entity project gets no extra entity test files (nothing changes for it)', !one.includes('/test/entities.test.js') && !one.includes('/test/entities-api.test.js') && one.includes('/test/api.test.js'));
};

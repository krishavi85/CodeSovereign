'use strict';
/* SALE-2: the nine new channels (validate, reviewDocument, setSourceAuthority, publish, rollback, knowledge, search, claims, document). */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const guard = require('../electron/lib/ipc-guard');
const ipc = require('../electron/lib/learning/ipc');
const { tmp, rm, makeLearning, proposal } = require('./sale-common');

const ROOT = path.join(__dirname, '..');

module.exports = async function (t) {
  const base = tmp('sale-kipc-'); const open = [];
  try {
    const handlers = {}; const ipcMain = { handle: (c, f) => { handlers[c] = f; }, on() {} };
    const RENDERER = path.join(ROOT, 'dist', 'index.html');
    guard.install(ipcMain, guard.makeTrust(RENDERER), () => {});
    const h = makeLearning(base); open.push(h);
    ipc.register((c, fn) => ipcMain.handle(c, fn), h.L);
    const good = { senderFrame: { url: pathToFileURL(RENDERER).href, parent: null } };
    const call = (n, p) => handlers['learning:' + n](good, p);
    const NEW = ['validate', 'reviewDocument', 'setSourceAuthority', 'publish', 'rollback', 'knowledge', 'search', 'claims', 'document'];
    t.ok('the nine SALE-2 channels exist and went through the guarded handle', NEW.every((n) => typeof handlers['learning:' + n] === 'function'));
    const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
    t.ok('the preload bridge has all nine and nothing that takes a path, a score or a confidence', NEW.every((n) => preload.includes("'learning:" + n + "'")) && !/learning:[A-Za-z]*(?:confidence|score|path)/i.test(preload));
    const bad = [['validate', { confidence: 0.99 }], ['validate', { limit: 100000 }], ['reviewDocument', { documentId: 'doc_0123456789abcdef01234567', decision: 'granted', confidence: 1 }], ['reviewDocument', { documentId: '../x', decision: 'granted' }],
      ['reviewDocument', { documentId: 'doc_0123456789abcdef01234567', decision: 'accept' }], ['setSourceAuthority', { sourceId: 'lsrc_0123456789abcdef', rank: 'god' }], ['search', {}], ['search', { query: 'x'.repeat(500) }], ['search', { query: 'a', limit: 1000 }],
      ['claims', { status: 'trusted' }], ['document', { documentId: 'C:\\x' }], ['publish', { scope: 'private' }], ['rollback', { to: 3 }], ['knowledge', { x: 1 }]];
    for (const [n, p] of bad) t.equal(n + ' rejects ' + JSON.stringify(p).slice(0, 60), (await call(n, p)).code, 'BAD_REQUEST');
    t.equal('__proto__ is not an accepted property of search', (await call('search', JSON.parse('{"query":"x","__proto__":{"a":1}}'))).code, 'BAD_REQUEST');

    const sid = (await call('proposeSource', proposal('https://docs.example.org'))).proposalId; await call('approveSource', { sourceId: sid, decision: 'granted' });
    const kn = await call('knowledge', {});
    t.ok('knowledge overview: public scope, no active snapshot yet, private scope not available', kn.ok && kn.knowledge.scope === 'public' && kn.knowledge.activeSnapshot === null && /not available/.test(kn.knowledge.privateScope));
    const v = await call('validate', {});
    t.ok('validate on an empty quarantine is a normal answer', v.ok && v.result.examined === 0);
    const p = await call('publish', {});
    t.ok('publishing an empty corpus works (version 1, no documents) and search answers empty', p.ok && p.version === 1 && p.documents === 0 && (await call('search', { query: 'anything' })).results.length === 0);
    t.equal('rollback with no earlier snapshot is a clean error', (await call('rollback', {})).code, 'NO_PREVIOUS_SNAPSHOT');
    t.equal('document on an unknown id is a clean error', (await call('document', { documentId: 'doc_0123456789abcdef01234567' })).code, 'NO_SUCH_DOCUMENT');
    t.equal('reviewing an unknown document is a clean error', (await call('reviewDocument', { documentId: 'doc_0123456789abcdef01234567', decision: 'granted' })).code, 'NO_SUCH_DOCUMENT');
    t.equal('declaring a source secondary needs no dialog', (await call('setSourceAuthority', { sourceId: sid, rank: 'secondary' })).decided, 'granted');
    t.equal('declaring a source primary goes through the (stubbed) native approval', (await call('setSourceAuthority', { sourceId: sid, rank: 'primary' })).decided, 'granted');
    t.equal('...and is stored', h.ms.internal.ensure().db.get('SELECT rank FROM source_authority WHERE source_id = ?', sid).rank, 'primary');
    const dump = JSON.stringify([kn, v, p, await call('claims', {})]);
    t.ok('no response carries a path', !/[A-Za-z]:\\\\/.test(dump) && !/learning[\\/](raw|norm|snapshots)/.test(dump));

    h.setFlag(false);
    for (const n of NEW) t.equal(n + ' is refused while the flag is off', (await call(n, { reviewDocument: { documentId: 'doc_0123456789abcdef01234567', decision: 'granted' }, setSourceAuthority: { sourceId: 'lsrc_0123456789abcdef', rank: 'primary' }, search: { query: 'x' }, document: { documentId: 'doc_0123456789abcdef01234567' } }[n] || {})).code, 'LEARNING_DISABLED');

    /* the SALE-2 files are inert */
    const files = ['knowledge.js', 'inspect.js', 'claims.js'].map((f) => path.join(ROOT, 'electron', 'lib', 'learning', f));
    const code = (f) => fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    t.ok('they require no network, process, vm or ipc module and never evaluate text', files.every((f) => !/require\(['"](?:https?|net|dns|tls|child_process|vm|electron)['"]\)|\beval\(|new Function\(|innerHTML/.test(code(f))));
    t.ok('the only module they use for I/O is the artifact store handed to them (no direct fs)', files.every((f) => !/require\(['"]fs['"]\)/.test(code(f))));
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    t.ok('no dependency was added', Object.keys(pkg.dependencies).length === 9);
  } finally { for (const x of open) { try { x.L.internal.abandon(); x.ms.internal.close(); } catch (_) { /* */ } } rm(base); }
};

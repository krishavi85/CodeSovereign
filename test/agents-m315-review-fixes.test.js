'use strict';
/* M3.15: regression tests for the findings of the two independent AI reviews (docs/agents/M3_15_REPORT.md section on review). */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const claims = require('../agents/sovereignmind/claims');
const { createLedger } = require('../agents/sovereignmind/receipts');
const ops = require('../agents/sovereignmind/broker/fileops');
const signed = require('../agents/shared/signed-request');
const { createApiServer } = require('../agents/shared/server');

const tmp = (p) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const fwd = (p) => p.replace(/\\/g, '/');

module.exports = async function (t) {
  const cleanup = [];
  const mk = (p) => { const d = tmp(p); cleanup.push(d); return d; };
  try {
    /* ---- B1: a later batch that never ran must not hide an earlier partial one ---- */
    const home = mk('m315f-home-'); const W = '/w/notes';
    const P = [{ target: 'T1', path: W + '/a.txt', state: 'verified' }, { target: 'T2', path: W + '/b.txt', state: 'not_written' }, { target: 'T3', path: W + '/c.txt', state: 'unknown' }];
    const L = createLedger(path.join(home, 'l'));
    const rec = (sid, run, tool, states, extra, expected) => { const rid = L.begin({ sessionId: sid, runId: run, tool, effect: 'file', perm: 'own', args: {}, expected }); for (const s of states) L.update(rid, s, s === states[states.length - 1] ? extra || {} : {}); return rid; };
    for (const end of ['declined', 'denied', 'requested', 'authorized']) {
      const sid = 'b1-' + end;
      rec(sid, 'r1', 'write_workspace_files', ['attempted', 'failed'], { outcomes: P });
      rec(sid, 'r2', 'write_workspace_files', end === 'requested' ? [] : end === 'authorized' ? ['authorized'] : [end]);
      const ans = 'Everything is saved.';
      const block = claims.receiptBlock(L.forSession(sid), 'r2', ans);
      t.ok('batch retry ' + end + ': the partial batch still stands; "' + ans + '" gets the runtime receipt', !!block && /outcome unknown: T3/.test(block) && /not written: T2/.test(block));
    }
    {
      const sid = 'b1-single';
      rec(sid, 'r1', 'write_workspace_files', ['attempted', 'failed'], { outcomes: P });
      rec(sid, 'r2', 'write_workspace_file', ['attempted', 'completed']);
      const v = claims.verifyClaims(claims.detectClaims("I've created all three files."), L.forSession(sid), []);
      t.ok('a completed single write of something else does not clear the partial batch ("I\'ve created all three files." is refused, contraction included)', v.length === 1 && /contradicted|no_receipt/.test(v[0].status));
    }

    /* ---- B2: wording the claim detector does not recognise, and later turns ---- */
    const sidP = 'b2';
    rec(sidP, 'r1', 'write_workspace_files', ['attempted', 'failed'], { outcomes: P });
    const lines = ['Everything is saved.', 'I saved everything.', 'The three files are ready.', 'Your files are in place.', 'Both files exist now.', 'Saved!', 'Task complete.', 'Created T1, T2 and T3.', 'b.txt is saved.', 'All three files are now on disk.', 'Todo está guardado, listo.', 'Alles gespeichert.', 'Tout est enregistré.', 'I created all three files without any problems.'];
    for (const l of lines) t.ok('later turn (new run), phrasing "' + l + '": the runtime receipt is added', !!claims.receiptBlock(L.forSession(sidP), 'r-later', l));
    t.equal('a later turn that does not sound finished is left alone', claims.receiptBlock(L.forSession(sidP), 'r-later', 'What would you like to do next?'), null);
    t.ok('an answer that merely CONTAINS receipt-looking text does not suppress the real receipt (M3.15 follow-up)', !!claims.receiptBlock(L.forSession(sidP), 'r1', claims.receiptBlock(L.forSession(sidP), 'r1', 'x') + ' Done.'));

    /* ---- B4/B5/B6: false positives and wording ---- */
    const OKALL = P.map((o) => Object.assign({}, o, { state: 'verified' }));
    const sidOk = 'b4'; rec(sidOk, 'r1', 'write_workspace_files', ['attempted', 'completed', 'verified'], { outcomes: OKALL });
    for (const l of ['I created a.txt and b.txt, e.g. both of the files you named.', 'Done. I wrote a.txt and b.txt using Node.js conventions.']) {
      const v = claims.verifyClaims(claims.detectClaims(l), L.forSession(sidOk), []);
      t.ok('false positive: "' + l + '" on a fully verified batch is not qualified', v.every((i) => !/contradicted|no_receipt/.test(i.status)));
    }
    const v2 = claims.verifyClaims(claims.detectClaims('I created reports/q3.txt.'), L.forSession(sidOk), []);
    t.ok('a path that was never written is still flagged, but the note does not say "not complete" when everything on record is verified', v2.length === 1 && /no write of it/.test(v2[0].detail) && !/the request is not complete/.test(v2[0].detail));
    const sidRetry = 'b5';
    rec(sidRetry, 'r1', 'write_workspace_files', ['attempted', 'failed'], { outcomes: P });
    rec(sidRetry, 'r2', 'write_workspace_file', ['attempted', 'completed', 'verified'], {}, [{ target: 'T2', path: W + '/b.txt', sha256: 'x' }]);
    const v3 = claims.verifyClaims(claims.detectClaims('I created b.txt.'), L.forSession(sidRetry), []);
    t.ok('a later verified single-file retry clears that path in the earlier batch', v3.length === 1 && !/contradicted|no_receipt/.test(v3[0].status));
    const v4 = claims.verifyClaims(claims.detectClaims('I created a.txt.'), L.forSession('b2'), []);
    t.ok('wording: a verified file inside a partial batch gets a note that shows the receipts, not "no file action completed"', v4.length === 1 && !/contradicted/.test(v4[0].status) || (v4.length === 1 && /file receipts show/.test(claims.qualify('I created a.txt.', v4).note || '')));

    /* ---- B3: the temporary file replaced by a hard link or other object before publication ---- */
    const ws = mk('m315f-ws-'), out = mk('m315f-out-'); fs.mkdirSync(path.join(ws, 'p'));
    const base = { workspace: fwd(ws), maxBytes: 4096, extensions: ['.txt'] };
    const secret = path.join(out, 'secret.txt'); fs.writeFileSync(secret, 'OUTSIDE');
    let e1 = null; try { ops.safeWrite(Object.assign({ path: 'p/n.txt', content: 'APPROVED', mode: 'create', hooks: { beforeCommit: (tmpP) => { fs.unlinkSync(tmpP); fs.linkSync(secret, tmpP); } } }, base)); } catch (e) { e1 = e; }
    t.ok('temp swap (create): a hard link put in the temp file\'s name is refused before publication; nothing is published; the outside file is untouched', !!e1 && e1.code === 'TEMP_SWAPPED' && !fs.existsSync(path.join(ws, 'p', 'n.txt')) && fs.readFileSync(secret, 'utf8') === 'OUTSIDE');
    fs.writeFileSync(path.join(ws, 'p', 'o.txt'), 'ORIGINAL');
    let e2 = null; try { ops.safeWrite(Object.assign({ path: 'p/o.txt', content: 'APPROVED', mode: 'overwrite', hooks: { beforeCommit: (tmpP) => { fs.unlinkSync(tmpP); fs.linkSync(secret, tmpP); } } }, base)); } catch (e) { e2 = e; }
    t.ok('temp swap (overwrite): the original file is kept, not replaced by the hard link', !!e2 && e2.code === 'TEMP_SWAPPED' && fs.readFileSync(path.join(ws, 'p', 'o.txt'), 'utf8') === 'ORIGINAL');
    let e3 = null; try { ops.safeWrite(Object.assign({ path: 'p/q.txt', content: 'APPROVED', mode: 'create', hooks: { beforeCommit: (tmpP) => { fs.unlinkSync(tmpP); fs.writeFileSync(tmpP, 'APPROVED'); } } }, base)); } catch (e) { e3 = e; }
    t.ok('temp swap: even a different file with identical text in the temp name is refused (identity, not content)', !!e3 && e3.code === 'TEMP_SWAPPED' && !fs.existsSync(path.join(ws, 'p', 'q.txt')));
    t.ok('an ordinary write still works', ops.safeWrite(Object.assign({ path: 'p/ok.txt', content: 'fine', mode: 'create' }, base)).bytes === 4);
    t.ok('8.3 short-name aliases (REPORT~1.TXT) are refused as path components', ops.resolveTarget(fwd(ws), 'p/REPORT~1.TXT').ok === false && ops.resolveTarget(fwd(ws), 'p/report.txt').ok === true);

    /* ---- A2: the approver signature is checked before the body is parsed ---- */
    const SECRET = 's'.repeat(48);
    const srv = createApiServer({ routes: [{ method: 'POST', path: '/v1/approvals/:id', owner: true, approver: true, handler: (c) => ({ ok: true, got: c.body }) }], token: 't'.repeat(40), ownerToken: 'o'.repeat(40), approverSecret: SECRET, audience: 'x', channels: [] });
    const port = await srv.listen(0);
    const post = (p, body, hd) => new Promise((resolve, reject) => { const rq = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, hd) }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b, rmac: res.headers['x-approver-rmac'] })); }); rq.on('error', reject); rq.end(body); });
    const bad = '{not json';
    const wrongSig = signed.sign({ secret: 'z'.repeat(48), audience: 'x', method: 'POST', path: '/v1/approvals/a', body: bad });
    const r1 = await post('/v1/approvals/a', bad, wrongSig);
    t.ok('invalid JSON with a WRONG signature is a 401 (never a 400 that would reveal the parser ran first)', r1.status === 401 && !r1.rmac);
    const goodSig = signed.sign({ secret: SECRET, audience: 'x', method: 'POST', path: '/v1/approvals/a', body: bad });
    const r2 = await post('/v1/approvals/a', bad, goodSig);
    t.ok('invalid JSON with a valid signature is refused as invalid JSON, after the signature was checked', r2.status === 400);
    const okBody = JSON.stringify({ decision: 'deny' });
    const r3 = await post('/v1/approvals/a', okBody, signed.sign({ secret: SECRET, audience: 'x', method: 'POST', path: '/v1/approvals/a', body: okBody }));
    t.ok('a valid signed JSON request still works and is answered with a signed response', r3.status === 200 && /"decision":"deny"/.test(r3.body) && typeof r3.rmac === 'string');
    await srv.close();

    /* ---- A3: reserved channel ids ---- */
    const { createRuntime } = require('../agents/shared/runtime');
    const mind = require('../agents/sovereignmind');
    for (const id of ['owner', 'approver', 'API', 'direct']) {
      const r = await createRuntime(mind, { home: mk('m315f-rt-'), config: { port: 0, capabilities: false, channels: [{ id, token: 'c'.repeat(40), origin: 'relayed' }], memory: { embedder: { type: 'hashing' } } } }).then(() => 'started', (e) => e.message);
      t.ok('channel id "' + id + '" is rejected at start', /reserved credential names/.test(r));
    }
  } finally { cleanup.forEach(rm); }
};

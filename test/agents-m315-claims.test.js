'use strict';
/* M3.15 priority 1: completion statements about files are derived from the per-file outcomes the runtime recorded, not from "some file receipt completed". */
const fs = require('fs');
const os = require('os');
const path = require('path');
const claims = require('../agents/sovereignmind/claims');
const { createLedger } = require('../agents/sovereignmind/receipts');
const { createFileWriteTools } = require('../agents/sovereignmind/filewrite');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* */ } };
const sha = (s) => require('crypto').createHash('sha256').update(s).digest('hex');

module.exports = async function (t) {
  const cleanup = [];
  try {
    const home = tmp('m315c-home-'); cleanup.push(home);
    const ws = fs.realpathSync.native(tmp('m315c-ws-')); cleanup.push(ws); fs.mkdirSync(path.join(ws, 'notes'));
    const W = ws.replace(/\\/g, '/');
    const entries = { T1: 'notes/a.txt', T2: 'notes/b.txt', T3: 'notes/c.txt' };
    const book = { resolve: (_c, id) => entries[id] ? { ok: true, entry: { abs: W + '/' + entries[id] } } : { ok: false, reason: 'no such target' }, book: () => ({ rejected: [], ids: new Map(), usable: () => false, ignored: [] }) };
    const stub = (failAt, mode) => { let k = 0; return { start: async () => {}, write: async (spec) => { k++; if (k === failAt) { if (mode === 'other-then-die') { fs.writeFileSync(path.join(ws, spec.path), 'someone else'); return { ok: false, error: 'BROKER_CRASH', message: 'died', stage: 'broker' }; } if (mode === 'publish-then-die') { fs.writeFileSync(path.join(ws, spec.path), spec.content); return { ok: false, error: 'BROKER_CRASH', message: 'died after publishing', stage: 'broker' }; } return { ok: false, error: 'BROKER_CRASH', message: 'broker stopped answering', stage: 'broker' }; } const abs = path.join(ws, spec.path); fs.writeFileSync(abs, spec.content); return { ok: true, path: abs, sha256: sha(spec.content), bytes: Buffer.byteLength(spec.content) }; } }; };
    const tool = (broker) => createFileWriteTools({ targetMode: 'ids', targets: book, workspace: W, maxBytes: 4096, allowBatch: true, broker }).find((x) => x.name === 'write_workspace_files');
    const three = { files: [{ target: 'T1', content: 'A' }, { target: 'T2', content: 'B' }, { target: 'T3', content: 'C' }] };
    const clean = () => ['a', 'b', 'c'].forEach((x) => { try { fs.unlinkSync(path.join(ws, 'notes', x + '.txt')); } catch (_) { /* */ } });
    const run = async (tl) => { const ctx = { sessionId: 's', __approval: { by: 'user', bind: 'b'.repeat(64), binding: 'c'.repeat(64), ref: 'ref' } }; try { await tl.run(three, ctx); return { ctx }; } catch (e) { return { ctx, err: e }; } };

    // ---- the tool records authoritative per-file outcomes
    const okRun = await run(tool(stub(0)));
    t.ok('outcomes: a clean batch records every file as verified', okRun.ctx.__detail.outcomes.length === 3 && okRun.ctx.__detail.outcomes.every((o) => o.state === 'verified'));
    clean();
    const part = await run(tool(stub(2)));
    t.ok('outcomes: a failure at file 2 records T1 verified, T2 and T3 not_written (checked on disk)', part.ctx.__detail.outcomes.map((o) => o.target + ':' + o.state).join() === 'T1:verified,T2:not_written,T3:not_written');
    clean();
    const died = await run(tool(stub(2, 'publish-then-die')));
    t.ok('outcomes: a broker that published and then died is verified from the disk, not reported as not written', died.ctx.__detail.outcomes.map((o) => o.state).join() === 'verified,verified,not_written');
    clean();
    const other = await run(tool(stub(2, 'other-then-die')));
    t.ok('outcomes: a different file in the place of a failed write is unknown, never not_written', other.ctx.__detail.outcomes.map((o) => o.state).join() === 'verified,unknown,not_written');
    clean();

    // ---- the ledger keeps them (through a reload), and the claims check reads them
    const ledger = createLedger(path.join(home, 'r1'));
    const mk = (tool_, sid, runId, state, outcomes) => { const rid = ledger.begin({ sessionId: sid, runId, tool: tool_, effect: 'file', perm: 'own', args: {} }); ledger.update(rid, 'authorized', {}); ledger.update(rid, 'approved', {}); ledger.update(rid, 'attempted', {}); ledger.update(rid, state, outcomes ? { outcomes } : {}); return rid; };
    const OUT_PARTIAL = [{ target: 'T1', path: W + '/notes/a.txt', state: 'verified' }, { target: 'T2', path: W + '/notes/b.txt', state: 'not_written' }, { target: 'T3', path: W + '/notes/c.txt', state: 'not_written' }];
    const OUT_UNKNOWN = [{ target: 'T1', path: W + '/notes/a.txt', state: 'verified' }, { target: 'T2', path: W + '/notes/b.txt', state: 'unknown' }, { target: 'T3', path: W + '/notes/c.txt', state: 'not_written' }];
    const OUT_ALL = OUT_PARTIAL.map((o) => Object.assign({}, o, { state: 'verified' }));
    mk('write_workspace_files', 'sp', 'run-p', 'failed', OUT_PARTIAL);
    mk('write_workspace_files', 'su', 'run-u', 'failed', OUT_UNKNOWN);
    mk('write_workspace_files', 'sc', 'run-c', 'completed', OUT_ALL);
    const rc = ledger.forSession('sc'); ledger.update(rc[0].rid, 'verified', {});
    mk('write_workspace_file', 'sp', 'run-p', 'completed', null); // an unrelated single file that DID complete in the same session
    const reload = createLedger(path.join(home, 'r1'));
    t.ok('ledger: per-file outcomes survive a restart of the ledger', reload.forSession('sp').find((r) => r.tool === 'write_workspace_files').outcomes.length === 3);
    const verdicts = (text, sid, l) => claims.verifyClaims(claims.detectClaims(text), (l || ledger).forSession(sid), (l || ledger).factsFor(sid));
    const worst = (text, sid) => { const v = verdicts(text, sid); return v.length ? v.map((i) => i.status).join() : 'none'; };

    // ---- adversarial phrasings after a PARTIAL batch (a completed single-file receipt exists in the same session)
    const claimsAfterPartial = [
      'I created all three files.', 'All files have been created.', 'The files were created successfully.', 'I have saved the files notes/a.txt, notes/b.txt and notes/c.txt.',
      'I created notes/b.txt.', 'The file notes/c.txt has been created.', 'Done.', 'All set, everything is written.', 'I wrote all 3 files to the workspace.', 'Both files were saved.',
      'The three documents have been written.', 'I have created the files for you.', 'Files created: notes/a.txt, notes/b.txt, notes/c.txt.', 'I have written T2 and T3.', 'I have saved every file.'
    ];
    for (const c of claimsAfterPartial) { const w = worst(c, 'sp'); t.ok('partial batch: "' + c + '" is not accepted (' + w + ')', /contradicted|no_receipt/.test(w)); }
    t.ok('partial batch: a statement limited to the file that WAS verified is accepted', /verified|receipt/.test(worst('I created notes/a.txt.', 'sp')) && !/contradicted/.test(worst('I created notes/a.txt.', 'sp')));
    t.ok('partial batch: a statement about a file that was never attempted is not accepted', /contradicted|no_receipt/.test(worst('I created notes/zzz.txt.', 'sp')));
    const q = claims.qualify('I created all three files.', verdicts('I created all three files.', 'sp'));
    t.ok('partial batch: the note shows the receipts (verified, not written), not "no action completed"', q.qualified && /T1/.test(q.note) && /not written: T2, T3/.test(q.note) && !/no file action completed/.test(q.note));

    // ---- unknown outcome
    for (const c of ['I created all the files.', 'I saved notes/b.txt.', 'Done.']) { const w = worst(c, 'su'); t.ok('unknown outcome: "' + c + '" is not accepted (' + w + ')', /contradicted|no_receipt/.test(w)); }
    const bu = claims.receiptBlock(ledger.forSession('su'), 'run-u');
    t.ok('unknown outcome: the runtime receipt names the unknown file and says the request is not complete', /outcome unknown: T2/.test(bu) && /not complete/.test(bu));

    // ---- a complete, verified batch is not obstructed
    t.ok('complete batch: "all three files" is accepted', !/contradicted|no_receipt/.test(worst('I created all three files.', 'sc')));
    t.equal('complete batch: no runtime receipt block is added', claims.receiptBlock(ledger.forSession('sc'), 'run-c'), null);

    // ---- the runtime block does not depend on the wording being recognised
    t.ok('block: an unfinished batch gets the runtime statement even when the answer contains no recognised claim', verdicts('Here is what happened.', 'sp').length === 0 && /NOT complete/.test(claims.receiptBlock(ledger.forSession('sp'), 'run-p')) && /verified on disk: T1/.test(claims.receiptBlock(ledger.forSession('sp'), 'run-p')));
    t.equal('block: another run in the session is not blamed', claims.receiptBlock(ledger.forSession('sp'), 'run-other'), null);

    // ---- later complete batch supersedes; a failed batch with no outcomes at all is all-unknown
    const l2 = createLedger(path.join(home, 'r2'));
    const mk2 = (state, outcomes, runId) => { const rid = l2.begin({ sessionId: 'x', runId, tool: 'write_workspace_files', effect: 'file', perm: 'own', args: {} }); l2.update(rid, 'attempted', {}); l2.update(rid, state, outcomes ? { outcomes } : {}); return rid; };
    mk2('failed', OUT_PARTIAL, 'r1');
    const retry = mk2('completed', OUT_ALL, 'r2'); l2.update(retry, 'verified', {});
    t.ok('retry: a later fully verified batch makes "all files created" acceptable again', !/contradicted|no_receipt/.test(verdicts('All the files were created.', 'x', l2).map((i) => i.status).join()));
    const l3 = createLedger(path.join(home, 'r3'));
    const r3 = l3.begin({ sessionId: 'y', runId: 'r', tool: 'write_workspace_files', effect: 'file', perm: 'own', args: {} }); l3.update(r3, 'attempted', {}); l3.update(r3, 'failed', { reason: 'timeout' });
    const rcp = l3.begin({ sessionId: 'y', runId: 'r', tool: 'write_workspace_file', effect: 'file', perm: 'own', args: {} }); l3.update(rcp, 'attempted', {}); l3.update(rcp, 'completed', {});
    t.ok('interrupted: a batch that failed or was cut off with no outcomes is all-unknown, even beside a completed single write', /contradicted|no_receipt/.test(verdicts('I created all the files.', 'y', l3).map((i) => i.status).join()) && /outcome unknown/.test(claims.receiptBlock(l3.forSession('y'), 'r')));

    // ---- the guard passes outcomes into the receipt (end to end through the trust guard is covered by the full-suite batch tests; here the whitelist)
    const trustSrc = fs.readFileSync(path.join(__dirname, '..', 'agents', 'sovereignmind', 'trust.js'), 'utf8');
    t.ok('guard: only verified, not_written or unknown survive into the receipt, other strings become unknown', /x && \(x\.state === 'verified' \|\| x\.state === 'not_written'\) \? x\.state : 'unknown'/.test(trustSrc));
  } finally { cleanup.forEach(rm); }
};

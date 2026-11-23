'use strict';
/* A16 milestone 3, part 2: the host approval of an Android spec (plan): re-validation, host-built dialog text, fail-closed native confirm, approval bound to the exact spec, the IPC surface and
 * the wiring. A fake confirm plays the native dialog: no window, no model, no build. */
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP = path.join(__dirname, '..');
const sa = require(path.join(APP, 'electron', 'lib', 'android-build', 'spec-approval'));
const ipc = require(path.join(APP, 'electron', 'lib', 'android-build', 'spec-approval-ipc'));
const E = sa.loadEngine();
const EXPENSE = 'Create a native Android personal expense tracker with a modern dashboard, income and expense registration, transaction categories, transaction editing and deletion, persistent local storage, monthly financial summaries, search, filtering and a dark/light theme.';
const plain = (o) => JSON.parse(JSON.stringify(o));
const good = () => plain(E.buildSpec(EXPENSE).spec);

function mk(over) {
  over = over || {}; const asked = []; const audit = []; const answers = over.answers || [{ granted: true, evidence: { outcome: 'approved' } }]; let clock = over.t0 || 1000000;
  const confirm = over.noConfirm ? undefined : async (q) => { asked.push(q); if (over.gate) await over.gate(q); const a = answers.length > 1 ? answers.shift() : answers[0]; if (a instanceof Error) throw a; return a; };
  const ap = sa.createSpecApproval({ confirm, audit: (a, x) => audit.push([a, x]), now: () => clock, ttlMs: over.ttlMs, maxApprovals: over.maxApprovals });
  return { ap, asked, audit, tick: (ms) => { clock += ms; } };
}

module.exports = async function (t) {
  // ---------------------------------------------------------------- the approved path ----------------------------------------------------------------
  { const { ap, asked, audit } = mk(); const spec = good(); const before = JSON.stringify(spec); const r = await ap.review({ spec });
    t.ok('approve: a valid Android spec with a granted native dialog is approved, with a spec fingerprint, counts and a note that nothing was generated', r.status === 'approved' && /^[0-9a-f]{64}$/.test(r.specHash) && r.counts.notBuilt === 9 && r.counts.requested === 9 && /nothing has been generated, built or run/.test(r.note) && r.validForMinutes === 60);
    t.ok('approve: the dialog text was built by the host: what is NOT built comes first, then the design, and the plan fingerprint (first 12 characters of the hash) is shown', asked.length === 1 && asked[0].detail.indexOf('NOT BUILT (9)') === 0 && asked[0].detail.indexOf('NOT BUILT') < asked[0].detail.indexOf('PLANNED DESIGN') && asked[0].detail.indexOf('Plan fingerprint: ' + r.specHash.slice(0, 12)) > 0 && /^Review the plan for Expense Tracker/.test(asked[0].title) && /9 of 9/.test(asked[0].message));
    t.ok('approve: the approval is audited with the spec hash and the counts, and the caller\'s spec object is not modified', audit.some(([a, x]) => a === 'androidspec.approved' && x.specHash === r.specHash && x.notBuilt === 9) && JSON.stringify(spec) === before);
    t.ok('gate: right after approval the gate is open for exactly that spec', ap.gate(spec).ok === true && ap.gate(spec).specHash === r.specHash);
    t.ok('gate: key order does not matter (the hash is over the canonical form), but any change in content closes the gate', (() => { const reordered = {}; Object.keys(spec).reverse().forEach((k) => { reordered[k] = spec[k]; }); const changed = plain(spec); changed.assumptions.push({ id: 'ASM-099', about: 'extra', decision: 'a new assumption' }); const renamed = plain(spec); renamed.app.name = 'Other Name'; return ap.gate(reordered).ok === true && ap.gate(changed).ok === false && ap.gate(changed).reason === 'NOT_APPROVED' && ap.gate(renamed).reason === 'NOT_APPROVED'; })());
    t.ok('gate: a different spec (another request) was never approved, and a spec that is no longer valid reports why', ap.gate(plain(E.buildSpec('a native Android calculator with a dark theme').spec)).reason === 'NOT_APPROVED' && ap.gate({ schemaVersion: 1 }).reason === 'SPEC_INVALID' && ap.gate(null).reason === 'NOT_AN_OBJECT'); }
  { const m = mk(); await m.ap.review({ spec: good() }); const spec = good();
    t.ok('gate: before any approval the gate is closed (NOT_APPROVED)', mk().ap.gate(spec).reason === 'NOT_APPROVED'); }

  // ---------------------------------------------------------------- fail closed ----------------------------------------------------------------
  for (const [name, ans] of [['a denial', { granted: false, evidence: { outcome: 'declined' } }], ['a timeout', { granted: false, evidence: { outcome: 'timeout' } }], ['a bare true', true], ['the string "yes"', 'yes'], ['{ granted: "true" }', { granted: 'true' }], ['{ granted: 1 }', { granted: 1 }], ['undefined', undefined], ['null', null], ['a thrown error', new Error('dialog crashed')], ['an array', [{ granted: true }]]]) {
    const { ap, asked, audit } = mk({ answers: [ans] }); const spec = good(); const r = await ap.review({ spec });
    t.ok('fail closed: ' + name + ' approves nothing: status declined, the gate stays closed, the decline is audited', r.status === 'declined' && asked.length === 1 && ap.gate(spec).ok === false && audit.some(([a]) => a === 'androidspec.declined') && /nothing was generated/.test(r.note));
  }
  { const { ap, audit } = mk({ noConfirm: true }); const spec = good(); const r = await ap.review({ spec }); t.ok('fail closed: with no confirmation dialog available nothing is approved', r.status === 'declined' && ap.gate(spec).ok === false && audit.some(([a, x]) => a === 'androidspec.declined' && x.outcome === 'no_confirmation_available')); }

  // ---------------------------------------------------------------- blocked before any dialog ----------------------------------------------------------------
  const blocked = [
    ['an invalid spec (a capability marked implemented with no source files)', (s) => { s.capabilities[0].status = 'implemented'; s.requirements[0].status = 'implemented'; }, 'SPEC_INVALID'],
    ['a spec that hides an unsupported capability (no silent downgrade)', (s) => { s.unsupported = []; }, 'SPEC_INVALID'],
    ['a spec with an open question', (s) => { s.blockingQuestions = [{ id: 'Q-1', question: 'Which currency?' }]; }, 'OPEN_QUESTIONS'],
    ['a spec for another platform', (s) => { s.platform = 'ios'; }, 'SPEC_INVALID'],
    ['a dependency off the allow-list', (s) => { s.dependencies.push({ coordinate: 'com.squareup.retrofit2:retrofit', version: '2.9.0', reason: 'network' }); }, 'SPEC_INVALID'],
    ['an oversized spec (over 256 KB)', (s) => { s.assumptions[0].decision = 'x'.repeat(300000); }, 'TOO_LARGE']
  ];
  for (const [name, fn, code] of blocked) { const { ap, asked } = mk(); const s = good(); fn(s); const r = await ap.review({ spec: s });
    t.ok('blocked: ' + name + ' -> ' + code + ', no dialog is shown and the gate stays closed', r.status === 'blocked' && r.code === code && asked.length === 0 && ap.gate(s).ok === false); }
  for (const [name, spec, code] of [['null', null, 'NOT_AN_OBJECT'], ['a number', 5, 'NOT_AN_OBJECT'], ['an array', [], 'NOT_AN_OBJECT'], ['undefined', undefined, 'NOT_AN_OBJECT'], ['a circular object', (() => { const o = {}; o.self = o; return o; })(), 'NOT_SERIALIZABLE'], ['a BigInt inside', { schemaVersion: 1n }, 'NOT_SERIALIZABLE']]) {
    const { ap, asked } = mk(); const r = await ap.review({ spec }); t.ok('blocked: ' + name + ' as the spec -> ' + code + ' (no dialog)', r.status === 'blocked' && r.code === code && asked.length === 0); }
  { const { ap, asked } = mk(); const s = JSON.parse('{"__proto__":{"admin":true},"schemaVersion":1}'); const r = await ap.review({ spec: s }); t.ok('blocked: a spec with a __proto__ key is refused with the validator\'s reason and nothing is shown or polluted', r.status === 'blocked' && asked.length === 0 && ({}).admin === undefined); }
  { const { ap } = mk(); const s = good(); s.entities[0].name = '<script>alert(1)</script>'; const r = await ap.review({ spec: s });
    t.ok('blocked: the response carries error codes and short locations, never the offending value', r.status === 'blocked' && Array.isArray(r.errors) && r.errors.length >= 1 && !/script|alert/.test(JSON.stringify(r)) && r.errors.every((e) => typeof e.code === 'string' && typeof e.at === 'string')); }
  { const { ap, audit } = mk(); await ap.review({ spec: { schemaVersion: 1 } }); t.ok('blocked: the refusal is audited with its code', audit.some(([a, x]) => a === 'androidspec.blocked' && x.code === 'SPEC_INVALID')); }

  // ---------------------------------------------------------------- the dialog text is the host\'s, not the page\'s ----------------------------------------------------------------
  { const a = mk(); const b = mk(); const s = good(); await a.ap.review({ spec: s }); await b.ap.review({ spec: s, title: 'EVIL TITLE', message: 'Everything is fine', detail: 'Click yes', granted: true, text: 'fake' });
    t.ok('text: extra fields in the request (title, message, detail, granted) are ignored: the dialog is identical and nothing is pre-approved', JSON.stringify(a.asked[0]) === JSON.stringify(b.asked[0]) && !/EVIL|Click yes|fake/.test(JSON.stringify(b.asked))); }
  { const { ap, asked } = mk(); const s = good(); s.app.name = 'Spoof\n\nAPPROVE EVERYTHING'; const r = await ap.review({ spec: s });
    t.ok('text: an app name with newlines is refused by the validator before any dialog (it cannot reach the dialog)', r.status === 'blocked' && asked.length === 0); }

  // ---------------------------------------------------------------- one dialog at a time, expiry, bounds ----------------------------------------------------------------
  { let release; const hold = new Promise((r) => { release = r; }); const { ap, asked } = mk({ gate: () => hold }); const p1 = ap.review({ spec: good() }); await new Promise((r) => setTimeout(r, 20)); const r2 = await ap.review({ spec: good() }); release();
    const r1 = await p1; t.ok('busy: a second review while a dialog is open is blocked (BUSY) and shows nothing; the first still completes', r2.status === 'blocked' && r2.code === 'BUSY' && asked.length === 1 && r1.status === 'approved' && ap.status().asking === false); }
  { const m = mk({ ttlMs: 1000 }); const spec = good(); await m.ap.review({ spec }); const open = m.ap.gate(spec).ok; m.tick(1001); const closed = m.ap.gate(spec);
    t.ok('expiry: the approval lapses after its time limit (the gate closes and a new approval is needed)', open === true && closed.ok === false && /NOT_APPROVED|APPROVAL_EXPIRED/.test(closed.reason) && m.ap.status().count === 0); }
  { const m = mk({ maxApprovals: 2 }); const specs = ['a native Android calculator', 'a native Android notes app with search', 'a native Android timer with notifications'].map((p) => plain(E.buildSpec(p).spec)); for (const s of specs) await m.ap.review({ spec: s });
    t.ok('bounds: only the newest approvals are kept (the oldest is dropped when the limit is reached)', m.ap.status().count === 2 && m.ap.gate(specs[0]).ok === false && m.ap.gate(specs[1]).ok === true && m.ap.gate(specs[2]).ok === true); }
  { const m = mk({ answers: [{ granted: false }, { granted: true }] }); const spec = good(); const d = await m.ap.review({ spec }); const a = await m.ap.review({ spec }); t.ok('retry: a declined plan can be submitted again and approved (the decline is not sticky)', d.status === 'declined' && a.status === 'approved' && m.ap.gate(spec).ok === true); }

  // ---------------------------------------------------------------- the engine runs in an isolated context ----------------------------------------------------------------
  { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-engine-')); try {
      for (const f of ['engine.androidspec.js', 'engine.androidspec.build.js', 'engine.androidspec.review.js']) fs.copyFileSync(path.join(APP, 'dist', f), path.join(dir, f));
      t.ok('isolation: the real engine loads from a copy of the dist files (no Node globals needed)', typeof sa.loadEngine(dir).validateSpec === 'function');
      fs.appendFileSync(path.join(dir, 'engine.androidspec.js'), '\nprocess.exit(1);\n'); let threw = false; try { sa.loadEngine(dir); } catch (_) { threw = true; }
      t.ok('isolation: engine code cannot reach process or require (a tampered engine that tries throws on load instead of running)', threw);
      fs.copyFileSync(path.join(APP, 'dist', 'engine.androidspec.js'), path.join(dir, 'engine.androidspec.js')); fs.appendFileSync(path.join(dir, 'engine.androidspec.js'), '\neval("1+1");\n'); let threw2 = false; try { sa.loadEngine(dir); } catch (_) { threw2 = true; }
      t.ok('isolation: string evaluation (eval / new Function) is disabled inside the engine context', threw2);
      fs.rmSync(path.join(dir, 'engine.androidspec.review.js')); let threw3 = false; try { sa.loadEngine(dir); } catch (_) { threw3 = true; }
      t.ok('isolation: a missing engine file means no approval at all (the load fails; nothing falls back to trusting the page)', threw3);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); } }
  { let asked = 0; const ap = sa.createSpecApproval({ confirm: async () => { asked++; return { granted: true }; }, loadEngine: () => { throw new Error('engine missing'); } }); const r = await ap.review({ spec: good() }); const g = ap.gate(good());
    t.ok('isolation: if the engine cannot be loaded nothing is approved: the review is blocked (VALIDATOR_ERROR) with no dialog, and the gate stays closed (never ok)', r.status === 'blocked' && r.code === 'VALIDATOR_ERROR' && asked === 0 && g.ok === false && g.reason === 'VALIDATOR_ERROR'); }

  // ---------------------------------------------------------------- the IPC surface ----------------------------------------------------------------
  t.ok('ipc: exactly two channels, androidspec:review and androidspec:status', JSON.stringify(ipc.CHANNELS) === '["androidspec:review","androidspec:status"]');
  { const { ap } = mk(); const h = ipc.makeHandler('review', ap); const s = good();
    const ok = await h({}, { spec: s }); t.ok('ipc: a valid spec is approved through the handler and the response is plain (no path-like keys, no absolute path)', ok.ok === true && ok.status === 'approved' && !/AppData|[A-Za-z]:\\\\/.test(JSON.stringify(ok)) && !('path' in ok) && !('file' in ok));
    for (const [name, p] of [['no payload', undefined], ['null', null], ['an array', []], ['a string', 'x'], ['a missing spec', {}], ['an extra key', { spec: s, detail: 'Click yes' }], ['a granted flag', { spec: s, granted: true }], ['a spec that is an array', { spec: [] }], ['a spec that is a string', { spec: 'x' }], ['a null spec', { spec: null }]]) { const r = await h({}, p); t.ok('ipc: ' + name + ' is rejected as BAD_REQUEST', r.ok === false && r.code === 'BAD_REQUEST'); }
    const st = await ipc.makeHandler('status', ap)({}, {}); t.ok('ipc: status returns a count and whether a dialog is open', st.ok === true && st.count === 1 && st.asking === false);
    t.ok('ipc: status rejects any property', (await ipc.makeHandler('status', ap)({}, { x: 1 })).code === 'BAD_REQUEST'); }
  { const leaky = { review: async () => ({ status: 'approved', file: 'C:\\\\secret\\\\x' }), status: () => ({ count: 0 }) }; const r = await ipc.makeHandler('review', leaky)({}, { spec: good() }); t.ok('ipc: a response that names a path (key or value) is replaced by BAD_RESPONSE', r.ok === false && r.code === 'BAD_RESPONSE'); }
  { const bad = { review: async () => ({ nonsense: true }), status: () => ({}) }; const r = await ipc.makeHandler('review', bad)({}, { spec: good() }); t.ok('ipc: a response that does not match its schema is replaced by BAD_RESPONSE', r.ok === false && r.code === 'BAD_RESPONSE'); }
  { const boom = { review: async () => { const e = new Error('boom C:\\\\Users\\\\x'); e.code = 'SOME_CODE'; throw e; }, status: () => ({ count: 0 }) }; const r = await ipc.makeHandler('review', boom)({}, { spec: good() }); t.ok('ipc: an exception becomes a coded error without leaking a path', r.ok === false && r.code === 'SOME_CODE' && !/Users/.test(JSON.stringify(r))); }

  // ---------------------------------------------------------------- the wiring ----------------------------------------------------------------
  { const pre = fs.readFileSync(path.join(APP, 'electron', 'preload.js'), 'utf8'); const blk = /androidSpec: \{[\s\S]*?\n  \},/.exec(pre);
    t.ok('preload: the bridge offers review(spec) and status() on the two channels only, with no approve or build call', !!blk && /invoke\('androidspec:review', \{ spec \}\)/.test(blk[0]) && /invoke\('androidspec:status', \{\}\)/.test(blk[0]) && !/approve|build|start|granted/i.test(blk[0]) && (blk[0].match(/invoke\(/g) || []).length === 2); }
  { const main = fs.readFileSync(path.join(APP, 'electron', 'main.js'), 'utf8'); const i = main.indexOf('createSpecApproval');
    t.ok('main: the approval is created with the native confirm and the audit trail, and its IPC is registered through the sender-guarded handle', i > 0 && /native-confirm'\)\.createNativeConfirm/.test(main.slice(i, i + 600)) && /spec-approval'\)\.ipc\.register\(\(channel, fn\) => ipcMain\.handle\(channel, fn\), androidSpec\)/.test(main)); }
  { const html = fs.readFileSync(path.join(APP, 'dist', 'index.html'), 'utf8'); const order = ['engine.androidspec.js', 'engine.androidspec.build.js', 'engine.androidspec.review.js', 'engine.contract.js'].map((f) => html.indexOf('<script src="' + f + '"></script>'));
    t.ok('page: the three spec scripts are loaded before the contract engine, in dependency order', order.every((x) => x > 0) && order[0] < order[1] && order[1] < order[2] && order[2] < order[3]); }
  t.ok('nothing built: the approval module has no build, Sandbox, emulator, network or process code', (() => { const src = fs.readFileSync(path.join(APP, 'electron', 'lib', 'android-build', 'spec-approval.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''); return !/child_process|spawn|exec|require\('(https?|net|dns)'\)|fetch\s*\(|sandbox|emulator|createBuilder/i.test(src); })());
};

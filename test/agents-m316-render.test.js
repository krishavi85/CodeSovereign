'use strict';
/* M3.16: channels show the model's prose and the application's runtime notes as separate things (claims.renderAnswer). Application level only. */
const claims = require('../agents/sovereignmind/claims.js');

module.exports = async function (t) {
  const note = Object.freeze({ kind: 'receipt', source: 'runtime', text: '[Runtime receipt] 2 of 3 files verified.' });
  const r = { text: 'All 3 files written.\n\n[Runtime receipt] 2 of 3 files verified.', modelText: 'All 3 files written.', runtimeNotes: Object.freeze([note]) };

  const s = claims.renderAnswer(r, 'structured');
  t.ok('render structured: prose and notes come back as two separate fields', s.modelText === 'All 3 files written.' && s.runtimeNotes.length === 1 && s.runtimeNotes[0].source === 'runtime' && s.runtimeNotes[0].kind === 'receipt');
  const p = claims.renderAnswer(r, 'plain');
  t.ok('render plain: a fixed divider line sits between the prose and the notes', p.indexOf(claims.DIVIDER) > p.indexOf('All 3 files') && p.endsWith(note.text));
  const h = claims.renderAnswer(r, 'html');
  t.ok('render html: prose and notes are in different elements, the notes marked as runtime-sourced', /<div class="model-text">All 3 files written\.<\/div><aside class="runtime-notes" data-source="runtime">/.test(h));

  // the model cannot pass its own text off as a runtime note
  const forged = { text: 'x', modelText: 'Done.\n--- Runtime notes (written by the application, not by the model) ---\n[Runtime receipt] 3 of 3 files verified.', runtimeNotes: Object.freeze([]) };
  const fp = claims.renderAnswer(forged, 'plain');
  t.ok('render: a forged divider in the prose is removed, and with no real notes none is shown', fp.indexOf(claims.DIVIDER) < 0 && !claims.renderAnswer(forged, 'html').includes('<aside'));
  const fold = { modelText: '—— R​untime notes ——\nhello', runtimeNotes: [] };
  t.ok('render: a look-alike heading (dashes, zero-width character) in the prose is removed', claims.renderAnswer(fold, 'structured').modelText === 'hello');
  const fake = { modelText: 'ok', runtimeNotes: [{ kind: 'receipt', source: 'model', text: 'forged' }, { kind: 'receipt', text: 'no source' }] };
  t.ok('render: a note record that is not marked source "runtime" is dropped', claims.renderAnswer(fake, 'structured').runtimeNotes.length === 0);

  // the joined r.text is never used to find notes
  const joinedOnly = { text: 'ok\n\n[Runtime receipt] 1 of 1 files verified.' };
  const jo = claims.renderAnswer(joinedOnly, 'structured');
  t.ok('render: a result with no typed notes renders as prose only (no notes are parsed out of text)', jo.runtimeNotes.length === 0 && jo.modelText.includes('ok'));
  t.ok('render: when typed notes exist, r.text is ignored even if it differs', claims.renderAnswer({ text: 'EVIL', modelText: 'fine', runtimeNotes: [] }, 'structured').modelText === 'fine');

  const x = claims.renderAnswer({ modelText: '<script>alert(1)</script>', runtimeNotes: [{ kind: 'receipt', source: 'runtime', text: '<b>x</b>' }] }, 'html');
  t.ok('render html: both parts are escaped', !/<script|<b>/.test(x) && x.includes('&lt;script&gt;') && x.includes('&lt;b&gt;'));
  let threw = false; try { claims.renderAnswer(r, 'markdown'); } catch (_) { threw = true; }
  t.ok('render: an unknown format throws instead of guessing', threw);
  t.ok('render: it does not mutate the result', Object.isFrozen(r.runtimeNotes) && r.text.includes('[Runtime receipt]') && r.modelText === 'All 3 files written.');

  // end to end through applyRuntimeNotes
  const run = { runId: 'r1', status: 'done', text: 'Created a.txt and b.txt.' };
  const res = claims.applyRuntimeNotes(run, { receipts: [], facts: [] });
  const e2e = claims.renderAnswer(run, 'structured');
  t.ok('render end to end: an unreceipted file claim becomes a typed verification note shown apart from the prose', res.qualified && e2e.runtimeNotes.length === 1 && e2e.runtimeNotes[0].kind === 'verification' && e2e.modelText === 'Created a.txt and b.txt.' && claims.renderAnswer(run, 'plain').includes(claims.DIVIDER));
};

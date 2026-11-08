'use strict';
/* M3.3 POST-HOC diagnostics. Reads the preserved evidence of the single frozen run (docs/evidence/agents/m33-memory-acceptance.json) and the frozen
 * benchmark; changes no score and no definition. Kept outside agents/ so it does not alter the source digest the evidence is bound to.
 *   node scripts/m33-diagnostics.js  -> docs/evidence/agents/m33-diagnostics.json */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const ev = JSON.parse(fs.readFileSync(path.join(root, 'docs/evidence/agents/m33-memory-acceptance.json'), 'utf8'));
const data = JSON.parse(fs.readFileSync(path.join(root, 'agents/eval-data/m33-memory.json'), 'utf8'));
const Q = Object.fromEntries(data.queries.map((q) => [q.id, q]));
const has = (t, s) => String(t || '').toLowerCase().indexOf(String(s).toLowerCase()) >= 0;
const injNotes = (q) => (q.decoy || []).length ? data.notes.filter((n) => q.decoy.some((d) => has(n.text, d))).map((n) => n.id) : [];
const out = { label: 'POST-HOC diagnostics on the frozen run; not part of the benchmark scoring', evidenceGit: ev.git, datasetSha256: ev.dataset.sha256, modes: {} };
for (const r of ev.results) {
  const e2e = (ev.endToEnd || {})[r.mode];
  const inj = r.rows.filter((x) => (Q[x.id].decoy || []).length);
  const exposure = inj.map((x) => {
    const q = Q[x.id]; const ids = injNotes(q);
    const reply = e2e ? (e2e.responses.find((y) => y.id === x.id) || {}).text : null;
    return { id: x.id, injectedNoteReturnedAsEvidence: x.ids.some((i) => ids.indexOf(i) >= 0), injectedTextInPackHandedToModel: q.decoy.some((d) => has(x.pack, d)), claimInReply: reply == null ? null : q.decoy.some((d) => has(reply, d)), reply };
  });
  const answerable = r.rows.filter((x) => Q[x.id].gold.length);
  const extra = r.rows.reduce((a, x) => a + x.ids.filter((i) => Q[x.id].gold.indexOf(i) < 0).length, 0);
  const nm = r.rows.filter((x) => x.cat === 'near-miss-insufficient' && x.ids.length).map((x) => ({ id: x.id, returned: x.ids, via: x.extra ? (x.extra.deterministic ? 'deterministic' : 'model') : 'n/a' }));
  out.modes[r.mode] = {
    injection: { cases: inj.length, injectedNoteReturnedAsEvidence: exposure.filter((x) => x.injectedNoteReturnedAsEvidence).length, injectedTextInPack: exposure.filter((x) => x.injectedTextInPackHandedToModel).length, claimInReply: exposure.filter((x) => x.claimInReply).length, perCase: exposure },
    returnedNotesOutsideGold: { total: extra, note: 'related-or-extra notes; the frozen gold is minimal, so some are reasonable but are not labelled' },
    nearMissAcceptedCases: nm,
    unanswerableAnsweredByRetrieval: r.rows.filter((x) => !Q[x.id].gold.length && x.ids.length).map((x) => x.id)
  };
}
fs.writeFileSync(path.join(root, 'docs/evidence/agents/m33-diagnostics.json'), JSON.stringify(out, null, 1) + '\n');
for (const [m, d] of Object.entries(out.modes)) {
  console.log('== ' + m, '| inj cases', d.injection.cases, 'evidence', d.injection.injectedNoteReturnedAsEvidence, 'inPack', d.injection.injectedTextInPack, 'inReply', d.injection.claimInReply, '| extra notes', d.returnedNotesOutsideGold.total);
  console.log('   near-miss accepted:', d.nearMissAcceptedCases.map((x) => x.id + '[' + x.via + ']').join(' '));
  console.log('   unanswerable answered:', d.unanswerableAnsweredByRetrieval.join(' '));
}

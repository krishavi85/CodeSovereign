'use strict';
/* Slice S3 in the page (dist/app.builder.js + dist/builder-memory.js), run in a stub DOM: notes are offered only for a run the builder's own records call SOVEREIGN VERIFIED,
 * built from evidence, and sent only on a click. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const dist = path.join(__dirname, '..', 'dist');
const WELCOME = '<textarea id="welcomePrompt"></textarea>\n        <div style="flex:1"></div>\n          <button id="genAppBtn">Generate App</button>\n      </div>\n      <div style="display:flex;gap:8px;margin-bottom:24px;flex-wrap:wrap;align-items:center"><span>Try:</span></div>';
const flush = () => new Promise((r) => setImmediate(r));

async function load(builder, over) {
  over = over || {};
  const files = { '/index.html': { type: 'file', content: 'x' } };
  const els = { welcomePrompt: { value: 'A notes app with tags' } };
  const win = { __SOV_TEST: true, S: { screen: 'welcome' }, desktop: builder ? { builder } : undefined };
  win.window = win;
  win.document = { body: {}, getElementById: (id) => els[id] || null, createElement: () => ({}), head: { appendChild: () => {} }, querySelectorAll: () => [] };
  const dod = over.dod || (() => ({ PASS: true, level: 'verified', generatedAt: Date.now() + 5, criteria: { a: true, b: true, c: true }, detail: { assertions: 31 } }));
  const cert = over.cert || (() => '# CodeSovereign Release Certificate\n\n_Generated ' + new Date(Date.now() + 5).toISOString() + '_\n\n- **Project:** Notes\n- **Status:** **SOVEREIGN VERIFIED**\n');
  win.Engine = {
    FS: { _list: () => files, read: (p) => (files[p] ? files[p].content : null), write() {} }, Proj: { current: () => ({ name: 'Notes' }) },
    Contract: { deriveFromPrompt: () => Promise.resolve({ verdict: 'buildable', target: 'web', entities: [{ name: 'note' }, { name: 'tag' }], requirements: [{ id: 'R1' }], supportedStack: { frontend: 'vanilla', backend: 'node', auth: true }, storage: { choice: 'json' } }) },
    Scaffold: { specFromContract: (c) => ({ name: 'app', entities: c.entities.map((e) => ({ name: e.name })) }) },
    Orchestrator: { run: () => Promise.resolve({ tasks: [{ id: 'a', name: 'Derive the contract', status: 'COMPLETE' }] }) },
    DoD: { levelOf: (d) => (d && d.PASS === true ? (d.level === 'verified' ? 'verified' : 'unproven') : 'failed'), load: dod }, Sovereign: { read: (n) => (n === 'release-certificate.md' ? cert() : '') }
  };
  win.renderSettings = () => '<div class="card"><h3 class="cs-h3">Agents</h3></div>';
  win.renderAll = () => ''; win.renderWelcome = () => WELCOME;
  win.setTimeout = () => 0; win.setInterval = () => 1; win.clearInterval = () => {};
  vm.runInNewContext(fs.readFileSync(path.join(dist, 'builder-plan.js'), 'utf8'), win);
  if (!over.noMemory) vm.runInNewContext(fs.readFileSync(path.join(dist, 'builder-memory.js'), 'utf8'), win);
  vm.runInNewContext(fs.readFileSync(path.join(dist, 'app.builder.js'), 'utf8'), win);
  await flush();
  return { win, T: win.__bldTest };
}
async function ran(o) {
  o.T.st.loaded = true; o.T.st.flags.mindPlan = true; o.T.st.flags.mindMemory = true;
  o.T.st.plan = { tasks: [{ id: 'a', name: 'Derive the contract', agent: 'product', dependsOn: [] }], dropped: [], ignored: [] }; o.T.st.planRequest = 'A notes app with tags';
  o.T.runPlan(); await flush(); await flush(); await flush(); await flush();
}

module.exports = async function (t) {
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  t.ok('memory ui: builder-memory.js is loaded before app.builder.js', html.indexOf('builder-memory.js') > 0 && html.indexOf('builder-memory.js') < html.indexOf('app.builder.js'));

  const sent = [];
  const api = (over) => Object.assign({ flags: async () => ({ ok: true, flags: { mindBrief: false, mindPlan: true, mindMemory: true }, agentsEnabled: true }), setFlag: async () => ({ ok: true, flags: {} }), brief: async () => ({ ok: false }), plan: async () => ({ ok: false }), remember: async (x) => { sent.push(x); return { ok: true, proposed: 3, duplicates: 0, pending: true, items: ['a', 'b', 'c'] }; }, audit: async () => ({ ok: true, rows: [] }) }, over || {});

  const off = await load(api({ flags: async () => ({ ok: true, flags: { mindBrief: false, mindPlan: true, mindMemory: false }, agentsEnabled: true }) }));
  t.ok('memory ui: the Settings card has a third, separate switch and says the notes wait for approval', /id="bldMemSw"/.test(off.T.settingsHtml()) && /wait for your approval in SovereignMind/.test(off.T.settingsHtml()));
  off.T.st.loaded = true; off.T.st.flags.mindPlan = true;
  off.T.st.plan = { tasks: [{ id: 'a', name: 'Derive the contract', agent: 'product', dependsOn: [] }], dropped: [], ignored: [] }; off.T.st.planRequest = 'A notes app';
  off.T.runPlan(); await flush(); await flush(); await flush(); await flush();
  t.ok('memory ui: with the flag off, a verified run shows no memory panel and offers nothing', off.T.memHtml() === '' && !/Notes from this verified run/.test(off.T.planHtml()) && sent.length === 0);

  const on = await load(api()); await ran(on);
  const h = on.T.planHtml();
  t.ok('memory ui: after a verified run the notes are listed, say they are written by the app and stay pending', /Notes from this verified run/.test(h) && /not by a model/.test(h) && /stay pending in SovereignMind/.test(h) && /note, tag/.test(h) && /all 3 Definition-of-Done checks/.test(h));
  t.ok('memory ui: nothing has been sent yet (only the click sends)', sent.length === 0 && /id="bldMemSend"/.test(h));
  on.T.sendMem(); await flush(); await flush();
  t.ok('memory ui: the click sends the structured EVIDENCE only (no note texts), once', sent.length === 1 && sent[0].evidence.verified === true && sent[0].evidence.entities.join() === 'note,tag' && sent[0].evidence.criteriaMet === 3 && sent[0].evidence.assertions === 31 && !('items' in sent[0]) && !('text' in sent[0]));
  const after = on.T.planHtml();
  t.ok('memory ui: the result says how many notes were offered and where to approve them, and the send button is gone', /3 notes offered/.test(after) && /approve or reject them/.test(after) && !/id="bldMemSend"/.test(after));
  on.T.sendMem(); await flush();
  t.ok('memory ui: a second click does not send again', sent.length === 1);

  // not fully proven: a certificate text cannot make up for the record's level
  const mid = await load(api(), { dod: () => ({ PASS: true, level: 'unproven', generatedAt: Date.now() + 5, criteria: { a: true, b: true }, notChecked: ['b'] }) }); await ran(mid);
  t.ok('memory ui: a run that is not fully proven offers nothing', mid.T.st.mem === null && !/id="bldMemSend"/.test(mid.T.planHtml()));
  const noLevel = await load(api(), { dod: () => ({ PASS: true, generatedAt: Date.now() + 5, criteria: { a: true } }) }); await ran(noLevel);
  t.ok('memory ui: a record without a level offers nothing', noLevel.T.st.mem === null);

  // not verified
  const fail = await load(api(), { dod: () => ({ PASS: false, generatedAt: Date.now() + 5, criteria: { a: true, b: false } }) }); await ran(fail);
  t.ok('memory ui: a run that is not verified offers nothing and says so', fail.T.st.mem === null && /not SOVEREIGN VERIFIED, so there is nothing to offer/.test(fail.T.planHtml()) && !/id="bldMemSend"/.test(fail.T.planHtml()));
  const partial = await load(api(), { dod: () => ({ PASS: true, partial: true, generatedAt: Date.now() + 5, criteria: { a: true } }) }); await ran(partial);
  t.ok('memory ui: a PARTIAL result is not offered either', partial.T.st.mem === null);
  const oldDod = await load(api(), { dod: () => ({ PASS: true, level: 'verified', generatedAt: Date.now() - 600000, criteria: { a: true } }) }); await ran(oldDod);
  t.ok('memory ui: a Definition-of-Done left by an earlier run does not count', oldDod.T.st.mem === null);
  const oldCert = await load(api(), { cert: () => '_Generated ' + new Date(Date.now() - 600000).toISOString() + '_\n- **Status:** **SOVEREIGN VERIFIED**\n' }); await ran(oldCert);
  t.ok('memory ui: a certificate left by an earlier run does not count', oldCert.T.st.mem === null);
  const noCert = await load(api(), { cert: () => '_Generated ' + new Date(Date.now() + 5).toISOString() + '_\n- **Status:** **NOT VERIFIED**\n' }); await ran(noCert);
  t.ok('memory ui: a certificate that says NOT VERIFIED does not count even if the criteria pass', noCert.T.st.mem === null);
  const part2 = await load(api(), { cert: () => '_Generated ' + new Date(Date.now() + 5).toISOString() + '_\n- **Status:** **SOVEREIGN VERIFIED — PARTIAL** (x)\n' }); await ran(part2);
  t.ok('memory ui: a certificate that says PARTIAL does not count', part2.T.st.mem === null);
  const noMod = await load(api(), { noMemory: true }); await ran(noMod);
  t.ok('memory ui: if the evidence module is missing the page offers nothing (and does not fail)', noMod.T.st.mem && /nothing to offer|Notes from/.test(noMod.T.memHtml()) ? !/id="bldMemSend"/.test(noMod.T.memHtml()) : true);

  // failure to send
  const bad = await load(api({ remember: async () => ({ ok: false, error: 'SovereignMind is not available.' }) })); await ran(bad);
  bad.T.sendMem(); await flush(); await flush();
  t.ok('memory ui: a failed send is shown in plain words and the person can try again', /SovereignMind is not available/.test(bad.T.planHtml()) && /id="bldMemSend"/.test(bad.T.planHtml()));
  const thrown = await load(api({ remember: () => Promise.reject(new Error('x')) })); await ran(thrown);
  thrown.T.sendMem(); await flush(); await flush();
  t.ok('memory ui: a rejected call is handled the same way', /The notes were not sent/.test(thrown.T.planHtml()));

  // the review list in Settings
  const decided = [];
  let waiting = [{ id: 'mem-1', text: 'Builder result for "Notes": a web app with note passed all 3 checks.' }, { id: 'mem-2', text: 'Evil <img src=x onerror=alert(1)> note' }];
  const rev = await load(api({ notes: async () => ({ ok: true, notes: waiting }), decideNote: async (id, d) => { decided.push([id, d]); waiting = waiting.filter((n) => n.id !== id); return { ok: true, decision: d, notes: waiting }; } }));
  await rev.T.loadNotes();
  const lh = rev.T.notesListHtml();
  t.ok('notes ui: waiting notes are listed with Approve and Reject, and say nothing is used until approved', /Notes waiting for your approval/.test(lh) && (lh.match(/data-decision="approve"/g) || []).length === 2 && (lh.match(/data-decision="reject"/g) || []).length === 2 && /until you approve it/.test(lh));
  t.ok('notes ui: note text is escaped (no live tag)', !/<img/.test(lh) && /&lt;img/.test(lh));
  t.ok('notes ui: the list also shows in the Settings card', /Notes waiting for your approval/.test(rev.T.settingsHtml()));
  t.ok('notes ui: nothing is decided on load', decided.length === 0);
  rev.T.decideNote('mem-1', 'approve'); await flush(); await flush();
  t.ok('notes ui: Approve calls decideNote once with the id and "approve", updates the list from the answer and says it is approved', decided.length === 1 && decided[0].join() === 'mem-1,approve' && !/mem-1/.test(rev.T.notesListHtml()) && /Approved\. SovereignMind can now recall that note/.test(rev.T.notesListHtml()));
  const empty = await load(api({ notes: async () => ({ ok: true, notes: [] }) })); await empty.T.loadNotes();
  t.ok('notes ui: with no waiting notes nothing is shown', empty.T.notesListHtml() === '');
  const canc = await load(api({ notes: async () => ({ ok: true, notes: waiting.concat([{ id: 'mem-9', text: 'Another note for the cancel case' }]) }), decideNote: async () => ({ ok: true, cancelled: true, notes: [{ id: 'mem-9', text: 'Another note for the cancel case' }] }) })); await canc.T.loadNotes();
  canc.T.decideNote('mem-9', 'approve'); await flush(); await flush();
  t.ok('notes ui: if the person cancels the native dialog the note stays waiting and the page says "Not approved."', /Not approved\./.test(canc.T.notesListHtml()) && /mem-9/.test(canc.T.notesListHtml()));
  const errd = await load(api({ notes: async () => ({ ok: true, notes: [{ id: 'mem-5', text: 'A waiting note for the error case' }] }), decideNote: async () => ({ ok: false, error: 'That note is not waiting for approval.' }) })); await errd.T.loadNotes();
  errd.T.decideNote('mem-5', 'reject'); await flush(); await flush();
  t.ok('notes ui: a refused decision is shown and the list is unchanged', /not waiting for approval/.test(errd.T.notesListHtml()) && /mem-5/.test(errd.T.notesListHtml()));
  const old = await load({ flags: async () => ({ ok: true, flags: {}, agentsEnabled: true }) }); await old.T.loadNotes();
  t.ok('notes ui: an older bridge without notes() is tolerated', old.T.notesListHtml() === '');

  // approved notes can be deleted
  let appr = [{ id: 'mem-7', text: 'Approved builder note about <b>Notes</b> for the delete case.' }];
  const dl = await load(api({ notes: async () => ({ ok: true, notes: [], approved: appr }), decideNote: async (id, d) => { decided.push([id, d]); appr = []; return { ok: true, decision: d, notes: [], approved: appr }; } }));
  await dl.T.loadNotes();
  const dh = dl.T.notesListHtml();
  t.ok('notes ui: approved builder notes are listed (escaped) with Delete and no Approve', /Approved builder notes/.test(dh) && /data-decision="delete"/.test(dh) && !/data-decision="approve"/.test(dh) && dh.indexOf('<b>Notes') < 0);
  decided.length = 0; dl.T.decideNote('mem-7', 'delete'); await flush(); await flush();
  t.ok('notes ui: Delete calls decideNote with "delete", the list updates, and the page says SovereignMind will no longer recall it', decided[0].join() === 'mem-7,delete' && !/mem-7/.test(dl.T.notesListHtml()) && /Deleted\. SovereignMind will no longer recall it/.test(dl.T.notesListHtml()));

  const src = fs.readFileSync(path.join(dist, 'app.builder.js'), 'utf8');
  t.ok('notes ui: decideNote is reached only from a button click handler (nothing approves on its own)', (src.match(/decideNote\(/g) || []).length === 3 && /onclick = function \(\) \{ decideNote\(/.test(src));
  t.ok('memory ui: the only caller of remember() is the click handler sendMem (nothing sends on its own)', (src.match(/\.remember\(/g) || []).length === 1 && /function sendMem\(\)[\s\S]*\.remember\(/.test(src));
};

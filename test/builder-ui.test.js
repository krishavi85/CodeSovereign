'use strict';
/* The renderer side of the builder integration (dist/app.builder.js): the real file is run in a stub DOM. Not a browser test; the real app is exercised by the acceptance run. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const dist = path.join(__dirname, '..', 'dist');
const WELCOME = '<textarea id="welcomePrompt"></textarea>\n        <div style="flex:1"></div>\n          <button id="genAppBtn">Generate App</button>\n      </div>\n      <div style="display:flex;gap:8px;margin-bottom:24px;flex-wrap:wrap;align-items:center"><span>Try:</span></div>';
const flush = () => new Promise((r) => setImmediate(r));

async function load(builder) {
  const writes = [];
  const files = { '/index.html': { type: 'file', content: '<p>hi</p>' }, '/src': { type: 'dir' }, '/src/app.js': { type: 'file', content: 'x' }, '/package.json': { type: 'file', content: JSON.stringify({ dependencies: { express: '1' }, devDependencies: { vitest: '1' } }) }, '/README.md': { type: 'file', content: '# Demo' } };
  const els = { welcomePrompt: { value: 'Build a notes app' } };
  const win = { __SOV_TEST: true, S: { screen: 'welcome' }, desktop: builder ? { builder } : undefined };
  win.window = win;
  win.document = { body: {}, getElementById: (id) => els[id] || null, createElement: () => ({}), head: { appendChild: () => {} }, querySelectorAll: () => [] };
  win.Engine = { FS: { _list: () => files, read: (p) => (files[p] ? files[p].content : null), write: (p, c) => { writes.push([p, c]); } }, Proj: { current: () => ({ name: 'Notes' }) } };
  win.renderSettings = () => '<div class="card"><h3 class="cs-h3">Agents</h3></div>';
  win.renderAll = () => '';
  win.renderWelcome = () => WELCOME;
  win.setTimeout = () => 0; let ticks = 0; win.setInterval = () => ++ticks; win.clearInterval = () => {};
  vm.runInNewContext(fs.readFileSync(path.join(dist, 'app.builder.js'), 'utf8'), win);
  await flush();
  return { win, writes, els, T: win.__bldTest };
}

module.exports = async function (t) {
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(dist, 'app.js'), 'utf8');
  const set = fs.readFileSync(path.join(dist, 'app.settings.js'), 'utf8');
  const src = fs.readFileSync(path.join(dist, 'app.builder.js'), 'utf8');

  t.ok('builder ui: the script loads after app.js, app.settings.js and app.sovereign.js, and the card is mapped to the Agents section', html.indexOf('app.builder.js') > html.indexOf('app.sovereign.js') && /'builder integration': 'agents'/.test(set));
  t.ok('builder ui: the Welcome anchors the module injects at still exist in app.js (textarea, Generate button, "Try" row)', /<div style="flex:1"><\/div>\s*<button id="genAppBtn"/.test(app) && app.includes('<div style="display:flex;gap:8px;margin-bottom:24px;flex-wrap:wrap;align-items:center">') && app.includes('id="welcomePrompt"'));
  t.ok('builder ui: the page never stores or flips a flag itself: the only write path is the main-process bridge', !/localStorage|sessionStorage|store\.set|\.token|authorization/i.test(src));

  // flag off: nothing changes
  const calls = [];
  const api = { flags: async () => ({ ok: true, flags: { mindBrief: false }, agentsEnabled: true }), setFlag: async (f, on) => { calls.push(['setFlag', f, on]); return { ok: true, flags: { mindBrief: on } }; }, brief: async (x) => { calls.push(['brief', x]); return { ok: true, advice: { structured: true, questions: ['Who is it for? <img src=x onerror=alert(1)>'], risks: ['Scope'], remembered: [], outline: ['Plan'], text: '' } }; }, audit: async () => ({ ok: true, rows: [] }) };
  const off = await load(api);
  t.ok('builder ui: with the flag off the Welcome page is byte-identical to the original and no brief is requested', off.win.renderWelcome() === WELCOME && off.T.notesHtml() === '' && calls.filter((c) => c[0] === 'brief').length === 0);
  t.ok('builder ui: the Settings card is added in front of the Agents card, the switch is unchecked and says what is sent', /Builder integration \(experimental\)[\s\S]*Agents<\/h3>/.test(off.win.renderSettings()) && !/id="bldBrief" checked/.test(off.T.settingsHtml()) && /never the text/.test(off.T.settingsHtml()) && /read-only channel/.test(off.T.settingsHtml()));
  const noBridge = await load(undefined);
  t.ok('builder ui: without the desktop bridge (browser preview) nothing is added', noBridge.win.renderWelcome() === WELCOME && noBridge.T.settingsHtml() === '');

  // flag on
  const on = await load(api); on.T.st.flags.mindBrief = true; on.T.st.agentsEnabled = true; on.T.st.loaded = true;
  const w = on.win.renderWelcome();
  t.ok('builder ui: with the flag on, a "Planner brief" button sits before Generate and an empty notes panel before the "Try" row', w.indexOf('id="bldBriefBtn"') > 0 && w.indexOf('id="bldBriefBtn"') < w.indexOf('id="genAppBtn"') && w.indexOf('id="bldNotes"') > w.indexOf('genAppBtn') && w.indexOf('id="bldNotes"') < w.indexOf('Try:'));
  on.els.welcomePrompt.value = '   ';
  on.T.run(); await flush();
  t.ok('builder ui: an empty prompt asks for a description and sends nothing', /Describe the app first/.test(on.T.notesHtml()) && calls.filter((c) => c[0] === 'brief').length === 0);
  on.els.welcomePrompt.value = 'Build a notes app';
  on.T.run();
  t.ok('builder ui: while waiting there is a visible timer and a Skip button', /Asking SovereignMind/.test(on.T.notesHtml()) && /id="bldSkip"/.test(on.T.notesHtml()));
  await flush();
  const sent = calls.find((c) => c[0] === 'brief')[1];
  t.ok('builder ui: the page sends a project summary: name, request, file names without a leading slash (no directories), dependency names, README', sent.project === 'Notes' && sent.request === 'Build a notes app' && sent.context.files.join() === 'README.md,index.html,package.json,src/app.js' && sent.context.deps.join() === 'express,vitest' && sent.context.readme === '# Demo');
  const nh = on.T.notesHtml();
  t.ok('builder ui: the reply is labelled "Planner notes (model-generated)" with a not-authoritative note, and its HTML is escaped', /Planner notes \(model-generated\)/.test(nh) && /does not change the plan or the checks/.test(nh) && !/<img/.test(nh) && nh.includes('&lt;img src=x'));
  t.ok('builder ui: nothing is written to the project until "Keep notes" is clicked', on.writes.length === 0);
  on.T.keep();
  t.ok('builder ui: "Keep notes" saves one plain markdown file under .sovereign/ and nothing else', on.writes.length === 1 && on.writes[0][0] === '/.sovereign/planner-notes.md' && /^# Planner notes \(model-generated\)/.test(on.writes[0][1]) && /- Scope/.test(on.writes[0][1]) && /Saved to \.sovereign\/planner-notes\.md/.test(on.T.notesHtml()));

  // failure never blocks
  const failing = await load(Object.assign({}, api, { brief: async () => ({ ok: false, error: 'The planner is not available.' }) })); failing.T.st.flags.mindBrief = true; failing.T.st.loaded = true;
  failing.T.run(); await flush();
  t.ok('builder ui: when the planner fails the page says generating works as usual, and shows no notes', /Generating works as usual/.test(failing.T.notesHtml()) && !/Planner notes \(model-generated\)/.test(failing.T.notesHtml()));
  const rejecting = await load(Object.assign({}, api, { brief: async () => { throw new Error('ipc'); } })); rejecting.T.st.flags.mindBrief = true; rejecting.T.st.loaded = true;
  rejecting.T.run(); await flush(); await flush();
  t.ok('builder ui: a rejected call is handled too', /Generating works as usual/.test(rejecting.T.notesHtml()));
  const unstructured = await load(Object.assign({}, api, { brief: async () => ({ ok: true, advice: { structured: false, questions: [], risks: [], remembered: [], outline: [], text: '<script>1</script> just prose' } }) })); unstructured.T.st.flags.mindBrief = true; unstructured.T.st.loaded = true;
  unstructured.T.run(); await flush();
  t.ok('builder ui: unstructured advice is shown as escaped text', unstructured.T.notesHtml().includes('&lt;script&gt;1&lt;/script&gt; just prose') && !/<script/.test(unstructured.T.notesHtml()));
  const skipped = await load(Object.assign({}, api, { brief: () => new Promise((r) => setTimeout(() => r({ ok: true, advice: { structured: true, questions: ['late'], risks: [], remembered: [], outline: [], text: '' } }), 30)) })); skipped.T.st.flags.mindBrief = true; skipped.T.st.loaded = true;
  skipped.T.run(); skipped.T.st.busy = ''; skipped.T.st.brief = null; skipped.T.st.error = '';
  await new Promise((r) => setTimeout(r, 80));
  t.ok('builder ui: a reply that arrives after Skip is ignored', !/late/.test(skipped.T.notesHtml()));
  const dis = await load(api); dis.T.st.agentsEnabled = false; dis.T.st.loaded = true;
  t.ok('builder ui: the switch is disabled (with a reason) while the Sovereign agents are off', /id="bldBrief"[^>]*disabled/.test(dis.T.settingsHtml()) && /Turn on the Sovereign agents above first/.test(dis.T.settingsHtml()));
};

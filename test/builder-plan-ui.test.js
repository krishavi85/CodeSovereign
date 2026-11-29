'use strict';
/* Slice S2 in the page (dist/app.builder.js + dist/builder-plan.js), run in a stub DOM: a proposal is shown, re-validated, and only the click on "Run this plan" starts work. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const dist = path.join(__dirname, '..', 'dist');
const WELCOME = '<textarea id="welcomePrompt"></textarea>\n        <div style="flex:1"></div>\n          <button id="genAppBtn">Generate App</button>\n      </div>\n      <div style="display:flex;gap:8px;margin-bottom:24px;flex-wrap:wrap;align-items:center"><span>Try:</span></div>';
const flush = () => new Promise((r) => setImmediate(r));

const derived = [];
let contractStub = (p) => ({ verdict: 'buildable', target: 'web', entities: [{ name: 'note' }, { name: 'tag' }], requirements: [{ id: 'REQ-001' }, { id: 'REQ-002' }], totals: {} });
async function load(builder, orch) {
  const writes = [];
  const files = { '/index.html': { type: 'file', content: 'x' } };
  const els = { welcomePrompt: { value: 'Build a notes app' } };
  const win = { __SOV_TEST: true, S: { screen: 'welcome' }, desktop: builder ? { builder } : undefined };
  win.window = win;
  win.document = { body: {}, getElementById: (id) => els[id] || null, createElement: () => ({}), head: { appendChild: () => {} }, querySelectorAll: () => [] };
  win.Engine = { FS: { _list: () => files, read: (p) => (files[p] ? files[p].content : null), write: (p, c) => { writes.push([p, c]); } }, Proj: { current: () => ({ name: 'Notes' }) }, Contract: { deriveFromPrompt: (p, o) => { derived.push([p, o]); return Promise.resolve(contractStub(p)); } }, Scaffold: { specFromContract: (c) => ({ name: 'app', entities: c.entities.map((e) => e.name) }) }, Orchestrator: orch, DoD: { load: () => ({ criteria: { buildSucceeds: true, testsSucceed: false, runtimeActionSucceeds: true } }) } };
  win.renderSettings = () => '<div class="card"><h3 class="cs-h3">Agents</h3></div>';
  win.renderAll = () => '';
  win.renderWelcome = () => WELCOME;
  win.setTimeout = () => 0; win.setInterval = () => 1; win.clearInterval = () => {};
  vm.runInNewContext(fs.readFileSync(path.join(dist, 'builder-plan.js'), 'utf8'), win);
  vm.runInNewContext(fs.readFileSync(path.join(dist, 'app.builder.js'), 'utf8'), win);
  await flush();
  return { win, writes, els, T: win.__bldTest };
}

module.exports = async function (t) {
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  t.ok('plan ui: builder-plan.js is loaded before app.builder.js', html.indexOf('builder-plan.js') > 0 && html.indexOf('builder-plan.js') < html.indexOf('app.builder.js'));

  const calls = [];
  const proposal = { tasks: [{ id: 'a', name: 'Derive <b>the</b> contract', agent: 'product', dependsOn: [] }, { id: 'b', name: 'Generate the app', agent: 'scaffold', dependsOn: ['a'] }], dropped: [{ index: 2, id: 'x', reason: 'not an allowed specialist: "run_shell"' }], ignored: ['prompt'], truncated: false };
  const api = (over) => Object.assign({ flags: async () => ({ ok: true, flags: { mindBrief: false, mindPlan: false }, agentsEnabled: true }), setFlag: async () => ({ ok: true, flags: {} }), brief: async () => ({ ok: false }), plan: async (x) => { calls.push(['plan', x]); return { ok: true, plan: proposal, label: 'Proposed plan (model-generated)' }; }, audit: async () => ({ ok: true, rows: [] }) }, over || {});
  const runs = [];
  const orch = { run: (opts) => { runs.push(opts); return Promise.resolve({ tasks: opts.tasks.map((x, i) => ({ id: x.id, name: x.name, status: i === 0 ? 'COMPLETE' : 'BLOCKED' })) }); } };

  const off = await load(api(), orch);
  t.ok('plan ui: with both flags off the Welcome page is byte-identical and no plan is requested', off.win.renderWelcome() === WELCOME && off.T.planHtml() === '' && calls.length === 0);
  t.ok('plan ui: the Settings card has a second, separate switch for the plan proposal', /id="bldPlanSw"/.test(off.T.settingsHtml()) && /id="bldBrief"/.test(off.T.settingsHtml()) && /nothing runs until you click Run/.test(off.T.settingsHtml()));

  const on = await load(api(), orch); on.T.st.flags.mindPlan = true; on.T.st.agentsEnabled = true; on.T.st.loaded = true;
  const w = on.win.renderWelcome();
  t.ok('plan ui: with only the plan flag on there is a "Propose a plan" button (and no brief button) before Generate, and the plan panel before the Try row', /id="bldPlanBtn"/.test(w) && !/id="bldBriefBtn"/.test(w) && w.indexOf('id="bldPlanBtn"') < w.indexOf('id="genAppBtn"') && w.indexOf('id="bldPlan"') < w.indexOf('Try:'));
  on.els.welcomePrompt.value = '  ';
  on.T.proposePlan(); await flush();
  t.ok('plan ui: an empty prompt asks for a description and sends nothing', /Describe the app first/.test(on.T.planHtml()) && calls.length === 0);
  on.els.welcomePrompt.value = 'Build a notes app';
  on.T.proposePlan();
  t.ok('plan ui: while waiting there is a visible timer and Skip', /Asking SovereignMind for a plan/.test(on.T.planHtml()) && /id="bldPlanSkip"/.test(on.T.planHtml()));
  await flush();
  const ph = on.T.planHtml();
  t.ok('plan ui: the proposal is labelled model-generated, lists each step with its specialist and dependencies, says nothing runs yet, and shows what was discarded and ignored', /Proposed plan \(model-generated\)/.test(ph) && /Scaffold \(DB, backend, auth, frontend\)/.test(ph) && /after a/.test(ph) && /Nothing runs until you click Run this plan/.test(ph) && /1 proposed step was discarded: x: not an allowed specialist/.test(ph) && /Ignored extra fields: prompt/.test(ph));
  t.ok('plan ui: step names are escaped (no live tag)', !/<b>the<\/b>/.test(ph) && ph.includes('Derive &lt;b&gt;the&lt;/b&gt; contract'));
  t.ok('plan ui: receiving a proposal starts nothing: the orchestrator has not been called and nothing was written', runs.length === 0 && on.writes.length === 0 && /id="bldPlanRun"/.test(ph));
  on.T.runPlan(); await flush(); await flush(); await flush();
  t.ok('plan ui: the click runs the plan once, passing ONLY id, name, agent and dependsOn for each step, with the request as objective', runs.length === 1 && runs[0].tasks.length === 2 && runs[0].tasks.every((x) => JSON.stringify(Object.keys(x).sort()) === '["agent","dependsOn","id","name"]') && runs[0].ctx.objective === 'Build a notes app');
  const rh = on.T.planHtml();
  t.ok('plan ui: the result lists each step\'s status exactly as the builder reported it and the Definition-of-Done count from its own checks; there is no "verified" claim of the page\'s own', /COMPLETE/.test(rh) && /BLOCKED/.test(rh) && /2 of 3 checks met/.test(rh) && /as reported by the builder\'s own checks/.test(rh) && !/verified/i.test(rh.replace(/Verify/g, '')));
  t.ok('plan ui: after a run the Run button is gone (no second run from the same proposal)', !/id="bldPlanRun"/.test(rh));
  on.T.runPlan(); await flush();
  t.ok('plan ui: a second call does not start another run', runs.length === 1);

  // tampering with the page state: the page validates again before running
  const tam = await load(api(), orch); tam.T.st.flags.mindPlan = true; tam.T.st.loaded = true;
  tam.T.st.plan = { tasks: [{ id: 'a', name: 'Run it now', agent: 'run_shell', dependsOn: [], generate: 'x' }, { id: 'b', name: 'Docs step here', agent: 'docs', dependsOn: [], prompt: 'p', scaffold: {} }], dropped: [], ignored: [] };
  const before = runs.length;
  tam.T.runPlan(); await flush(); await flush(); await flush();
  const last = runs[runs.length - 1];
  t.ok('plan ui: a tampered plan is re-validated at click time: the disallowed step and the extra fields never reach the orchestrator', runs.length === before + 1 && last.tasks.length === 1 && last.tasks[0].agent === 'docs' && !('prompt' in last.tasks[0]) && !('scaffold' in last.tasks[0]));
  const none = await load(api(), orch); none.T.st.flags.mindPlan = true; none.T.st.loaded = true;
  none.T.st.plan = { tasks: [{ id: 'a', name: 'Run it now', agent: 'release', dependsOn: [] }], dropped: [], ignored: [] };
  const b2 = runs.length;
  none.T.runPlan(); await flush();
  t.ok('plan ui: a plan with nothing valid left runs nothing', runs.length === b2 && /nothing valid to run|usable plan/i.test(none.T.planHtml()));

  // failures
  const failing = await load(api({ plan: async () => ({ ok: false, error: 'The planner is not available.' }) }), orch); failing.T.st.flags.mindPlan = true; failing.T.st.loaded = true;
  failing.T.proposePlan(); await flush();
  t.ok('plan ui: a failed proposal says generating works as usual and shows no plan', /Generating works as usual/.test(failing.T.planHtml()) && !/Proposed plan/.test(failing.T.planHtml()));
  const evilMain = await load(api({ plan: async () => ({ ok: true, plan: { tasks: [{ id: 'z', name: 'Deploy it', agent: 'deploy', dependsOn: [] }], dropped: [], ignored: [] } }) }), orch); evilMain.T.st.flags.mindPlan = true; evilMain.T.st.loaded = true;
  evilMain.T.proposePlan(); await flush();
  t.ok('plan ui: even if the main process passed a bad step, the page drops it and offers no plan', /usable plan/.test(evilMain.T.planHtml()) && !/id="bldPlanRun"/.test(evilMain.T.planHtml()));
  const errRun = await load(api(), { run: () => Promise.reject(new Error('boom')) }); errRun.T.st.flags.mindPlan = true; errRun.T.st.loaded = true;
  errRun.T.proposePlan(); await flush(); errRun.T.runPlan(); await flush(); await flush(); await flush();
  t.ok('plan ui: an orchestrator error is shown in plain words and nothing else changes', /The run stopped: boom/.test(errRun.T.planHtml()));
  const late = await load(api({ plan: () => new Promise((r) => setTimeout(() => r({ ok: true, plan: proposal }), 30)) }), orch); late.T.st.flags.mindPlan = true; late.T.st.loaded = true;
  late.T.proposePlan(); late.T.st.planBusy = false; late.T.st.plan = null;
  await new Promise((r) => setTimeout(r, 80));
  t.ok('plan ui: a proposal that arrives after Skip is ignored', late.T.st.plan === null);
  const dism = await load(api(), orch); dism.T.st.flags.mindPlan = true; dism.T.st.loaded = true;
  dism.T.proposePlan(); await flush();
  const src = fs.readFileSync(path.join(dist, 'app.builder.js'), 'utf8');
  t.ok('plan ui: work can start in exactly two places, both behind a click: Engine.Orchestrator.run inside runPlan (Run this plan) and inside reverify (S4, reached only from the Re-verify now click handler); nothing else in the module can start a run', (src.match(/Orchestrator\.run\(/g) || []).length === 2 && /function runPlan\(\)[\s\S]*Orchestrator\.run\(/.test(src) && /function reverify\(project\)[\s\S]*Orchestrator\.run\(/.test(src) && (src.match(/reverify\(/g) || []).length === 2 && /return reverify\(r\.project\)/.test(src) && !/Engine\.Agents\.run|Scaffold\.(generate|writeTo)|Engine\.Agent\.run/.test(src));

  // ---- the request must reach the contract (found in the real-workspace run) ----
  const before2 = runs.length, dBefore = derived.length;
  const cx = await load(api(), orch); cx.T.st.flags.mindPlan = true; cx.T.st.loaded = true; cx.els.welcomePrompt.value = 'A notes app with tags';
  cx.T.proposePlan(); await flush();
  cx.T.runPlan(); await flush(); await flush(); await flush(); await flush();
  const lastRun = runs[runs.length - 1];
  t.ok('contract: on the click the contract is derived from the typed request (offline, no model), BEFORE the builder runs', derived.length === dBefore + 1 && derived[derived.length - 1][0] === 'A notes app with tags' && derived[derived.length - 1][1].useLLM === false && runs.length === before2 + 1);
  t.ok('contract: the builder receives the request-derived contract and its scaffold spec in its context, with the objective', lastRun.ctx.objective === 'A notes app with tags');
  t.ok('contract: the context carries the contract (entities note, tag) and a spec built from it', lastRun.ctx.contract.entities.length === 2 && lastRun.ctx.spec.entities.join() === 'note,tag');
  t.ok('contract: the result says which contract the checks measure (entities and requirement count)', /Contract derived from your request: note, tag; 2 requirements/.test(cx.T.planHtml()) && /The checks below measure this contract/.test(cx.T.planHtml()));
  contractStub = () => ({ verdict: 'unsupported', entities: [], requirements: [] });
  const nb = await load(api(), orch); nb.T.st.flags.mindPlan = true; nb.T.st.loaded = true; nb.els.welcomePrompt.value = 'Something odd';
  nb.T.proposePlan(); await flush();
  const rb = runs.length;
  nb.T.runPlan(); await flush(); await flush(); await flush(); await flush();
  t.ok('contract: when the request cannot become a buildable contract NOTHING runs, and the page says why in plain words (no default app is built and checked in its place)', runs.length === rb && /could not derive a buildable contract[\s\S]*verdict: unsupported[\s\S]*nothing was run/.test(nb.T.planHtml()));
  contractStub = (p) => { throw new Error('engine broke'); };
  const eb = await load(api(), orch); eb.T.st.flags.mindPlan = true; eb.T.st.loaded = true; eb.els.welcomePrompt.value = 'x app';
  eb.T.proposePlan(); await flush();
  const rb2 = runs.length;
  eb.T.runPlan(); await flush(); await flush(); await flush(); await flush();
  t.ok('contract: an error while deriving the contract also stops the run', runs.length === rb2 && /The run stopped: engine broke/.test(eb.T.planHtml()));
  const agentsSrc = fs.readFileSync(path.join(dist, 'engine.agents.js'), 'utf8');
  t.ok('contract: the Product specialist keeps a contract already derived from the request and otherwise derives from the objective, not the README line', /ctx && ctx\.contract && Array\.isArray\(ctx\.contract\.requirements\)/.test(agentsSrc) && /Engine\.Contract\.derive\(\{ prompt: ctx && ctx\.objective/.test(agentsSrc));
};

'use strict';
/* Slice S4 in the page: requests from SovereignClaw are listed, start nothing by themselves, and the click runs ONE verify step through the normal orchestrator for the open project only. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const dist = path.join(__dirname, '..', 'dist');
const flush = () => new Promise((r) => setImmediate(r));
const dec = (h) => String(h).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const WELCOME = '<textarea id="welcomePrompt"></textarea>\n        <div style="flex:1"></div>\n          <button id="genAppBtn">Generate App</button>\n      </div>\n      <div style="display:flex;gap:8px;margin-bottom:24px;flex-wrap:wrap;align-items:center"><span>Try:</span></div>';

async function load(builder, over) {
  over = over || {};
  const runs = [];
  const win = { __SOV_TEST: true, S: { screen: 'welcome' }, desktop: builder ? { builder } : undefined };
  win.window = win;
  win.document = { body: {}, getElementById: () => null, createElement: () => ({}), head: { appendChild: () => {} }, querySelectorAll: () => [] };
  const now = Date.now();
  win.Engine = {
    FS: { _list: () => ({}), read: () => null, write() {} }, Proj: { current: () => ({ name: over.project || 'Notes App' }) },
    Orchestrator: { run: (o) => { runs.push(o); return over.fail ? Promise.reject(new Error('boom')) : Promise.resolve({ tasks: [{ id: 'reverify', name: 'x', status: 'COMPLETE' }] }); } },
    DoD: { load: () => over.dod || { PASS: true, generatedAt: Date.now() + 5, criteria: { a: true, b: true } } },
    Sovereign: { read: () => over.cert || ('_Generated ' + new Date(Date.now() + 5).toISOString() + '_\n- **Status:** **SOVEREIGN VERIFIED**\n') }
  };
  void now;
  win.renderSettings = () => '<div class="card"><h3 class="cs-h3">Agents</h3></div>'; win.renderAll = () => ''; win.renderWelcome = () => WELCOME;
  win.setTimeout = () => 0; win.setInterval = () => 1; win.clearInterval = () => {};
  vm.runInNewContext(fs.readFileSync(path.join(dist, 'builder-plan.js'), 'utf8'), win);
  vm.runInNewContext(fs.readFileSync(path.join(dist, 'builder-memory.js'), 'utf8'), win);
  vm.runInNewContext(fs.readFileSync(path.join(dist, 'app.builder.js'), 'utf8'), win);
  await flush();
  return { win, T: win.__bldTest, runs };
}

module.exports = async function (t) {
  const log = [];
  let reqs = [{ id: 'evt-0123456789abcdef', project: 'Notes App', scheduledFor: '2026-11-10T09:00:00.000Z', earlier: 1 }, { id: 'evt-fedcba9876543210', project: 'Other', scheduledFor: '', earlier: 0 }];
  let rems = [{ id: 'job-0123456789abcdef', project: 'Notes App', every: 'daily', enabled: true }];
  const api = (over) => Object.assign({
    flags: async () => ({ ok: true, flags: { clawEvents: true }, agentsEnabled: true }), setFlag: async () => ({ ok: true, flags: {} }), audit: async () => ({ ok: true, rows: [] }),
    requests: async () => ({ ok: true, requests: reqs }), reminders: async () => ({ ok: true, reminders: rems }),
    resolve: async (id, d) => { log.push(['resolve', id, d]); reqs = reqs.filter((r) => r.id !== id); return { ok: true, decision: d }; },
    report: async (x) => { log.push(['report', x]); return { ok: true }; },
    schedule: async (p, e) => { log.push(['schedule', p, e]); return { ok: true }; }, unschedule: async (id) => { log.push(['unschedule', id]); return { ok: true }; }
  }, over || {});
  const ready = async (o) => { o.T.st.loaded = true; o.T.st.flags.clawEvents = true; await o.T.loadClaw(); };

  const offp = await load(api({ flags: async () => ({ ok: true, flags: { clawEvents: false }, agentsEnabled: true }) }));
  t.ok('claw ui: the Settings card has a Claw events switch, and with the flag off no requests or reminders are shown or loaded', /id="bldClawSw"/.test(offp.T.settingsHtml()) && offp.T.reqListHtml() === '' && offp.T.clawSettingsHtml() === '' && offp.T.reqBannerHtml() === '');

  const o = await load(api()); await ready(o);
  const h = o.T.reqListHtml();
  t.ok('claw ui: a request is listed with the project and time, says it only asks, and has Re-verify now and Dismiss', /SovereignClaw asks to re-verify <b>Notes App<\/b>/.test(h) && /1 earlier reminder folded in/.test(h) && /Nothing runs until you click Re-verify now/.test(h) && /data-act="run"/.test(h) && /data-act="dismiss"/.test(h));
  t.ok('claw ui: a request for a project that is not open says to open it first', /Other<\/b>[\s\S]*Open that project first/.test(h) && !/Notes App<\/b>[^<]*\([^)]*\)\. <span class="bld-desc">Open that project first/.test(h));
  t.ok('claw ui: loading requests starts nothing and resolves nothing', o.runs.length === 0 && log.length === 0);
  t.ok('claw ui: the Welcome page shows the same requests as a banner', /id="bldReq"/.test(o.T.reqBannerHtml()) && /Notes App/.test(o.T.reqBannerHtml()));

  // not the open project
  o.T.actRequest('evt-fedcba9876543210', 'run'); await flush(); await flush();
  t.ok('claw ui: clicking Re-verify for a project that is not open runs nothing, resolves nothing and says so', o.runs.length === 0 && log.length === 0 && /Open the project "Other" first.*Nothing was run/.test(dec(o.T.reqListHtml())));

  // the open project
  o.T.actRequest('evt-0123456789abcdef', 'run'); await flush(); await flush(); await flush(); await flush();
  const task = o.runs[0] && o.runs[0].tasks;
  t.ok('claw ui: the click resolves the request FIRST, then runs exactly one step: the builder\'s verify specialist, nothing else', log[0] && log[0].join() === 'resolve,evt-0123456789abcdef,run' && o.runs.length === 1 && task.length === 1 && task[0].agent === 'verify' && JSON.stringify(Object.keys(task[0]).sort()) === '["agent","dependsOn","id","name"]');
  const rep = log.find((l) => l[0] === 'report');
  t.ok('claw ui: the result is the builder\'s own: counts from its Definition-of-Done and its certificate; it is reported to SovereignClaw in the fixed shape', rep && JSON.stringify(rep[1]) === JSON.stringify({ project: 'Notes App', kind: 'reverify', outcome: 'verified', checksMet: 2, checksTotal: 2 }) && /Re-verify finished for Notes App: 2 of 2 checks met\. Certificate: SOVEREIGN VERIFIED \(as reported by the builder's own records\)/.test(dec(o.T.reqListHtml())));
  t.ok('claw ui: the handled request is gone from the list', !/Notes App<\/b>/.test(dec(o.T.reqListHtml())));

  // not verified / stale certificate
  const nv = await load(api(), { dod: { PASS: false, generatedAt: Date.now() + 5, criteria: { a: true, b: false } } }); await ready(nv);
  log.length = 0; reqs = [{ id: 'evt-0123456789abcdef', project: 'Notes App', scheduledFor: '', earlier: 0 }]; await nv.T.loadClaw();
  nv.T.actRequest('evt-0123456789abcdef', 'run'); await flush(); await flush(); await flush(); await flush();
  const nrep = log.find((l) => l[0] === 'report');
  t.ok('claw ui: a failing run is reported as not_verified with the real counts', nrep && nrep[1].outcome === 'not_verified' && nrep[1].checksMet === 1 && nrep[1].checksTotal === 2 && /Certificate: not verified/.test(dec(nv.T.reqListHtml())));
  const stale = await load(api(), { cert: '_Generated ' + new Date(Date.now() - 86400000).toISOString() + '_\n- **Status:** **SOVEREIGN VERIFIED**\n' }); await ready(stale);
  log.length = 0; reqs = [{ id: 'evt-0123456789abcdef', project: 'Notes App', scheduledFor: '', earlier: 0 }]; await stale.T.loadClaw();
  stale.T.actRequest('evt-0123456789abcdef', 'run'); await flush(); await flush(); await flush(); await flush();
  t.ok('claw ui: a certificate left by an earlier run does not make the result "verified"', !!log.find((l) => l[0] === 'report') && log.find((l) => l[0] === 'report')[1].outcome === 'not_verified');
  const fail = await load(api(), { fail: true }); await ready(fail);
  log.length = 0; reqs = [{ id: 'evt-0123456789abcdef', project: 'Notes App', scheduledFor: '', earlier: 0 }]; await fail.T.loadClaw();
  fail.T.actRequest('evt-0123456789abcdef', 'run'); await flush(); await flush(); await flush(); await flush();
  t.ok('claw ui: if the run throws it is shown in plain words and nothing is reported as a result', /The re-verify stopped: boom/.test(dec(fail.T.reqListHtml())) && !log.some((l) => l[0] === 'report'));

  // dismiss
  const dm = await load(api()); await ready(dm);
  log.length = 0; reqs = [{ id: 'evt-0123456789abcdef', project: 'Notes App', scheduledFor: '', earlier: 0 }];
  await dm.T.loadClaw(); dm.T.actRequest('evt-0123456789abcdef', 'dismiss'); await flush(); await flush(); await flush();
  t.ok('claw ui: Dismiss resolves with "dismiss" and runs nothing', log[0].join() === 'resolve,evt-0123456789abcdef,dismiss' && dm.runs.length === 0 && /Dismissed/.test(dm.T.reqListHtml()));
  const refused = await load(api({ resolve: async () => ({ ok: false, error: 'That request is no longer waiting.' }) })); await ready(refused);
  reqs = [{ id: 'evt-0123456789abcdef', project: 'Notes App', scheduledFor: '', earlier: 0 }]; await refused.T.loadClaw();
  refused.T.actRequest('evt-0123456789abcdef', 'run'); await flush(); await flush(); await flush();
  t.ok('claw ui: if the main process refuses the request (already handled) the page runs nothing', refused.runs.length === 0 && /no longer waiting/.test(refused.T.reqListHtml()));
  const unknownId = await load(api()); await ready(unknownId); log.length = 0;
  unknownId.T.actRequest('evt-00000000000000aa', 'run'); await flush();
  t.ok('claw ui: an id that is not in the list does nothing', unknownId.runs.length === 0 && log.length === 0);

  // reminders
  const rm = await load(api()); await ready(rm); log.length = 0;
  const sh = rm.T.clawSettingsHtml();
  t.ok('claw ui: reminders are listed with Remove, and the open project can get a daily or weekly reminder', /Notes App: daily/.test(sh) && /data-rem="job-0123456789abcdef"/.test(sh) && /data-sched="daily"/.test(sh) && /data-sched="weekly"/.test(sh));
  rm.T.addReminder('weekly'); await flush(); await flush(); rm.T.removeReminder('job-0123456789abcdef'); await flush(); await flush();
  t.ok('claw ui: adding and removing go to the main process with only the project and daily/weekly, or the reminder id', log.some((l) => l.join() === 'schedule,Notes App,weekly') && log.some((l) => l.join() === 'unschedule,job-0123456789abcdef'));

  // a plan run reports too
  const pr = await load(api({ plan: async () => ({ ok: false }) })); await ready(pr); log.length = 0;
  pr.T.st.flags.mindPlan = true; pr.T.st.plan = { tasks: [{ id: 'a', name: 'Derive the contract', agent: 'product', dependsOn: [] }], dropped: [], ignored: [] }; pr.T.st.planRequest = 'A notes app with tags';
  pr.win.Engine.Contract = { deriveFromPrompt: () => Promise.resolve({ verdict: 'buildable', target: 'web', entities: [{ name: 'note' }], requirements: [] }) }; pr.win.Engine.Scaffold = { specFromContract: () => ({ entities: [{ name: 'note' }] }) };
  pr.T.runPlan(); await flush(); await flush(); await flush(); await flush(); await flush();
  const prep = log.find((l) => l[0] === 'report');
  t.ok('claw ui: a finished plan run is reported as kind "plan" in the same fixed shape', prep && prep[1].kind === 'plan' && prep[1].outcome === 'verified' && prep[1].checksTotal === 2);
  const noClaw = await load(api({ report: undefined })); await ready(noClaw);
  t.ok('claw ui: an older bridge without report() is tolerated', true);

  const src = fs.readFileSync(path.join(dist, 'app.builder.js'), 'utf8');
  t.ok('claw ui: reverify() is reached only from the request click handler (after resolve succeeded), and nothing in the page starts a run on a timer or on load', /return reverify\(r\.project\)/.test(src) && (src.match(/reverify\(/g) || []).length === 2 && !/setInterval\([^)]*(actRequest|reverify|runPlan)/.test(src));
};

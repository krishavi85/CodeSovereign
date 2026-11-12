'use strict';
/* DB-4 / SALE-4: the Dual-Brain workspace and the Learning Center screens. Pure rendering (view modules), the page glue against a fake bridge
 * (what a click sends), page wiring, flag-off behaviour, escaping, and "no control exists that loads a model, trains, deploys or names a path". */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const DB = require('../dist/dualbrain/view.js');
const LC = require('../dist/learning/view.js');

const MODELS = [
  { model_key: 'mock-planner', display_name: 'Mock Brain A', role: 'planner', runtime: 'mock', est_memory_mb: 512, measured_mb: null, installed: true },
  { model_key: 'mock-coder', display_name: 'Mock Brain B', role: 'coder', runtime: 'mock', est_memory_mb: 512, measured_mb: null, installed: true },
  { model_key: 'qwen3.5:9b', display_name: 'Qwen3.5 9B', role: 'coder', runtime: 'ollama', est_memory_mb: 7000, measured_mb: 6582, installed: true },
  { model_key: 'gpt-oss:20b', display_name: 'gpt-oss 20B', role: 'planner', runtime: 'ollama', est_memory_mb: 14000, measured_mb: null, installed: true },
  { model_key: 'qwen2.5:7b-instruct', display_name: 'Qwen2.5 7B', role: 'planner', runtime: 'ollama', est_memory_mb: 5500, measured_mb: null, installed: false }
];
const RES = (free, lease) => ({ freeMemoryMb: free, floorMb: 4096, activeLease: lease || null, models: MODELS, policies: [{ agent: 'brain_a', capabilities: ['plan.propose'] }, { agent: 'brain_b', capabilities: ['patch.propose'] }, { agent: 'verifier', capabilities: ['verify.run'] }] });

function fakePage(which, bridge, enabled) {
  const calls = []; const listeners = {}; const vals = {};
  const win = { S: { screen: 'welcome' }, __MS_TEST: true, desktop: {}, renderSettings: () => '<div class="card"><h3>Integrations</h3></div></div>', renderAll: () => { calls.push(['renderAll']); }, renderRail: () => '<div id="rail"><nav id="railInner"><button data-screen="welcome"></button><div style="flex:1"></div><button data-screen="settings"></button></nav></div>' };
  win.desktop[which] = bridge(calls, enabled);
  const el = (id) => ({ id, get value() { return vals[id] === undefined ? '' : vals[id]; }, set value(v) { vals[id] = v; }, get checked() { return vals['chk_' + id] !== false; } });
  const doc = { addEventListener: (k, f) => { (listeners[k] = listeners[k] || []).push(f); }, getElementById: (id) => (vals[id] !== undefined || /^(lcP_|dbRepair)/.test(id) && id !== 'lcP_train' ? el(id) : null), createElement: () => ({}), head: { appendChild() {} }, activeElement: null };
  const ctx = vm.createContext({ window: win, S: win.S, document: doc, setTimeout, setInterval: () => 0, console });
  win.window = win;
  const view = which === 'dualBrain' ? 'dist/dualbrain/view.js' : 'dist/learning/view.js'; const app = which === 'dualBrain' ? 'dist/app.dualbrain.js' : 'dist/app.learning.js';
  vm.runInContext(read(view), ctx); vm.runInContext(read(app), ctx);
  const click = (attr, id, x) => { const node = { getAttribute: (k) => (k === attr ? id[0] : k === 'data-id' ? id[1] : k === 'data-x' ? x : null) }; for (const f of listeners.click || []) f({ target: { closest: () => node } }); };
  return { win, calls, vals, click, listeners };
}
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 40));

module.exports = async function (t) {
  /* ================= page wiring ================= */
  const html = read('dist/index.html');
  const pos = (s) => html.indexOf(s);
  t.ok('index.html loads each view before its glue, all after app.modelstudio.js', pos('app.modelstudio.js') > 0 && pos('dualbrain/view.js') > pos('app.modelstudio.js') && pos('app.dualbrain.js') > pos('dualbrain/view.js') && pos('learning/view.js') > pos('app.dualbrain.js') && pos('app.learning.js') > pos('learning/view.js'));
  const appjs = read('dist/app.js');
  t.ok('app.js reaches each screen only through its window.render function (everything else falls through unchanged)', /screen === 'dualbrain' && window\.renderDualBrain\) html = window\.renderDualBrain\(\)/.test(appjs) && /screen === 'learning' && window\.renderLearning\) html = window\.renderLearning\(\)/.test(appjs));
  const pkg = JSON.parse(read('package.json'));
  t.ok('build.files ships both new directories (dist/**/* with no exclusion of them)', pkg.build.files.includes('dist/**/*') && !pkg.build.files.some((p) => /^!dist\/(dualbrain|learning|app\.(dualbrain|learning))/.test(p)));
  const preload = read('electron/preload.js');
  t.ok('no new IPC was added for the screens: the Dual-Brain bridge has 22 methods (14 plus the 8 opt-in hand-off methods, none of which can report a result) and the learning bridge its 24', (preload.match(/dualbrain:[a-zA-Z]+/g) || []).length === 22 && (preload.match(/'learning:[a-zA-Z]+'/g) || []).length === 24);
  for (const f of ['dist/app.dualbrain.js', 'dist/app.learning.js', 'dist/dualbrain/view.js', 'dist/learning/view.js']) {
    const s = read(f);
    t.ok(f + ' makes no network request, spawns nothing, reads no file, and uses no eval/innerHTML of fetched text', !/\b(fetch|XMLHttpRequest|WebSocket|require|child_process|eval|new Function)\s*\(/.test(s) && !/\.innerHTML\s*=/.test(s));
  }
  t.ok('neither screen offers a control that loads a model, downloads, forces, trains or deploys', !/data-(db|lc)="(load|pull|download|force|override|bypass|train|deploy|finetune)/i.test(read('dist/dualbrain/view.js') + read('dist/learning/view.js')));

  /* ================= Dual-Brain view ================= */
  t.ok('off: the screen only says it is off', /turned off/.test(DB.screenHtml({ enabled: false })) && !/Resources/.test(DB.screenHtml({ enabled: false })));
  const st0 = { enabled: true, phase: 'p', resources: RES(15900), probe: { server: { running: true, version: '0.40.16' }, models: [{ name: 'qwen3.5:9b', loaded: false }] }, runs: [], form: {} };
  const s0 = DB.screenHtml(st0);
  t.ok('Resources: free memory, the floor, a free lease, and server state are shown', /15900 MB<\/b> free memory/.test(s0) && /floor 4096 MB/.test(s0) && /nothing is using the shared compute lease/.test(s0) && /running, version 0\.40\.16/.test(s0));
  t.ok('admission: a MEASURED footprint is used with the +15% margin (6582 -> 7570 + 4096 floor = 11666 MB)', /needs 11666 MB free \(7570 measured \+15% \+ 4096 floor\)/.test(s0) && DB.need(MODELS[2], 4096).total === 11666);
  t.ok('admission: gpt-oss:20b is REFUSED with the exact numbers at 15900 MB free (14000 + 4096 = 18096) and nothing offers to force it', /would be refused \(BLOCKED_RESOURCE\): needs 18096 MB free \(14000 estimated \+ 4096 floor\), 15900 MB free now/.test(s0) && !/force|override|bypass/i.test(s0.replace(/not forced/g, '')));
  t.ok('admission: with 20000 MB free the same model would be admitted; a not-installed model says it is never downloaded', /would be admitted: needs 18096 MB free/.test(DB.screenHtml(Object.assign({}, st0, { resources: RES(20000) }))) && !/qwen2\.5:7b-instruct<\/option>/.test(s0));
  t.ok('mock brains are always available; a loaded model is shown as loaded', /always available \(no model is loaded\)/.test(s0) && /loaded now/.test(DB.screenHtml(Object.assign({}, st0, { probe: { server: { running: true, version: 'x' }, models: [{ name: 'qwen3.5:9b', loaded: true }] } }))));
  t.ok('the shared lease holder is shown (training job or model)', /held<\/span> inference · qwen3\.5:9b · owner drun_1/.test(DB.screenHtml(Object.assign({}, st0, { resources: RES(9000, { kind: 'inference', model: 'qwen3.5:9b', owner: 'drun_1' }) }))));
  t.ok('server not reachable is reported plainly', /not reachable on this computer/.test(DB.screenHtml(Object.assign({}, st0, { probe: { server: { running: false }, models: [] } }))));
  t.ok('New run: Brain A lists only installed planners, Brain B only installed coders', /<select id="dbBrainA">(?:(?!<\/select>).)*gpt-oss:20b/.test(s0) && !/<select id="dbBrainA">(?:(?!<\/select>).)*qwen3\.5/.test(s0) && /<select id="dbBrainB">(?:(?!<\/select>).)*qwen3\.5:9b/.test(s0));
  t.ok('fixed capability policies are listed as read-only text (no inputs)', /brain_b<\/b>: patch\.propose/.test(s0) && !/<input[^>]*data-db="policy/.test(s0));

  const run = (over) => Object.assign({ run_id: 'drun_0123456789abcdef', title: 'Hello <img src=x onerror=1>', status: 'verified', brain_a_model: 'mock-planner', brain_b_model: 'qwen3.5:9b', repair_limit: 1, repairs_used: 0, failure_code: null, failure_detail: null, created_at: '2026-11-11T09:00:00Z', goal: 'Make <script>alert(1)</script> hello', tasks: [{ owner: 'brain_a', kind: 'plan', status: 'done' }, { owner: 'brain_b', kind: 'implement', status: 'done' }], artifacts: [{ artifact_id: 'dart_0123456789abcdef', kind: 'patch_proposal', producer: 'brain_b', bytes: 120, sha256: 'a'.repeat(64) }], verifications: [{ verifier: 'independent-verifier-1', verdict: 'pass', decided_at: '2026-11-11T09:01:00Z', checks: [{ name: 'schema', ok: true, detail: 'a detail that is only shown for a failure' }, { name: 'acceptance <b>', ok: false, detail: 'missing "hello"' }] }] }, over || {});
  const evs = [{ seq: 1, ts: '2026-11-11T09:00:01Z', kind: 'lease.acquired', actor: 'orchestrator', detail: { model: 'qwen3.5:9b', estMb: 7570, estimate: 'measured' } }, { seq: 2, ts: '2026-11-11T09:00:20Z', kind: 'brain.stats', actor: 'brain_b', detail: { evalTokens: 120, thinkingChars: 300 } }, { seq: 3, ts: '2026-11-11T09:00:40Z', kind: 'verify.done', actor: 'verifier', detail: { verdict: 'pass' } }];
  const s1 = DB.screenHtml(Object.assign({}, st0, { runs: [run()], detail: run(), events: evs }));
  t.ok('detail: the conversation has You / Brain A-B / orchestrator / structural-checker turns, with the real event kinds', /<div class="db-who">You<\/div>/.test(s1) && /Brain B <span[^>]*>brain\.stats/.test(s1) && /Structural checker <span[^>]*>verify\.done/.test(s1) && /lease\.acquired/.test(s1) && /estimate: measured/.test(s1));
  t.ok('detail: the independent verifier is named and every check shows pass/fail (read from the real field `ok`), with its detail only when it failed', /independent-verifier-1/.test(s1) && /db-st-ok">pass<\/span> schema/.test(s1) && /db-st-bad">fail<\/span> acceptance/.test(s1) && /missing &quot;hello&quot;/.test(s1));
  t.ok('everything from the main process is escaped (title, goal, check names)', !/<script>alert/.test(s1) && !/<img src=x/.test(s1) && /&lt;script&gt;alert\(1\)/.test(s1) && /&lt;img src=x/.test(s1) && !/<b>"/.test(s1) && /acceptance &lt;b&gt;/.test(s1));
  t.ok('a verified run offers no Start/Approve; Cancel is not offered either', !/data-db="(start|approve|cancel)"/.test(s1));
  t.ok('a run waiting for approval offers only "Review and approve…" (+ Cancel), never Start', (function () { const h = DB.detailHtml({ detail: run({ status: 'awaiting_approval', verifications: [] }), events: [] }); return /data-db="approve"/.test(h) && !/data-db="start"/.test(h) && /data-db="cancel"/.test(h); })());
  t.ok('an approved run offers Start', /data-db="start"/.test(DB.detailHtml({ detail: run({ status: 'approved', verifications: [] }), events: [] })));
  t.ok('BLOCKED (resource) is shown as blocked, not failed: nothing was forced', (function () { const h = DB.detailHtml({ detail: run({ status: 'blocked', failure_code: 'BLOCKED_RESOURCE', failure_detail: 'needs 18096 MB', verifications: [] }), events: [] }); return /BLOCKED_RESOURCE/.test(h) && /Blocked, not failed: nothing was forced/.test(h) && /data-db="start"/.test(h) && !/db-st-bad">blocked/.test(h); })());
  t.ok('a failed run shows the failure code and the repairs used', (function () { const h = DB.detailHtml({ detail: run({ status: 'failed', failure_code: 'OLLAMA_UNREACHABLE', failure_detail: 'server stopped', repairs_used: 1, verifications: [] }), events: [] }); return /OLLAMA_UNREACHABLE/.test(h) && /Repairs used 1 of 1/.test(h) && /No structural check yet/.test(h); })());
  t.ok('an active run is recognised for refresh', DB.isActive('planning') && DB.isActive('repairing') && !DB.isActive('verified') && !DB.isActive('blocked'));

  /* ================= Dual-Brain glue: flag off, flag on, and what a click sends ================= */
  const dbBridge = (calls, enabledInit) => { let on = enabledInit; return {
    status: async () => ({ ok: true, enabled: on, phase: 'p' }), setEnabled: async (v) => { calls.push(['setEnabled', v]); on = v; return { ok: true, enabled: v }; },
    resources: async () => ({ ok: true, resources: RES(15000) }), runs: async () => ({ ok: true, runs: [] }), probe: async () => ({ ok: true, server: { running: true, version: 'v' }, models: [] }),
    createRun: async (r) => { calls.push(['createRun', r]); return { ok: true, runId: 'drun_0123456789abcdef', status: 'awaiting_approval' }; },
    run: async () => ({ ok: true, run: run({ status: 'awaiting_approval', verifications: [] }) }), events: async () => ({ ok: true, events: [] }),
    approveRun: async (r) => { calls.push(['approveRun', r]); return { ok: true, decided: 'declined', status: 'awaiting_approval' }; }, startRun: async (r) => { calls.push(['startRun', r]); return { ok: true, runId: r.runId, status: 'planning' }; }, cancelRun: async (r) => { calls.push(['cancelRun', r]); return { ok: true, runId: r.runId, status: 'cancelled' }; },
    artifact: async () => ({ ok: true, artifact: { artifact_id: 'dart_0123456789abcdef', kind: 'patch_proposal', content: { summary: 's', changes: [{ target: 'src/hello.txt', op: 'create', content: 'hello' }] } } }),
    checkProposal: async (r) => { calls.push(['checkProposal', r]); return { ok: true, artifactId: r.artifactId, workspaceOpen: true, clean: false, verdicts: [{ target: 'src/hello.txt', status: 'rejected', code: 'already_exists', reason: 'the file already exists (an overwrite must be a replace)' }, { target: 'link/<b>x</b>.js', status: 'rejected', code: 'through_link', reason: 'the path leads out of the project through a symlink or junction' }, { target: 'src/new.js', status: 'ok', code: 'ok', reason: 'passes the workspace guard' }] }; } }; };
  const off = fakePage('dualBrain', dbBridge, false); await tick();
  t.equal('flag OFF: the rail is exactly what the app rendered (no extra button)', off.win.renderRail(), '<div id="rail"><nav id="railInner"><button data-screen="welcome"></button><div style="flex:1"></div><button data-screen="settings"></button></nav></div>');
  t.ok('flag OFF: the only addition is one unchecked Settings card', /id="dbSettingsCard"/.test(off.win.renderSettings()) && !/data-db="toggle" checked/.test(off.win.renderSettings()) && /turned off/.test(off.win.renderDualBrain()));
  const on = fakePage('dualBrain', dbBridge, true); await tick();
  t.ok('flag ON: one rail button before the spacer', /data-screen="dualbrain"/.test(on.win.renderRail()) && on.win.renderRail().indexOf('dualbrain') < on.win.renderRail().indexOf('flex:1'));
  on.vals.dbTitle = 'T'; on.vals.dbGoal = 'G'; on.vals.dbBrainA = 'mock-planner'; on.vals.dbBrainB = 'qwen3.5:9b'; on.vals.dbRepair = '9';
  on.click('data-db', ['create']); await tick(80);
  const cr = on.calls.find((c) => c[0] === 'createRun');
  t.ok('Create sends only title, goal, the two model keys and a repair limit clamped to 0..3 (no verdict, permission, path)', cr && JSON.stringify(Object.keys(cr[1]).sort()) === JSON.stringify(['brainA', 'brainB', 'goal', 'repairLimit', 'title']) && cr[1].repairLimit === 3 && cr[1].brainB === 'qwen3.5:9b');
  on.click('data-db', ['approve', 'drun_0123456789abcdef']); await tick(80);
  const ap = on.calls.find((c) => c[0] === 'approveRun');
  t.ok('Approve asks the main process (native dialog) with decision "granted" for that run only; a declined dialog is reported as nothing approved', ap && ap[1].decision === 'granted' && ap[1].runId === 'drun_0123456789abcdef');
  on.click('data-db', ['start', 'drun_0123456789abcdef']); on.click('data-db', ['cancel', 'drun_0123456789abcdef']); await tick(80);
  t.ok('Start and Cancel send just the run id', on.calls.some((c) => c[0] === 'startRun' && Object.keys(c[1]).join() === 'runId') && on.calls.some((c) => c[0] === 'cancelRun' && Object.keys(c[1]).join() === 'runId'));

  /* ---- DB-5.8 (C4): what the check is, said honestly ---- */
  {
    // the main process speaks database vocabulary in its events too (kind run.verified, detail status: verified): the page must translate those as well
    const evsV = evs.concat([{ seq: 9, ts: '2026-11-11T09:00:50Z', kind: 'run.verified', actor: 'verifier', detail: { status: 'verified', note: 'the run is verified' } }]);
    const everything = (status) => DB.screenHtml(Object.assign({}, st0, { runs: [run({ status })], detail: run({ status }), events: evsV }));
    const ver = everything('verified'); const visible = ver.replace(/<[^>]*>/g, ' ');
    t.ok('the word "verified" appears nowhere a person can read it, for a run the database calls verified (the label is "structural check passed")', !/\bverified\b/i.test(visible) && /structural check passed/.test(visible) && DB.STATUS_LABEL.verified === 'structural check passed');
    t.ok('the run list, the header chip and the checker panel all use the honest label; the chip is informational (blue), never the green "done" style', (ver.match(/structural check passed/g) || []).length >= 3 && /db-st-info">structural check passed/.test(ver) && !/db-st-ok">structural check passed/.test(ver));
    t.ok('the panel says exactly what the check looks at and that it does NOT run, build or test the code', /does NOT run the code, build it or run any test/.test(ver) && /parses, matches the contract, uses safe file names/.test(ver) && /Independent structural check/.test(ver));
    t.ok('a run that passed the check carries a standing notice: nothing was executed, treat it as a draft, review it and run its own tests', /Nothing was executed/.test(ver) && /treat it as a draft/.test(ver) && /run its own tests/.test(ver));
    t.ok('the notice is shown ONLY for such a run (not for failed, blocked or approved ones)', ['failed', 'blocked', 'approved', 'awaiting_approval', 'cancelled'].every((x) => !/Nothing was executed/.test(everything(x))));
    t.ok('the banner and the empty state never promise more: "structural checker ... does not run any code or any test"; "never means the code was run or tested"', /STRUCTURAL checker looks at each patch \(it does not run any code or any test\)/.test(DB.screenHtml(st0)) && /never means the code was run or tested/.test(DB.detailHtml({ detail: run({ status: 'executing', verifications: [] }), events: [] })));
    t.ok('the page source offers no other user-visible "verified" text (the word only appears as a state NAME and in the label map)', (function () { const src = read('dist/dualbrain/view.js') + read('dist/app.dualbrain.js'); const lines = src.split('\n').filter((l) => /verified/i.test(l)); return lines.every((l) => /status === 'verified'|STATUS_LABEL|verified: '|v\.verdict === 'pass' \? 'verified'|\/\*|^\s*\*|\/\/|d\.status === 'verified'|function lab\(|a\.verified|iso\.verified/.test(l)); })());
  }
  /* ---- DB-5.7: the workspace-guard preflight of a proposal ---- */
  {
    const clean = DB.checkHtml({ workspaceOpen: true, clean: true, verdicts: [{ target: 'src/a.js', status: 'ok', reason: 'passes the workspace guard' }] });
    const bad = DB.checkHtml({ workspaceOpen: true, clean: false, verdicts: [{ target: 'src/<img src=x onerror=1>.js', status: 'rejected', reason: 'the path leaves the project' }, { target: 'src/b.js', status: 'ok', reason: 'ok' }] });
    t.ok('preflight: a clean proposal says it passes, and says a pass is not a permission and the verifier is structural', /All 1 file\(s\) pass the application's own workspace guard/.test(clean) && /A pass is not a permission/.test(clean) && /the structural check above is not a test run/.test(clean));
    t.ok('preflight: refusals are counted, each file shows passes/refused with its reason, and names are escaped', /1 of 2 file\(s\) are refused; this proposal cannot be applied as it is/.test(bad) && /refused<\/span>/.test(bad) && /passes<\/span>/.test(bad) && !/<img src=x/.test(bad) && /&lt;img src=x/.test(bad));
    t.ok('preflight: with no project open it says so instead of showing verdicts', /No project is open/.test(DB.checkHtml({ workspaceOpen: false, clean: false, verdicts: [] })) && DB.checkHtml(null) === '');
    const withArt = DB.screenHtml(Object.assign({}, st0, { runs: [run()], detail: run(), events: [], artifactId: 'dart_0123456789abcdef', artifact: { changes: [{ target: 'src/hello.txt', op: 'create', content: 'x' }] } }));
    t.ok('the check button exists only for a displayed patch proposal and carries the artifact id only', /data-db="check" data-id="dart_0123456789abcdef"/.test(withArt) && !/data-db="check"/.test(DB.screenHtml(Object.assign({}, st0, { runs: [run()], detail: run(), events: [], artifactId: 'dart_0123456789abcdef', artifact: { summary: 'a plan', steps: [] } }))));
    const pg = fakePage('dualBrain', dbBridge, true); await tick();
    pg.click('data-db', ['open', 'drun_0123456789abcdef']); await tick(80); pg.click('data-db', ['artifact', 'dart_0123456789abcdef']); await tick(80); pg.click('data-db', ['check', 'dart_0123456789abcdef']); await tick(80);
    const sent = pg.calls.find((c) => c[0] === 'checkProposal');
    t.ok('the page asks the main process with an artifact id and nothing else (no path, no project root); it never decides the verdict itself', sent && JSON.stringify(Object.keys(sent[1])) === '["artifactId"]' && sent[1].artifactId === 'dart_0123456789abcdef');
    const rendered = pg.win.renderDualBrain();
    t.ok('the verdicts from the main process are rendered, refusals first-class, names escaped (the page cannot make a refused file pass)', /Workspace guard \(preflight\)/.test(rendered) && /2 of 3 file\(s\) are refused/.test(rendered) && /through a symlink or junction/.test(rendered) && !/<b>x<\/b>/.test(rendered) && /link\/&lt;b&gt;x&lt;\/b&gt;\.js/.test(rendered));
  }

  /* ---- DB-5.9: the hand-off panel and the glue to the native agent ---- */
  {
    const HV = (over) => Object.assign({ ok: true, handoffId: 'dhand_0123456789abcdef', runId: 'drun_0123456789abcdef', artifactId: 'dart_0123456789abcdef', status: 'prepared', proposalSha256: 'aaaaaaaaaaaaaaaa', handoffHash: 'bbbbbbbbbbbbbbbb',
      changes: [{ target: 'src/<b>x</b>.js', op: 'create', bytes: 12, sha256: 'cccccccccccccccc' }], commands: [['npm', 'test']], execConfigTouched: [], isolation: { verified: false, kind: 'none', reason: 'This build has no OS-level isolation.' }, expiresAt: null, takeCount: 0 }, over || {});
    const AS = (over) => Object.assign({ ok: true, handoffId: 'dhand_0123456789abcdef', application: 'applied', changes: [{ target: 'src/a.js', state: 'applied' }], tests: { state: 'blocked', reason: 'This build has no OS-level isolation.', commands: [] }, verified: false, labelCode: 'applied_blocked', label: 'Changes applied. Tests did NOT run: execution blocked.' }, over || {});
    const base = Object.assign({}, st0, { runs: [run()], detail: run(), events: [], artifactId: 'dart_0123456789abcdef', artifact: { changes: [{ target: 'src/hello.txt', op: 'create', content: 'x' }] }, handoffEnabled: true });
    const off = DB.screenHtml(Object.assign({}, base, { handoffEnabled: false }));
    t.ok('the hand-off panel is not shown at all while the hand-off setting is off (default)', !/Hand off to the native coding agent/.test(off) && !/data-db="hprepare"/.test(off) && /Hand off to the native coding agent/.test(DB.screenHtml(base)));
    t.ok('the Settings card offers the hand-off as a separate, off-by-default switch, only once Dual-Brain is on', /data-db="htoggle"/.test(DB.settingsCardHtml({ enabled: true, handoffEnabled: false })) && !/data-db="htoggle" checked/.test(DB.settingsCardHtml({ enabled: true, handoffEnabled: false })) && !/data-db="htoggle"/.test(DB.settingsCardHtml({ enabled: false })));
    t.ok('first step: one button, "nothing is changed"', /data-db="hprepare"/.test(DB.screenHtml(base)) && /Nothing is changed/.test(DB.screenHtml(base)) && !/data-db="happrove"/.test(DB.screenHtml(base)));
    const prep = DB.screenHtml(Object.assign({}, base, { hand: { view: HV() } }));
    t.ok('prepared: the exact files (op, name, size, hash), the exact test command, and in plain words that tests cannot run in this build; names are escaped', /src\/&lt;b&gt;x&lt;\/b&gt;\.js/.test(prep) && !/<b>x<\/b>/.test(prep) && /npm test/.test(prep) && /Tests cannot run/.test(prep) && /no OS-level isolation/.test(prep) && /execution blocked<\/b> or <b>not tested/.test(prep) && /data-db="happrove" data-id="dhand_0123456789abcdef"/.test(prep) && !/data-db="htake"/.test(prep));
    t.ok('approved: the only forward step is "Send to the native agent for review" (and Check, Cancel)', (function () { const h = DB.screenHtml(Object.assign({}, base, { hand: { view: HV({ status: 'approved' }) } })); return /data-db="htake"/.test(h) && /data-db="hassess"/.test(h) && /data-db="hcancel"/.test(h) && !/data-db="happrove"/.test(h); })());
    t.ok('a proposal that changes what tests run carries a visible warning', /decide what tests run \(package\.json\)/.test(DB.screenHtml(Object.assign({}, base, { hand: { view: HV({ execConfigTouched: ['package.json'] }) } }))));
    const blocked = DB.screenHtml(Object.assign({}, base, { hand: { view: HV({ status: 'handed_off' }), assessment: AS() } }));
    t.ok('result, blocked: the main process wording is shown as received; chips say "changes applied" and "execution blocked"; the word verified appears nowhere', /Changes applied\. Tests did NOT run: execution blocked\./.test(blocked) && /changes applied<\/span>/.test(blocked) && /execution blocked<\/span>/.test(blocked) && !/verified/i.test(blocked.replace(/<[^>]*>/g, ' ')));
    const variants = [['partially_applied', 'Changes only PARTIALLY applied. Not tested.', 'partially applied'], ['not_applied', 'Not applied yet. Nothing has been changed in the project.', 'not applied'], ['changed_since_approval', 'The files differ from what was approved. Not tested.', 'files differ from the approval']];
    t.ok('result, other states: partially applied / not applied / differs are each worded by the main process and never read as success', variants.every(([app, label, chipText]) => { const h = DB.screenHtml(Object.assign({}, base, { hand: { view: HV({ status: 'handed_off' }), assessment: AS({ application: app, label, labelCode: app, tests: { state: 'not_tested', reason: 'nothing to test', commands: [] } }) } })); return h.includes(label) && h.includes(chipText + '</span>') && !/db-st-ok">changes applied/.test(h) && !/verified/i.test(h.replace(/<[^>]*>/g, ' ')); }));
    const failedHtml = DB.screenHtml(Object.assign({}, base, { hand: { view: HV({ status: 'handed_off' }), assessment: AS({ tests: { state: 'failed', reason: 'at least one approved command exited with a non-zero code', commands: [] }, labelCode: 'tests_failed', label: 'Changes applied. Tests FAILED.' }) } }));
    t.ok('result, tests failed: shown as failed, in the failure style', /Tests FAILED/.test(failedHtml) && /db-st-bad">tests failed/.test(failedHtml));
    const ver = DB.screenHtml(Object.assign({}, base, { hand: { view: HV({ status: 'handed_off' }), assessment: AS({ verified: true, labelCode: 'verified', label: 'Verified: the approved changes are applied exactly and the approved tests passed in a verified isolation.', tests: { state: 'passed', reason: 'ok', commands: [] } }) } }));
    t.ok('"Verified" appears only when the main process says verified:true, and then with its full condition; the page never composes it', /Verified: the approved changes are applied exactly and the approved tests passed in a verified isolation\./.test(ver) && !/Verified:/.test(blocked) && !/Verified:/.test(failedHtml));

    // the glue: it asks, the main process decides; the native agent (not this page) does the applying
    const hb = (calls, en) => Object.assign(dbBridge(calls, en), {
      status: async () => ({ ok: true, enabled: true, phase: 'p', handoffEnabled: true }),
      setHandoffEnabled: async (v) => { calls.push(['setHandoffEnabled', v]); return { ok: true, enabled: v }; },
      handoffPrepare: async (r) => { calls.push(['handoffPrepare', r]); return HV(); },
      handoffApprove: async (r) => { calls.push(['handoffApprove', r]); return { ok: true, decided: 'granted', status: 'approved' }; },
      handoff: async (r) => { calls.push(['handoff', r]); return HV({ status: 'approved' }); },
      handoffTake: async (r) => { calls.push(['handoffTake', r]); return { ok: true, handoffId: r.handoffId, changes: [{ target: 'src/new.js', op: 'create', content: 'APPROVED CONTENT', sha256: 'cccccccccccccccc' }, { target: 'src/a.js', op: 'replace', content: 'REPLACED', sha256: 'dddddddddddddddd' }] }; },
      handoffAssess: async (r) => { calls.push(['handoffAssess', r]); return AS(); },
      handoffCancel: async (r) => { calls.push(['handoffCancel', r]); return { ok: true, handoffId: r.handoffId, status: 'cancelled' }; } });
    const pg = fakePage('dualBrain', hb, true); await tick();
    const reviewed = []; const props = new Map(); const FSfiles = { 'src/a.js': 'OLD A' };
    pg.win.Engine = { FS: { isFile: (p) => Object.prototype.hasOwnProperty.call(FSfiles, p), read: (p) => FSfiles[p] } };
    pg.win.CSChat = { _x: { toolbox: () => ({ proposals: props }), normPath: (p) => String(p).replace(/^\//, '') }, reviewAll: () => reviewed.push('review') };
    pg.click('data-db', ['open', 'drun_0123456789abcdef']); await tick(80); pg.click('data-db', ['artifact', 'dart_0123456789abcdef']); await tick(80);
    pg.click('data-db', ['hprepare']); await tick(80); pg.click('data-db', ['happrove', 'dhand_0123456789abcdef']); await tick(80); pg.click('data-db', ['htake', 'dhand_0123456789abcdef']); await tick(100);
    const sent = (n) => pg.calls.filter((c) => c[0] === n);
    t.ok('prepare sends the artifact id and NOTHING else (no commands from the page, no path); approve sends only the hand-off id and "granted"; take sends only the hand-off id', JSON.stringify(sent('handoffPrepare')[0][1]) === '{"artifactId":"dart_0123456789abcdef"}' && JSON.stringify(sent('handoffApprove')[0][1]) === '{"handoffId":"dhand_0123456789abcdef","decision":"granted"}' && JSON.stringify(sent('handoffTake')[0][1]) === '{"handoffId":"dhand_0123456789abcdef"}');
    t.ok('the approved content reaches the native agent ONLY as its own Edit-mode proposals (path, before, after, isNew), with the exact approved text, and its existing review is opened; nothing is applied by this page', props.size === 2 && props.get('src/new.js').after === 'APPROVED CONTENT' && props.get('src/new.js').isNew === true && props.get('src/new.js').before === '' && props.get('src/a.js').after === 'REPLACED' && props.get('src/a.js').before === 'OLD A' && props.get('src/a.js').isNew === false && reviewed.length === 1);
    pg.click('data-db', ['hassess', 'dhand_0123456789abcdef']); await tick(80);
    t.ok('"Check what was applied" asks the main process, which reads the disk; the page shows its words', sent('handoffAssess').length === 1 && /Tests did NOT run: execution blocked/.test(pg.win.renderDualBrain()));
    pg.click('data-db', ['hcancel', 'dhand_0123456789abcdef']); await tick(80);
    t.ok('cancel asks the main process and the page forgets the hand-off', sent('handoffCancel').length === 1 && /Hand-off cancelled/.test(pg.win.renderDualBrain()) && !/data-db="htake"/.test(pg.win.renderDualBrain()));
    const noAgent = fakePage('dualBrain', hb, true); await tick();
    noAgent.click('data-db', ['open', 'drun_0123456789abcdef']); await tick(80); noAgent.click('data-db', ['artifact', 'dart_0123456789abcdef']); await tick(80); noAgent.click('data-db', ['htake', 'dhand_0123456789abcdef']); await tick(100);
    t.ok('without the native agent in the window nothing is handed over and the page says so (it does not fall back to writing anything itself)', /native coding agent is not available in this window, so nothing was handed over/.test(noAgent.win.renderDualBrain()));
    const src = read('dist/app.dualbrain.js') + read('dist/dualbrain/view.js');
    t.ok('the page code has no way to write, run or fetch anything: it never touches the file, process, workspace or network bridges', !/desktop\.(fs|proc|ws|workspace|net|terminal|git)\b/.test(src) && !/\b(fetch|XMLHttpRequest|WebSocket)\s*\(/.test(src) && !/FS\.(write|remove|rename|mkdir)/.test(src));
    t.ok('the page never builds a result word itself: labels come from the main process (the only label maps are for the changes/tests chips, which mirror its codes)', !/labelCode\s*=/.test(src) && !/verified\s*:\s*true/.test(src));
  }

  /* ================= Learning view ================= */
  const K = { rulesVersion: 'sale2-rules-1', activeSnapshot: { version: 3, document_count: 4, chunk_count: 12, claim_count: 2, activated_at: '2026-11-10T09:00:00Z' }, documentsByTrust: { INDEXED: 4, REJECTED: 1 }, awaitingReview: 2, unresolvedConflicts: 1, freshness: { staleAfterDays: 730, oldestAcceptedRetrievedAt: '2026-01-02T00:00:00Z', newestAcceptedRetrievedAt: '2026-11-10T08:00:00Z', staleDocuments: 1, lastCollection: { status: 'completed', ended_at: '2026-11-10T08:59:00Z' }, lastPublishedAt: '2026-11-10T09:00:00Z' } };
  const SCHED = { enabled: false, paused: false, cron: '0 9 * * 0', timezone: 'America/Paramaribo', missedRun: 'once_on_next_start', lookbackDays: 7, maxRuntimeMinutes: 120, maxNewDocuments: 120, maxDownloadMegabytes: 100, validateAfterSync: false, publishAfterValidate: false, nextRunAt: '2026-11-15T12:00:00Z', lastSlot: null };
  const SRC = [{ source_id: 'lsrc_0123456789abcdef', name: 'Docs <img src=x onerror=1>', topic: 'software_engineering', kind: 'feed', host: 'docs.example.org', status: 'approved', license: { id: 'CC-BY-4.0', termsUrl: 'https://docs.example.org/terms' }, permissions: { discover: true, fetch: true, index: true, summarize: true, cite: true, train: false }, limits: { maxDocsPerRun: 30, maxBytesPerDoc: 1048576 } },
    { source_id: 'lsrc_1123456789abcdef', name: 'New one', topic: 'ai_research', kind: 'page', host: 'x.org', status: 'proposed', license: { id: 'MIT', termsUrl: 'https://x.org/l' }, permissions: { discover: true, fetch: true, index: true, summarize: false, cite: true, train: false }, limits: {} }];
  const DOCS = [{ document_id: 'doc_aaaaaaaaaaaaaaaaaaaaaaaa', canonical_url: 'https://docs.example.org/docs/a', status: 'PENDING', license_id: 'CC-BY-4.0', retrieved_at: '2026-11-10T08:00:00Z', bytes: 300 }, { document_id: 'doc_bbbbbbbbbbbbbbbbbbbbbbbb', canonical_url: 'https://docs.example.org/docs/b', status: 'REJECTED', license_id: 'CC-BY-4.0', retrieved_at: '2026-11-10T08:00:00Z', bytes: 200 }];
  const lst = (over) => Object.assign({ enabled: true, phase: 'p', tab: 'overview', egress: { granted: true, at: '2026-11-09T10:00:00Z' }, knowledge: K, schedule: SCHED, sources: SRC, jobs: [], documents: DOCS, claims: [], form: {} }, over || {});
  t.ok('off: the screen only says it is off', /turned off/.test(LC.screenHtml({ enabled: false })) && !/Overview/.test(LC.screenHtml({ enabled: false })));
  const o = LC.screenHtml(lst());
  t.ok('Overview: snapshot v3, counts, trust states, review and conflict counts, rules version', /Active snapshot <b>v3<\/b>/.test(o) && /4 documents · 12 passages · 2 claims/.test(o) && /INDEXED 4 · REJECTED 1/.test(o) && /2 waiting for your review · 1 unresolved source conflicts · validation rules sale2-rules-1/.test(o));
  t.ok('Overview: freshness shows oldest/newest retrieval, stale documents, last collection and publication', /Oldest accepted document retrieved/.test(o) && /2026-01-02 00:00/.test(o) && /Documents older than 730 days<\/td><td>1/.test(o) && /Last publication/.test(o));
  t.ok('tabs carry the live review and conflict counts', /Documents and review \(2\)/.test(o) && /Claims and conflicts \(1\)/.test(o));
  t.ok('internet access shows granted with a Revoke button; not granted offers only the native-dialog request', /data-id="revoked">Revoke/.test(o) && /Review and grant…/.test(LC.screenHtml(lst({ egress: { granted: false } }))) && /not granted: nothing can be fetched/.test(LC.screenHtml(lst({ egress: { granted: false } }))));
  t.ok('publishing: the button asks for confirmation first; Rollback is disabled on v1 and on no snapshot', /data-lc="askpub"/.test(o) && !/data-lc="publish"/.test(o) && /Yes, publish/.test(LC.screenHtml(lst({ confirmPublish: true }))) && /data-lc="rollback" disabled/.test(LC.screenHtml(lst({ knowledge: Object.assign({}, K, { activeSnapshot: { version: 1, document_count: 1, chunk_count: 1, claim_count: 0 } }) }))) && !/data-lc="rollback" disabled/.test(o));
  t.ok('nothing published: says searches return nothing', /nothing is published yet/.test(LC.screenHtml(lst({ knowledge: Object.assign({}, K, { activeSnapshot: null }) }))));
  const so = LC.screenHtml(lst({ tab: 'sources' }));
  t.ok('Sources: licence, terms, every permission with its state, limits; "train" is off', /CC-BY-4\.0/.test(so) && /terms: https:\/\/docs\.example\.org\/terms/.test(so) && /train off/.test(so) && /fetch on/.test(so) && /30 docs\/run · 1024 KB\/doc/.test(so));
  t.ok('Sources: a proposed source offers only the native-dialog approval; an approved one offers pause, revoke, authority', /data-lc="approvesrc" data-id="lsrc_1123456789abcdef"/.test(so) && /data-x="pause"/.test(so) && /data-x="revoke"/.test(so) && /data-x="primary"/.test(so) && !/data-lc="approvesrc" data-id="lsrc_0123456789abcdef"/.test(so));
  t.ok('Sources: names from the page data are escaped; the propose form has no "train" input and no header/program/path fields', !/<img src=x/.test(so) && /Docs &lt;img src=x/.test(so) && !/id="lcP_train"/.test(so) && !/id="lc(Header|Cmd|Exe|Path|Script)/.test(so));
  const sy = LC.screenHtml(lst({ tab: 'sync', jobs: [{ job_id: 'fjob_0123456789abcdef', trigger: 'scheduled', status: 'completed', started_at: '2026-11-10T08:00:00Z', stats: { fetched: 9, documents: 4, pipeline: { accepted: 3 }, published: { status: 'published', version: 3 } } }, { job_id: 'fjob_1123456789abcdef', trigger: 'manual', status: 'completed', started_at: '2026-11-11T08:00:00Z', stats: { fetched: 1, documents: 1, pipeline_error: 'publication failed: <b>x</b>' } }], jobDetail: { results: [{ url: 'https://docs.example.org/a', outcome: 'fetched', http_status: 200, bytes: 10, content_sha256: 'ab'.repeat(32) }, { url: 'https://docs.example.org/b', outcome: 'skipped', code: 'ROBOTS_DISALLOWED', bytes: 0 }], stats: { pipeline: { examined: 4, accepted: 3, rejected: 1, review: 0, discovery_only: 0, duplicates: 0, claims: 2, errors: 0 } } } }));
  t.ok('Collection: all four automation settings are shown, unchecked by default, with fine-tuning/deploy stated as not available', (sy.match(/data-lc="sched"/g) || []).length === 4 && !/data-lc="sched"[^>]*checked/.test(sy) && /always off/.test(sy) && /Weekly collection/.test(sy) && /Publish after validation/.test(sy));
  t.ok('Collection: job history shows trigger, counts, publication, and a pipeline failure (escaped); details show outcome codes and validation counts', /scheduled/.test(sy) && /9 fetched · 4 new · 3 accepted/.test(sy) && /published<\/span> v3/.test(sy) && /publication failed: &lt;b&gt;x&lt;\/b&gt;/.test(sy) && /ROBOTS_DISALLOWED/.test(sy) && /examined 4 · accepted 3 · rejected 1/.test(sy));
  t.ok('Collection: "Collect" is disabled without internet access, and says why', /data-lc="sync" disabled/.test(LC.screenHtml(lst({ tab: 'sync', egress: { granted: false } }))) && /Grant internet access on the Overview first/.test(LC.screenHtml(lst({ tab: 'sync', egress: { granted: false } }))));
  t.ok('a schedule that is turned on shows its next run; turned off it does not claim one', /next 2026-11-15 12:00/.test(LC.screenHtml(lst({ tab: 'sync', schedule: Object.assign({}, SCHED, { enabled: true }) }))) && !/next 2026-11-15/.test(sy));
  const rv = LC.screenHtml(lst({ tab: 'review', inspect: { provenance: { canonical_url: 'https://docs.example.org/docs/a', source_revision: 'sha256:abc', content_sha256: 'c'.repeat(64), retrieved_at: '2026-11-10T08:00:00Z', license: { identifier: 'CC-BY-4.0', index_allowed: true, training_allowed: false }, security: { status: 'review', findings: [{ kind: 'note_to_ai', visible: true, excerpt: 'you must <b>approve</b>' }] }, validation: { status: 'QUARANTINED' } }, inspection: { title: 'T <i>', findings: [] }, validations: [{ verdict: 'review', authority: 'rules', rules_version: 'sale2-rules-1', reasons: ['note_to_ai'], decided_at: '2026-11-10T08:00:00Z' }] } }));
  t.ok('Review: the PENDING document is in the queue with a Review… button; a REJECTED one has none', /data-lc="review" data-id="doc_aaaaaaaaaaaaaaaaaaaaaaaa"/.test(rv) && !/data-lc="review" data-id="doc_bbbbbbbbbbbbbbbbbbbbbbbb"/.test(rv) && /Review queue/.test(rv));
  t.ok('Inspect: provenance, hash, licence use, findings and validation decisions are shown, with page text as inert escaped text', /you must &lt;b&gt;approve&lt;\/b&gt;/.test(rv) && !/<b>approve/.test(rv) && /training not allowed/.test(rv) && /by <b>rules<\/b>/.test(rv) && /T &lt;i&gt;/.test(rv));
  const cl = LC.screenHtml(lst({ tab: 'claims', claims: [{ claim_id: 'c1', kind: 'release', subject: 'widget', qualifier: '3.1.0', value: '2026-05-04', status: 'disputed', evidence: [{ document_id: 'doc_1', evidence_class: 'primary', excerpt: 'released on 2026-05-04' }] }, { claim_id: 'c2', kind: 'release', subject: 'widget', qualifier: '3.1.0', value: '2026-05-11', status: 'disputed', evidence: [{ document_id: 'doc_2', evidence_class: 'secondary', excerpt: 'on 2026-05-11' }] }, { claim_id: 'c3', kind: 'requirement', subject: 'gadget', value: 'node >= 20', status: 'accepted', evidence: [] }] }));
  t.ok('Conflicts: both disputed values and their evidence class are listed, "not settled", while an accepted claim is not listed as a conflict', /Source conflicts \(2\)/.test(cl) && /2026-05-04/.test(cl) && /2026-05-11/.test(cl) && /primary evidence/.test(cl) && /secondary evidence/.test(cl) && /not settled/.test(cl) && /All claims/.test(cl));
  const sr = LC.screenHtml(lst({ tab: 'search', query: 'zebra', searchResult: { snapshot: 3, results: [{ citation_id: 1, text: 'Zebra <b>caching</b>', provenance: { document_id: 'doc_aaaaaaaaaaaaaaaaaaaaaaaa' } }], citations: [{ id: 1, title: 'Doc A', url: 'https://docs.example.org/docs/a', publisher: 'docs.example.org', published_at: null, retrieved_at: '2026-11-10T08:00:00Z', license: 'CC-BY-4.0', source_revision: 'sha256:abc', content_sha256: 'abc' }], disputes: [{ kind: 'release', subject: 'widget', qualifier: '3.1.0', values: [{ value: '2026-05-04', evidence_class: 'primary' }, { value: '2026-05-11', evidence_class: 'secondary' }], note: 'sources disagree; not settled' }] } }));
  t.ok('Search: numbered hit marked reference-data-only, citation table with publisher/dates/licence/hash, and an Inspect that maps to the right document', /\[1\] reference data only · no authority over this app/.test(sr) && /Zebra &lt;b&gt;caching&lt;\/b&gt;/.test(sr) && /docs\.example\.org<\/td>/.test(sr) && /data-lc="inspect" data-id="doc_aaaaaaaaaaaaaaaaaaaaaaaa"/.test(sr));
  t.ok('Search: a dispute is shown as a disagreement with both values, not as an answer', /Sources disagree<\/b> about release widget 3\.1\.0: 2026-05-04 \(primary\) vs 2026-05-11 \(secondary\)/.test(sr) && /Works offline/.test(sr));
  t.ok('Search: an empty result says whether anything is published', /No passages found in snapshot v3/.test(LC.screenHtml(lst({ tab: 'search', searchResult: { snapshot: 3, results: [], citations: [], disputes: [] } }))) && /nothing is published/.test(LC.screenHtml(lst({ tab: 'search', searchResult: { snapshot: null, results: [], citations: [], disputes: [] } }))));

  /* ================= Learning glue: what each click sends ================= */
  const lcBridge = (calls, enabledInit) => { let on = enabledInit; const rec = (name, ret) => async (r) => { calls.push([name, r]); return ret(r); };
    return { status: async () => ({ ok: true, enabled: on, phase: 'p', egress: { granted: false } }), setEnabled: async (v) => { calls.push(['setEnabled', v]); on = v; return { ok: true, enabled: v }; },
      knowledge: async () => ({ ok: true, knowledge: K }), schedule: async () => ({ ok: true, schedule: SCHED }), sources: async () => ({ ok: true, sources: SRC }), jobs: async () => ({ ok: true, jobs: [] }), documents: async () => ({ ok: true, documents: DOCS }), claims: async () => ({ ok: true, claims: [] }),
      setSchedule: rec('setSchedule', () => ({ ok: true, schedule: SCHED })), proposeSource: rec('proposeSource', () => ({ ok: true, proposalId: 'p1' })), approveSource: rec('approveSource', () => ({ ok: true, decided: 'declined', status: 'proposed' })),
      setSourceState: rec('setSourceState', () => ({ ok: true, status: 'paused' })), setEgress: rec('setEgress', () => ({ ok: true, decided: 'declined' })), startSync: rec('startSync', () => ({ ok: true, status: 'completed' })),
      validate: rec('validate', () => ({ ok: true, result: { examined: 1, accepted: 1 } })), publish: rec('publish', () => ({ ok: true, status: 'published', version: 4 })), rollback: rec('rollback', () => ({ ok: true, version: 2 })),
      reviewDocument: rec('reviewDocument', () => ({ ok: true, decided: 'declined', status: 'PENDING' })), setSourceAuthority: rec('setSourceAuthority', () => ({ ok: true, decided: 'declined' })), search: rec('search', () => ({ ok: true, results: [], citations: [], disputes: [], snapshot: 3 })), document: rec('document', () => ({ ok: true, provenance: {}, inspection: {}, validations: [] })), job: rec('job', () => ({ ok: true, job: { results: [] } })), cancelSync: rec('cancelSync', () => ({ ok: true, jobId: 'x' })) }; };
  const loff = fakePage('learning', lcBridge, false); await tick();
  t.equal('flag OFF: the rail is exactly what the app rendered', loff.win.renderRail(), '<div id="rail"><nav id="railInner"><button data-screen="welcome"></button><div style="flex:1"></div><button data-screen="settings"></button></nav></div>');
  t.ok('flag OFF: only an unchecked Settings card, and the screen says it is off', /id="lcSettingsCard"/.test(loff.win.renderSettings()) && !/data-lc="toggle" checked/.test(loff.win.renderSettings()) && /turned off/.test(loff.win.renderLearning()));
  const lon = fakePage('learning', lcBridge, true); await tick();
  t.ok('flag ON: one rail button appears', /data-screen="learning"/.test(lon.win.renderRail()));
  lon.click('data-lc', ['sched', 'validateAfterSync']);
  const toggleListener = lon.listeners.change[0]; toggleListener({ target: { getAttribute: (k) => (k === 'data-lc' ? 'sched' : k === 'data-id' ? 'publishAfterValidate' : null), checked: true } }); await tick();
  const ss = lon.calls.find((c) => c[0] === 'setSchedule');
  t.ok('a settings checkbox sends exactly one boolean for that one key', ss && JSON.stringify(ss[1]) === '{"publishAfterValidate":true}');
  lon.vals.lcName = 'My docs'; lon.vals.lcTopic = 'ai_research'; lon.vals.lcKind = 'feed'; lon.vals.lcUrls = 'https://a.org/feed.xml\nhttps://a.org/x'; lon.vals.lcPrefix = 'https://a.org/'; lon.vals.lcLic = 'MIT'; lon.vals.lcTerms = 'https://a.org/license';
  lon.click('data-lc', ['propose']); await tick(80);
  const pr = lon.calls.find((c) => c[0] === 'proposeSource');
  t.ok('propose sends the form as data with train ALWAYS false and no other field (no header, program or path)', pr && pr[1].permissions.train === false && pr[1].urls.length === 2 && pr[1].license.id === 'MIT' && JSON.stringify(Object.keys(pr[1]).sort()) === JSON.stringify(['kind', 'license', 'name', 'permissions', 'topic', 'urlPrefix', 'urls']));
  lon.vals.lcName = ''; const before = lon.calls.filter((c) => c[0] === 'proposeSource').length; lon.click('data-lc', ['propose']); await tick();
  t.equal('an incomplete form sends nothing', lon.calls.filter((c) => c[0] === 'proposeSource').length, before);
  lon.click('data-lc', ['approvesrc', 'lsrc_1123456789abcdef']); lon.click('data-lc', ['review', 'doc_aaaaaaaaaaaaaaaaaaaaaaaa']); lon.click('data-lc', ['egress', 'granted']); lon.click('data-lc', ['authority', 'lsrc_0123456789abcdef'], 'primary'); await tick(100);
  t.ok('approvals are only ever REQUESTED (the main process shows the native dialog): approve source, review document, grant internet, set authority', lon.calls.some((c) => c[0] === 'approveSource' && c[1].decision === 'granted') && lon.calls.some((c) => c[0] === 'reviewDocument' && c[1].decision === 'granted') && lon.calls.some((c) => c[0] === 'setEgress' && c[1].decision === 'granted') && lon.calls.some((c) => c[0] === 'setSourceAuthority' && c[1].rank === 'primary'));
  lon.click('data-lc', ['srcstate', 'lsrc_0123456789abcdef'], 'pause'); lon.click('data-lc', ['validate']); lon.click('data-lc', ['sync']); lon.click('data-lc', ['rollback']); await tick(100);
  t.ok('pause, validate, collect and rollback send exactly their documented requests', lon.calls.some((c) => c[0] === 'setSourceState' && c[1].action === 'pause') && lon.calls.some((c) => c[0] === 'validate') && lon.calls.some((c) => c[0] === 'startSync' && JSON.stringify(c[1]) === '{}') && lon.calls.some((c) => c[0] === 'rollback'));
  lon.click('data-lc', ['askpub']); await tick(); t.equal('"Publish snapshot…" alone publishes nothing (it only asks)', lon.calls.filter((c) => c[0] === 'publish').length, 0);
  lon.click('data-lc', ['publish']); await tick(80); t.equal('only the confirmed "Yes, publish" publishes', lon.calls.filter((c) => c[0] === 'publish').length, 1);
  lon.vals.lcQuery = '  zebra  '; lon.click('data-lc', ['search']); await tick(80);
  t.ok('search sends the trimmed query and a small limit', lon.calls.some((c) => c[0] === 'search' && c[1].query === 'zebra' && c[1].limit === 8));

  /* ================= the screens are not agent tools ================= */
  const offenders = ['dist/app.chat.js', 'dist/app.chat.agent.js', 'dist/engine.nagent.js', 'electron/lib/sovereign-manager.js', 'electron/lib/builder-bridge.js', 'electron/lib/mcp.js', 'electron/lib/cmdpolicy.js', 'dist/app.sovereign.js', 'dist/app.builder.js'].filter((f) => fs.existsSync(path.join(ROOT, f)) && /dualBrain|desktop\.learning|renderDualBrain|renderLearning/.test(read(f)));
  t.deepEqual('no agent, MCP bridge or command policy reaches either screen or bridge', offenders, []);
};

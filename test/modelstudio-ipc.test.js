'use strict';
/* Sovereign Model Studio, PR 1: IPC surface (guard, schemas, no paths), preload bridge, packaging globs, page wiring, the flag-off UI,
 * and "Model Studio is not an agent tool". */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { pathToFileURL } = require('url');
const { tmp, rm, makeStudio } = require('./modelstudio-common');
const guard = require('../electron/lib/ipc-guard');
const ipc = require('../electron/lib/modelstudio/ipc');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

module.exports = async function (t) {
  // ---------------- baseline named by the spec ----------------
  for (const f of ['electron/main.js', 'electron/preload.js', 'electron/lib/aihost.js', 'electron/lib/ipc-guard.js', 'dist/app.chat.js', 'dist/app.chat.agent.js', 'dist/app.js', 'dist/index.html', 'scripts/eval-agent.js', 'test/run.js']) t.ok('baseline file exists: ' + f, fs.existsSync(path.join(ROOT, f)));
  t.ok('CSChatAgent.runLoop exists where the spec says', /runLoop/.test(read('dist/app.chat.agent.js')) && /CSChatAgent/.test(read('dist/app.chat.agent.js')));

  // ---------------- registration goes through the sender guard ----------------
  const handlers = {};
  const ipcMain = { handle: (c, f) => { handlers[c] = f; }, on() {} };
  const RENDERER = path.join(ROOT, 'dist', 'index.html');
  const refused = [];
  guard.install(ipcMain, guard.makeTrust(RENDERER), (ch) => refused.push(ch));
  const dir = tmp('sms-ipc-');
  try {
    const studio = makeStudio(dir);
    const channels = ipc.register((ch, fn) => ipcMain.handle(ch, fn), studio);
    t.deepEqual('every Model Studio channel got registered', Object.keys(handlers).sort(), channels.slice().sort());
    t.ok('channels are all namespaced modelstudio:', channels.every((c) => /^modelstudio:[A-Za-z]+$/.test(c)) && channels.length === 21);
    const good = { senderFrame: { url: pathToFileURL(RENDERER).href, parent: null } };
    const evil = { senderFrame: { url: 'https://evil.example/x.html', parent: null } };
    const sub = { senderFrame: { url: pathToFileURL(RENDERER).href, parent: {} } };
    for (const ch of channels) {
      let thrown = 0;
      for (const ev of [evil, sub, {}]) { try { await handlers[ch](ev, {}); } catch (_) { thrown++; } }
      t.equal(ch + ' refuses a foreign page, a sub-frame and a frameless sender', thrown, 3);
    }
    t.ok('refusals were reported to the guard hook', refused.length === channels.length * 3);

    // ---------------- request validation: the page cannot name paths, executables or options ----------------
    const call = (ch, payload) => handlers['modelstudio:' + ch](good, payload);
    t.equal('status works for the app page', (await call('status', {})).ok, true);
    for (const [label, payload] of [
      ['an output path', { name: 'x', role: 'train', sources: [{ sourceId: 'src_0123456789abcdef', ownership: 'owned', attested: true }], outputPath: 'C:/x' }],
      ['an executable', { name: 'x', role: 'train', sources: [{ sourceId: 'src_0123456789abcdef', ownership: 'owned', attested: true, executable: 'python.exe' }] }],
      ['trust_remote_code', { name: 'x', role: 'train', sources: [{ sourceId: 'src_0123456789abcdef', ownership: 'owned', attested: true }], options: { trust_remote_code: true } }],
      ['a raw folder path in place of an opaque id', { name: 'x', role: 'train', sources: [{ sourceId: 'C:\\Users\\someone\\project', ownership: 'owned', attested: true }] }],
      ['a traversal id', { name: 'x', role: 'train', sources: [{ sourceId: '../../etc', ownership: 'owned', attested: true }] }],
      ['an unknown role', { name: 'x', role: 'admin', sources: [{ sourceId: 'src_0123456789abcdef', ownership: 'owned', attested: true }] }],
      ['no sources', { name: 'x', role: 'train', sources: [] }],
      ['a name with a path separator', { name: '..\\evil', role: 'train', sources: [{ sourceId: 'src_0123456789abcdef', ownership: 'owned', attested: true }] }]
    ]) { const r = await call('datasetImport', payload); t.ok('datasetImport rejects ' + label, r.ok === false && r.code === 'BAD_REQUEST'); }
    t.equal('jobCreate rejects a command field', (await call('jobCreate', { experimentName: 'x', baseModelId: 'qwen3.5-9b', datasetId: 'ds_0123456789abcdef', command: 'rm -rf /' })).code, 'BAD_REQUEST');
    t.equal('jobCreate rejects a bad dataset id', (await call('jobCreate', { experimentName: 'x', baseModelId: 'qwen3.5-9b', datasetId: 'nope' })).code, 'BAD_REQUEST');
    t.equal('setEnabled rejects a non-boolean', (await call('setEnabled', { enabled: 'yes' })).code, 'BAD_REQUEST');
    t.equal('setEnabled rejects extra fields', (await call('setEnabled', { enabled: true, cwd: 'C:/' })).code, 'BAD_REQUEST');
    t.equal('a non-object payload is rejected', (await call('audit', 'string')).code, 'BAD_REQUEST');
    t.equal('an array payload is rejected', (await call('audit', [])).code, 'BAD_REQUEST');
    t.equal('audit limit above 500 is rejected', (await call('audit', { limit: 5000 })).code, 'BAD_REQUEST');
    const hostile = JSON.parse('{"enabled":true,"__proto__":{"polluted":1}}');
    t.equal('a __proto__ key is rejected as an unknown property', (await call('setEnabled', hostile)).code, 'BAD_REQUEST');
    t.equal('...and nothing was polluted', ({}).polluted, undefined);

    // ---------------- responses: validated and free of paths ----------------
    const cap = await call('capability', { device: 'cpu' });
    t.ok('capability answers: not allowed on the dev host fixture, with BLOCKED_RESOURCE and remediation', cap.ok && cap.allowed === false && cap.code === 'BLOCKED_RESOURCE' && cap.remediation.length >= 3);
    // a handler that tried to leak a path would be stopped by the response check
    const leaky = ipc.makeHandler('datasetGet', { enabled: () => true, datasetGet: async () => ({ dataset: { name: 'x', manifest_rel_path: 'a/b' } }) }, false);
    t.equal('a response that carries a path-like field is blocked as BAD_RESPONSE', (await leaky(good, { datasetId: 'ds_0123456789abcdef' })).code, 'BAD_RESPONSE');
    const errH = ipc.makeHandler('datasetGet', { enabled: () => true, datasetGet: async () => { throw new Error('ENOENT C:\\Users\\victim\\secret.txt'); } }, false);
    const er = await errH(good, { datasetId: 'ds_0123456789abcdef' });
    t.ok('an error message never carries a path to the page', er.ok === false && !/victim|C:\\/.test(er.error));

    // ---------------- flag off ----------------
    studio.setEnabled(false);
    for (const ch of ['capability', 'baseModels', 'jobs', 'audit', 'datasets', 'datasetSources', 'datasetPickSource']) t.equal(ch + ' is refused while the flag is off', (await call(ch, {})).code, 'MODEL_STUDIO_DISABLED');
    t.equal('status still answers while off (so the page can show the switch)', (await call('status', {})).enabled, false);
    studio.internal.close();
  } finally { rm(dir); }

  // ---------------- main.js and preload.js wiring ----------------
  const main = read('electron/main.js'); const lines = main.split('\n');
  const installAt = lines.findIndex((l) => /ipcGuard\.install\(ipcMain/.test(l));
  const regAt = lines.findIndex((l) => /ipc\.register\(\(channel, fn\) => ipcMain\.handle\(channel, fn\), modelStudio\)/.test(l));
  t.ok('main.js registers Model Studio inside registerIpc AFTER the sender guard is installed', installAt >= 0 && regAt > installAt);
  t.ok('the main process owns the flag in desktop-state.json (default off) and the folder dialog', /modelStudioEnabled/.test(main) && /showOpenDialog\(win/.test(main) && !/modelStudioEnabled'\) !== false/.test(main));
  const modelstudioFiles = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.js')) modelstudioFiles.push(p); } })(path.join(ROOT, 'electron', 'lib', 'modelstudio'));
  t.ok('no Model Studio file touches ipcMain handle/on/once (registration is by the injected, guarded function only)', modelstudioFiles.every((f) => !/ipcMain\s*\.\s*(handle|on|once|handleOnce|addListener|prependListener)\s*\(/.test(fs.readFileSync(f, 'utf8'))));
  const code = (f) => fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');   // comments may talk about processes; code may not
  t.ok('no Model Studio file imports child_process, utilityProcess, a socket or fetch: processes start only through the injected launcher, which main.js supplies', modelstudioFiles.every((f) => !/child_process|require\(['"](?:net|http|https|dgram|tls|worker_threads)['"]\)|\bfetch\(|utilityProcess|execFile|spawn\(|\bfork\(/.test(code(f))));
  const preload = read('electron/preload.js');
  const preloadChannels = [...preload.matchAll(/'(modelstudio:[A-Za-z]+)'/g)].map((m) => m[1]);
  t.deepEqual('the preload bridge exposes exactly the registered channels', [...new Set(preloadChannels)].sort(), ipc.CHANNELS.slice().sort());
  t.ok('window.desktop.modelStudio exists in the preload and offers no spawn/exec/write/path method', /modelStudio: \{/.test(preload) && !/modelStudio: \{[\s\S]*?(spawn|exec|run|write|openPath|setPath|outputDir)[\s\S]*?\n  \},/.test(preload.slice(preload.indexOf('modelStudio: {'), preload.indexOf('hermes: {'))));

  // ---------------- packaged build includes the new files ----------------
  const pkg = JSON.parse(read('package.json'));
  const patterns = pkg.build.files;
  const included = (rel) => { let inc = false; for (const p of patterns) { const neg = p.startsWith('!'); if (path.matchesGlob(rel, neg ? p.slice(1) : p)) inc = !neg; } return inc; };
  const mustShip = ['electron/lib/modelstudio/controller.js', 'electron/lib/modelstudio/ipc.js', 'electron/lib/modelstudio/policy.js', 'electron/lib/modelstudio/model-registry.js', 'electron/lib/modelstudio/migrations.js', 'electron/lib/modelstudio/experiment-store.js', 'electron/lib/modelstudio/artifact-store.js', 'electron/lib/modelstudio/audit.js', 'electron/lib/modelstudio/schemas/dataset-example.schema.json', 'electron/lib/modelstudio/schemas/dataset-manifest.schema.json', 'dist/app.modelstudio.js', 'dist/modelstudio/view.js'];
  for (const f of mustShip) t.ok('build.files ships ' + f, fs.existsSync(path.join(ROOT, f)) && included(f));
  t.ok('every file under electron/lib/modelstudio and dist/modelstudio is covered by build.files', (function () { const all = []; (function w(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) w(p); else all.push(path.relative(ROOT, p).split(path.sep).join('/')); } })(path.join(ROOT, 'electron/lib/modelstudio')); (function w(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) w(p); else all.push(path.relative(ROOT, p).split(path.sep).join('/')); } })(path.join(ROOT, 'dist/modelstudio')); return all.length > 15 && all.every(included); })());
  t.ok('node:sqlite needs no native module, so nothing was added to dependencies/asarUnpack for it', !Object.keys(pkg.dependencies).some((d) => /sqlite/i.test(d)) && !pkg.build.asarUnpack.some((a) => /sqlite/i.test(a)));
  t.ok('the dev dependency set was not changed by this work (no new package)', Object.keys(pkg.dependencies).length === 9 && JSON.stringify(Object.keys(pkg.dependencies)) === JSON.stringify(Object.keys(JSON.parse(require('child_process').execFileSync('git', ['show', 'HEAD:package.json'], { cwd: ROOT, encoding: 'utf8' })).dependencies)));

  // ---------------- page wiring ----------------
  const html = read('dist/index.html');
  const iView = html.indexOf('modelstudio/view.js'), iApp = html.indexOf('app.modelstudio.js'), iSov = html.indexOf('app.sovereign.js');
  t.ok('index.html loads view.js then app.modelstudio.js, after app.sovereign.js', iSov > 0 && iView > iSov && iApp > iView && fs.existsSync(path.join(ROOT, 'dist/modelstudio/view.js')));
  t.ok('app.js renders the modelstudio screen only through window.renderModelStudio (otherwise unchanged fall-through)', /screen === 'modelstudio' && window\.renderModelStudio\) html = window\.renderModelStudio\(\)/.test(read('dist/app.js')));

  // ---------------- UI behaviour: flag off adds nothing; flag on adds one rail button and the screen ----------------
  function page(enabled) {
    const calls = []; const listeners = {};
    const rail = '<div id="rail"><nav class="cs-rail" id="railInner"><button data-screen="welcome"></button><div style="flex:1"></div><button data-screen="settings"></button></nav></div>';
    const win = { S: { screen: 'welcome' }, __MS_TEST: true, desktop: { modelStudio: {
      status: async () => ({ ok: true, enabled }), setEnabled: async (on) => { calls.push(['setEnabled', on]); enabled = on; return { ok: true, enabled: on }; },
      capability: async () => ({ ok: true, host: { cpu: 'Ryzen', ramGB: 32, gpu: 'Radeon' }, classification: { tiers: [{ label: 'bf16 LoRA, 9B-class model', capable: false }] }, allowed: false, remediation: ['Needs a 24 GB NVIDIA GPU.'] }),
      datasets: async () => ({ ok: true, datasets: [{ dataset_id: 'ds_0123456789abcdef', name: '<img src=x onerror=1>', role: 'train', example_count: 3, splits: { train: 3 } }] }),
      jobs: async () => ({ ok: true, jobs: [
        { job_id: 'job_0000000000000001', state: 'BLOCKED', block_code: 'BLOCKED_RESOURCE', block_reason: 'no CUDA GPU <b>x</b>', adapter: 'lora-bf16', progress: 0 },
        { job_id: 'job_0000000000000002', state: 'BLOCKED', block_code: 'BLOCKED_PERMISSION', block_reason: 'missing approval', adapter: 'mock', progress: 0 },
        { job_id: 'job_0000000000000003', state: 'FAILED', block_code: 'OUTPUT_INVALID', block_reason: 'bad output', adapter: 'mock', progress: 0.4 },
        { job_id: 'job_0000000000000004', state: 'COMPLETED', block_code: null, block_reason: null, adapter: 'mock', progress: 1 },
        { job_id: 'job_0000000000000005', state: 'RUNNING', block_code: null, block_reason: null, adapter: 'mock', progress: 0.5 },
        { job_id: 'job_0000000000000006', state: 'RECOVERABLE', block_code: 'WORKER_CRASH', block_reason: 'crashed', adapter: 'mock', progress: 0.3 }] }) } },
      renderSettings: () => '<div class="card"><h3>Integrations</h3></div></div>', renderAll: () => { calls.push(['renderAll']); }, renderRail: () => rail };
    const doc = { addEventListener: (k, f) => { listeners[k] = f; }, getElementById: () => null, createElement: () => ({}), head: { appendChild() {} } };
    const ctx = vm.createContext({ window: win, S: win.S, document: doc, setTimeout, setInterval: () => 0, console });
    win.window = win;
    vm.runInContext(read('dist/modelstudio/view.js'), ctx);
    vm.runInContext(read('dist/app.modelstudio.js'), ctx);
    return { win, calls, ctx };
  }
  const off = page(false);
  await new Promise((r) => setTimeout(r, 30));
  t.equal('flag OFF: the rail is byte-for-byte what the app rendered', off.win.renderRail(), '<div id="rail"><nav class="cs-rail" id="railInner"><button data-screen="welcome"></button><div style="flex:1"></div><button data-screen="settings"></button></nav></div>');
  t.ok('flag OFF: no Model Studio screen content is produced', /turned off/.test(off.win.renderModelStudio()) && !/Choose a folder/.test(off.win.renderModelStudio()));
  t.ok('flag OFF: the only addition is one Settings card, unchecked', /id="msSettingsCard"/.test(off.win.renderSettings()) && !/data-ms="toggle" checked/.test(off.win.renderSettings()));
  const on = page(true);
  await new Promise((r) => setTimeout(r, 30));
  t.ok('flag ON: one rail button appears, before the spacer', /data-screen="modelstudio"/.test(on.win.renderRail()) && on.win.renderRail().indexOf('modelstudio') < on.win.renderRail().indexOf('flex:1'));
  const screen = on.win.renderModelStudio();
  t.ok('flag ON: the screen states plainly that there is no training', /NOT available in this build/.test(screen) && /not operating-system isolation/.test(screen));
  t.ok('flag ON: the screen reports this computer as not capable, with the remediation', /Not capable of fine-tuning a 9B model/.test(screen) && /24 GB NVIDIA GPU/.test(screen));
  t.ok('flag ON: dataset names are HTML-escaped', !/<img src=x/.test(screen) && /&lt;img src=x/.test(screen));
  t.ok('the screen has no control that starts REAL training (only "Check and prepare" for the mock worker)', !/data-ms="(train|run)"/.test(screen) && !/Start training/i.test(screen) && /data-ms="prepare"/.test(screen) && /NOT available in this build/.test(screen) && /does not train, loads no model and downloads nothing/.test(screen));
  // Training Jobs panel: the four outcomes the task names must look different, and job text is escaped
  t.ok('Training Jobs: BLOCKED_RESOURCE and BLOCKED_PERMISSION have different labels and classes', /Blocked: not enough resources/.test(screen) && /Blocked: approval missing/.test(screen) && /ms-bl-blocked_resource/.test(screen) && /ms-bl-blocked_permission/.test(screen));
  t.ok('Training Jobs: FAILED, COMPLETED and an interrupted job are labelled distinctly', /Failed: OUTPUT_INVALID/.test(screen) && />Completed</.test(screen) && /Interrupted \(can resume\)/.test(screen) && /ms-st-failed/.test(screen) && /ms-st-completed/.test(screen));
  t.ok('Training Jobs: progress bars carry the percentage, running jobs get Cancel, interrupted jobs get Resume', /aria-valuenow="50"/.test(screen) && /data-ms="cancel" data-id="job_0000000000000005"/.test(screen) && /data-ms="resume" data-id="job_0000000000000006"/.test(screen) && !/data-ms="cancel" data-id="job_0000000000000004"/.test(screen));
  t.ok('Training Jobs: block reasons from the main process are escaped', !/<b>x<\/b>/.test(screen) && /&lt;b&gt;x&lt;\/b&gt;/.test(screen));
  t.ok('Training Jobs: the UI offers no way to type a path, a program or an output folder', !/id="msJob(Path|Exe|Output|Script|Cmd)/.test(screen) && /id="msJobSteps"/.test(screen));

  // ---------------- Model Studio is not an agent tool ----------------
  const agentFiles = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === 'node_modules' || e.name === 'eval-data') continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|json|md)$/.test(e.name) && fs.statSync(p).size < 4e6) agentFiles.push(p); } })(path.join(ROOT, 'agents'));
  for (const f of ['dist/app.chat.js', 'dist/app.chat.agent.js', 'dist/engine.nagent.js', 'electron/lib/sovereign-manager.js', 'electron/lib/builder-bridge.js', 'electron/lib/mcp.js', 'electron/lib/cmdpolicy.js', 'dist/app.sovereign.js', 'dist/app.builder.js']) if (fs.existsSync(path.join(ROOT, f))) agentFiles.push(path.join(ROOT, f));
  const offenders = agentFiles.filter((f) => /modelstudio|modelStudio|model-studio|Model Studio/.test(fs.readFileSync(f, 'utf8')));
  t.deepEqual('no agent, agent tool list, MCP bridge or command policy mentions Model Studio (' + agentFiles.length + ' files scanned)', offenders.map((f) => path.relative(ROOT, f)), []);
};

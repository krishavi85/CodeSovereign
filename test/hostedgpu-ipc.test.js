'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const guard = require('../electron/lib/ipc-guard');
const { create, ipc } = require('../electron/lib/hosted-gpu');
const { setup, fakeCli, code } = require('./hostedgpu-common');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const NAMES = ['status', 'setEnabled', 'refreshAccount', 'pickCli', 'pickPrompts', 'prepare', 'approveAndSubmit', 'runLocal', 'cancelLocal', 'discard', 'resolveUnknown', 'deleteRemote', 'jobs', 'job', 'results', 'exportResults', 'openOnKaggle'];

module.exports = async function (t) {
  const opened = []; const chosen = { exe: null, save: null, cliPath: null };
  const s = setup({ off: true, deps: { pickExe: async () => chosen.exe, setCliPath: (p) => { chosen.cliPath = p; }, pickSavePath: async () => chosen.save, openExternal: async (u) => { opened.push(u); } } });
  const handlers = {}; const ipcMain = { handle: (c, f) => { handlers[c] = f; }, on() {} };
  const RENDERER = path.join(ROOT, 'dist', 'index.html'); guard.install(ipcMain, guard.makeTrust(RENDERER), () => {});
  const channels = ipc.register((c, fn) => ipcMain.handle(c, fn), s.gpu);
  t.equal('hosted-gpu: create is exported', typeof create, 'function');
  t.deepEqual('hosted-gpu ipc: the channels', channels, NAMES.map((n) => 'hostedgpu:' + n));
  t.deepEqual('hosted-gpu ipc: all through the guarded handle', Object.keys(handlers).sort(), channels.slice().sort());
  const good = { senderFrame: { url: pathToFileURL(RENDERER).href, parent: null } };
  const evil = { senderFrame: { url: 'https://evil.example/x.html', parent: null } };
  let refused = 0; for (const ch of channels) { try { await handlers[ch](evil, {}); } catch (_) { refused++; } }
  t.equal('hosted-gpu ipc: a foreign page is refused on every channel', refused, channels.length);
  const call = (n, p) => handlers['hostedgpu:' + n](good, p);

  t.equal('hosted-gpu ipc: status works while off', (await call('status')).enabled, false);
  const JOB = 'gjob_0123456789abcdef';
  const sample = { refreshAccount: {}, pickCli: {}, pickPrompts: {}, prepare: { sourceId: 'gsrc_0123456789abcdef', model: 'qwen3.5:9b', minutes: 30, maxOutputTokens: 5 }, approveAndSubmit: { jobId: JOB, decision: 'granted' }, jobs: {} };
  for (const n of NAMES.slice(2)) t.equal('hosted-gpu ipc: ' + n + ' refuses while off', (await call(n, sample[n] || { jobId: JOB })).code, 'HOSTED_GPU_DISABLED');
  t.equal('hosted-gpu ipc: switch on', (await call('setEnabled', { enabled: true })).enabled, true);

  for (const [n, p] of [['status', { x: 1 }], ['setEnabled', {}], ['job', { jobId: '../x' }], ['job', { jobId: JOB, extra: 1 }], ['prepare', { sourceId: 'gsrc_0123456789abcdef', model: 'qwen3.5:9b', path: 'C:/x' }], ['prepare', { sourceId: 'C:\\x', model: 'qwen3.5:9b' }],
    ['prepare', { sourceId: 'gsrc_0123456789abcdef', model: 'a b; rm' }], ['approveAndSubmit', { jobId: JOB, decision: 'yes' }], ['approveAndSubmit', { jobId: JOB, decision: 'granted', approved: true }], ['pickCli', { exe: 'C:/x.exe' }], ['exportResults', { jobId: JOB, path: 'C:/x' }]]) {
    t.equal('hosted-gpu ipc: ' + n + ' rejects ' + JSON.stringify(p).slice(0, 60), (await call(n, p)).code, 'BAD_REQUEST');
  }
  const leaky = {}; ipc.register((c, fn) => { leaky[c] = fn; }, Object.assign({}, s.gpu, { enabled: () => true, jobs: () => ({ jobs: [{ dir: 'C:/secret' }] }) }));
  t.equal('hosted-gpu ipc: a response naming a path is stopped', (await leaky['hostedgpu:jobs'](good, {})).code, 'BAD_RESPONSE');

  // a full round trip: pick, prepare, submit, open, export
  const picked = await call('pickPrompts', {});
  t.deepEqual('hosted-gpu ipc: pick', [picked.ok, picked.sourceName], [true, 'my prompts.json']);
  const prepared = await call('prepare', { sourceId: picked.sourceId, model: 'qwen3.5:9b', minutes: 30, maxOutputTokens: 64 });
  t.ok('hosted-gpu ipc: prepare', prepared.ok === true && /^gjob_/.test(prepared.jobId));
  const jobId = prepared.jobId;
  t.equal('hosted-gpu ipc: nothing to open before submission', (await call('openOnKaggle', { jobId })).code, 'ILLEGAL_STATE');
  t.equal('hosted-gpu ipc: submit', (await call('approveAndSubmit', { jobId, decision: 'granted' })).state, 'QUEUED');
  const detail = await call('job', { jobId });
  t.ok('hosted-gpu ipc: job detail passes the response check', detail.ok === true && detail.job.prompts.length === 2);
  t.equal('hosted-gpu ipc: list', (await call('jobs', {})).jobs.length, 1);
  t.equal('hosted-gpu ipc: account', (await call('refreshAccount', {})).owner, 'someone');
  await call('openOnKaggle', { jobId });
  t.deepEqual('hosted-gpu ipc: only the job\'s Kaggle page is opened', opened, ['https://www.kaggle.com/code/someone/codesovereign-job-' + jobId.slice(5, 13)]);

  t.equal('hosted-gpu export: nothing to export yet', (await call('exportResults', { jobId })).code, 'NO_RESULTS');
  fs.writeFileSync(path.join(s.dataDir, 'files', 'jobs', jobId, 'results.json'), JSON.stringify({ answers: [{ index: 0, text: 'hi' }] }));
  t.equal('hosted-gpu export: cancelled dialog writes nothing', (await call('exportResults', { jobId })).saved, false);
  chosen.save = path.join(s.root, 'out.json');
  const exported = await call('exportResults', { jobId });
  const written = JSON.parse(fs.readFileSync(chosen.save, 'utf8'));
  t.deepEqual('hosted-gpu export: writes to the dialog\'s path only and returns no path', [exported.saved, written.job.jobId, written.prompts.length, written.results.answers[0].text, JSON.stringify(exported).includes('out.json')], [true, jobId, 2, 'hi', false]);

  chosen.exe = path.join(s.root, 'evil.exe');
  t.equal('hosted-gpu pickCli: only a program named kaggle', (await call('pickCli', {})).code, 'BAD_REQUEST');
  t.equal('hosted-gpu pickCli: ... nothing stored', chosen.cliPath, null);
  chosen.exe = path.join(s.root, 'kaggle.exe');
  t.equal('hosted-gpu pickCli: accepted', (await call('pickCli', {})).chosen, true);
  t.equal('hosted-gpu pickCli: stored', chosen.cliPath, chosen.exe);
  s.done();

  const preload = read('electron/preload.js'); const main = read('electron/main.js');
  for (const n of NAMES) t.ok('hosted-gpu preload: ' + n, preload.includes("'hostedgpu:" + n + "'"));
  t.ok('hosted-gpu main: wired behind its own flag', /hostedGpuEnabled/.test(main) && /lib\/hosted-gpu'\)\.ipc\.register/.test(main) && /'hostedgpu'\)/.test(main));
  const agents = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/\.js$/.test(e.name)) agents.push(f); } };
  walk(path.join(ROOT, 'agents'));
  t.ok('hosted-gpu: no agent can reach it', agents.every((f) => !/hosted-?gpu/i.test(fs.readFileSync(f, 'utf8'))));
};

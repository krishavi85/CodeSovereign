'use strict';
const fs = require('fs');
const path = require('path');
const { setup, fakeCli, code } = require('./hostedgpu-common');
const { createApprovals } = require('../electron/lib/modelstudio/approvals');
const { openStore } = require('../electron/lib/hosted-gpu/store');

module.exports = async (t) => {
  // off: nothing runs, nothing is created
  const off = setup({ off: true });
  for (const [name, fn] of [['refreshAccount', () => off.gpu.refreshAccount()], ['pickPrompts', () => off.gpu.pickPrompts()], ['prepare', () => off.gpu.prepare({})], ['approveAndSubmit', () => off.gpu.approveAndSubmit('x', 'granted')], ['discard', () => off.gpu.discard('x')], ['jobs', () => off.gpu.jobs()], ['job', () => off.gpu.job('x')]]) {
    t.equal('hosted-gpu off: ' + name + ' refuses', await code(async () => fn()), 'HOSTED_GPU_DISABLED');
  }
  t.equal('hosted-gpu off: status still answers', off.gpu.status().enabled, false);
  t.ok('hosted-gpu off: no data folder', !fs.existsSync(off.dataDir));
  t.equal('hosted-gpu off: the CLI is never called', off.cli.calls.length, 0);
  off.done();

  const a = setup();
  const src = await a.gpu.pickPrompts();
  t.deepEqual('hosted-gpu pick: name and prompts, never a path', [src.sourceName, src.prompts, JSON.stringify(src).includes(a.root.replace(/\\/g, '\\\\'))], ['my prompts.json', a.prompts, false]);
  const base = { sourceId: src.sourceId, model: 'qwen3.5:9b', minutes: 30, maxOutputTokens: 64 };
  t.equal('hosted-gpu prepare: a disabled model', await code(() => a.gpu.prepare(Object.assign({}, base, { model: 'gpt-oss:20b' }))), 'BAD_MODEL');
  t.equal('hosted-gpu prepare: an unknown model', await code(() => a.gpu.prepare(Object.assign({}, base, { model: 'nope' }))), 'BAD_MODEL');
  for (const bad of [{ minutes: 14 }, { minutes: 121 }, { minutes: 30.5 }, { maxOutputTokens: 0 }, { maxOutputTokens: 1025 }]) {
    t.equal('hosted-gpu prepare: refused ' + JSON.stringify(bad), await code(() => a.gpu.prepare(Object.assign({}, base, bad))), 'BAD_REQUEST');
  }
  const jobId = (await a.gpu.prepare(base)).jobId;
  t.equal('hosted-gpu prepare: no CLI call yet', a.cli.calls.length, 0);

  a.answers.value = false;
  const declined = await a.gpu.approveAndSubmit(jobId, 'granted');
  t.deepEqual('hosted-gpu approve: a declined dialog changes nothing', [declined.decided, declined.state, a.cli.count('push')], ['declined', 'PREPARED', 0]);
  const denied = await a.gpu.approveAndSubmit(jobId, 'denied');
  t.deepEqual('hosted-gpu approve: a denial changes nothing', [denied.decided, a.cli.count('push')], ['denied', 0]);
  a.answers.value = true;
  const ok = await a.gpu.approveAndSubmit(jobId, 'granted');
  t.deepEqual('hosted-gpu approve: one push, queued', [ok.decided, ok.state, a.cli.count('push')], ['granted', 'QUEUED', 1]);
  const job = a.gpu.job(jobId).job;
  t.deepEqual('hosted-gpu approve: what ran is recorded', [job.target, job.testDouble, job.owner, job.slug, job.minutes], ['kaggle', true, 'someone', 'codesovereign-job-' + jobId.slice(5, 13), 30]);
  t.deepEqual('hosted-gpu job: prompts are returned', job.prompts, a.prompts);
  const dialog = a.dialogs[a.dialogs.length - 1];
  t.deepEqual('hosted-gpu dialog: wording', [dialog.title, dialog.message], ['Approve Kaggle upload?', 'Approve this ONE upload with exactly these settings?']);
  for (const wanted of ['someone', 'qwen3.5:9b', '2 prompts', '30 minutes', 'private notebook, internet on', 'cannot be cancelled from this app', 'first made-up prompt']) {
    t.ok('hosted-gpu dialog: states ' + wanted, dialog.detail.includes(wanted));
  }
  const pushed = a.cli.calls.find((c) => c[0] === 'push');
  t.ok('hosted-gpu package: the pushed folder holds exactly the two files', JSON.stringify(fs.readdirSync(pushed[1]).sort()) === '["kernel-metadata.json","runner.py"]');
  t.equal('hosted-gpu approve: cannot submit twice', await code(() => a.gpu.approveAndSubmit(jobId, 'granted')), 'ILLEGAL_STATE');
  const second = await a.prepare();
  t.equal('hosted-gpu approve: one active Kaggle job at a time', await code(() => a.gpu.approveAndSubmit(second, 'granted')), 'JOB_ACTIVE');
  t.equal('hosted-gpu discard: a prepared job', a.gpu.discard(second).state, 'DISCARDED');

  const events = a.gpu.internal.store().audit.tail(100);
  const actions = events.map((e) => e.action);
  for (const wanted of ['hostedgpu.job.prepare', 'hostedgpu.job.submit', 'hostedgpu.job.state', 'approval.granted']) t.ok('hosted-gpu audit: ' + wanted, actions.includes(wanted));
  t.ok('hosted-gpu audit: no prompt text', !JSON.stringify(events).includes('made-up prompt'));
  a.gpu.setEnabled(false); a.gpu.setEnabled(true);
  t.ok('hosted-gpu audit: the switch is recorded', a.gpu.internal.store().audit.tail(5).some((e) => e.action === 'hostedgpu.flag.set'));
  a.done();

  // what changes between the dialog and the push stops the upload
  for (const [label, change] of [
    ['the script changed on disk', (s, id) => { fs.appendFileSync(path.join(s.dataDir, 'files', 'jobs', id, 'package', 'runner.py'), '\n# edited\n'); }],
    ['the metadata changed on disk', (s, id) => { fs.appendFileSync(path.join(s.dataDir, 'files', 'jobs', id, 'package', 'kernel-metadata.json'), ' '); }],
    ['an extra file appeared', (s, id) => { fs.writeFileSync(path.join(s.dataDir, 'files', 'jobs', id, 'package', 'extra.txt'), 'x'); }],
    ['the account changed', (s) => { s.cli.state.owner = 'somebodyelse'; }]
  ]) {
    const s = setup(); const id = await s.prepare();
    s.answers.during = () => change(s, id);
    t.equal('hosted-gpu approve: ' + label + ' -> CHANGED', await code(() => s.gpu.approveAndSubmit(id, 'granted')), 'CHANGED');
    t.deepEqual('hosted-gpu approve: ... and nothing is pushed', [s.cli.count('push'), s.gpu.job(id).job.state], [0, 'PREPARED']);
    s.done();
  }

  for (const [label, cliOver, expected] of [['not enough quota', { hours: 0.4 }, 'QUOTA'], ['unreadable quota', { throws: { quota: 'QUOTA_UNREADABLE' } }, 'QUOTA'], ['signed out', { throws: { account: 'SIGNED_OUT' } }, 'SIGNED_OUT']]) {
    const s = setup({ cli: fakeCli(cliOver) }); const id = await s.prepare();
    t.equal('hosted-gpu approve: ' + label, await code(() => s.gpu.approveAndSubmit(id, 'granted')), expected);
    t.deepEqual('hosted-gpu approve: ... no dialog, no push, still prepared', [s.dialogs.length, s.cli.count('push'), s.gpu.job(id).job.state], [0, 0, 'PREPARED']);
    if (label === 'signed out') t.equal('hosted-gpu approve: ... the panel is told to sign in', s.gpu.status().signIn, 'needed');
    s.done();
  }

  for (const [label, cliOver, state] of [['a rejected push', { push: 'rejected' }, 'FAILED'], ['an unclear push', { push: 'unknown' }, 'SUBMIT_UNKNOWN'], ['signed out at push time', { throws: { push: 'SIGNED_OUT' } }, 'FAILED']]) {
    const s = setup({ cli: fakeCli(cliOver) }); const id = await s.prepare();
    t.equal('hosted-gpu push: ' + label, (await s.gpu.approveAndSubmit(id, 'granted')).state, state);
    t.equal('hosted-gpu push: ... never retried', s.cli.count('push'), 1);
    s.done();
  }

  const c = setup(); const one = await c.prepare();
  const both = await Promise.all([code(() => c.gpu.approveAndSubmit(one, 'granted')), code(() => c.gpu.approveAndSubmit(one, 'granted'))]);
  t.deepEqual('hosted-gpu approve: two clicks push once', [c.cli.count('push'), both.filter((x) => x === 'NONE').length], [1, 1]);
  c.done();

  const x = setup(); const late = await x.prepare();
  x.answers.during = () => { x.flag.set(false); };
  t.equal('hosted-gpu approve: switching off while the dialog is open stops it', await code(() => x.gpu.approveAndSubmit(late, 'granted')), 'HOSTED_GPU_DISABLED');
  t.equal('hosted-gpu approve: ... nothing pushed', x.cli.count('push'), 0);
  x.done();

  // wording of the other approval kinds is unchanged
  const s = openStore(':memory:');
  const seen = [];
  const approvals = createApprovals({ db: s.db, audit: s.audit, confirm: async (d) => { seen.push(d.title); return false; } });
  for (const scope of ['dual_run', 'learning_egress', 'training_data_access']) {
    const params = { purpose: scope, datasetName: 'd', datasetId: 'x', datasetManifestHash: 'h'.repeat(64), datasetExamples: 1, summaries: { [scope]: 'y' } };
    await approvals.decide(approvals.prepare(params, [scope]).paramsHash, 'granted');
  }
  t.deepEqual('hosted-gpu: existing dialog titles are unchanged', seen, ['Approve Dual-Brain request?', 'Approve learning permission?', 'Approve training job permissions?']);
  s.close();
};

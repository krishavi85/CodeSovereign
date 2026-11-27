'use strict';
const fs = require('fs');
const path = require('path');
const { setup, fakeCli, code } = require('./hostedgpu-common');

// what the fake Kaggle "downloads": a results.json built from the job the controller is waiting for
function resultsFor(s, id, over) {
  return (dir) => {
    const job = s.gpu.internal.store().get(id);
    const body = Object.assign({ schema: 1, jobId: id, inputSha256: job.inputSha256, status: 'ok', error: '', model: job.model, digest: '56671c2ab938', ollamaVersion: '0.40.18', gpus: ['Tesla T4, 15360 MiB, 0 MiB'], timings: { install: 60 }, answers: [0, 1].map((index) => ({ index, text: 'answer ' + index, outputTokens: 5, seconds: 2, cutOff: false })) }, over || {});
    fs.writeFileSync(path.join(dir, 'results.json'), typeof over === 'string' ? over : JSON.stringify(body));
  };
}
async function submitted(cliOver) {
  const s = setup({ cli: fakeCli(cliOver) });
  const id = await s.prepare();
  await s.gpu.approveAndSubmit(id, 'granted');
  return { s, id, job: () => s.gpu.job(id).job };
}

module.exports = async (t) => {
  const a = await submitted({ status: ['QUEUED', 'RUNNING', 'COMPLETE'] });
  a.s.cli.state.files = resultsFor(a.s, a.id);
  await a.s.gpu.tick(); t.equal('hosted-gpu monitor: still queued', a.job().state, 'QUEUED');
  await a.s.gpu.tick(); t.equal('hosted-gpu monitor: running', a.job().state, 'RUNNING');
  await a.s.gpu.tick(); t.deepEqual('hosted-gpu monitor: completed', [a.job().state, a.job().remoteStatus, a.job().partial], ['COMPLETED', 'COMPLETE', false]);
  const res = a.s.gpu.results(a.id);
  t.deepEqual('hosted-gpu monitor: validated results', [res.partial, res.results.answers.length, res.results.gpus[0].slice(0, 8)], [false, 2, 'Tesla T4']);
  t.match('hosted-gpu monitor: the Kaggle log is kept', a.job().log, /kaggle log/);
  const names = a.s.gpu.internal.store().audit.tail(100).map((e) => e.action);
  t.ok('hosted-gpu audit: download and validation', names.includes('hostedgpu.job.download') && names.includes('hostedgpu.job.validate'));
  const store = a.s.gpu.internal.store();
  const parses = (text) => { try { JSON.parse(text); return true; } catch (_) { return false; } };
  const unreadable = () => store.db.all('SELECT action, detail_json FROM audit_events ORDER BY seq').filter((r) => !parses(r.detail_json)).map((r) => r.action + ' ' + r.detail_json);
  t.deepEqual('hosted-gpu audit: every entry is readable JSON', unreadable(), []);
  t.deepEqual('hosted-gpu audit: what the app did by itself is recorded as system', store.audit.tail(100).filter((e) => e.action === 'hostedgpu.job.download' || e.action === 'hostedgpu.job.validate').map((e) => e.actor), ['system', 'system']);
  store.audit.append('system', 'test.undefined', 'job', a.id, { gone: undefined, list: [undefined, 1], kept: 'yes' });
  t.deepEqual('hosted-gpu audit: missing values do not break an entry', [store.audit.tail(1)[0].detail, store.audit.verify().ok], [{ kept: 'yes', list: [null, 1] }, true]);
  const before = a.s.cli.calls.length; await a.s.gpu.tick();
  t.equal('hosted-gpu monitor: nothing active, nothing asked', a.s.cli.calls.length, before);

  t.equal('hosted-gpu delete: declined changes nothing', (a.s.answers.value = false, (await a.s.gpu.deleteRemote(a.id)).deleted), false);
  t.equal('hosted-gpu delete: ... no remove call', a.s.cli.count('remove'), 0);
  a.s.answers.value = true;
  t.equal('hosted-gpu delete: approved', (await a.s.gpu.deleteRemote(a.id)).deleted, true);
  t.match('hosted-gpu delete: the dialog says it cannot be undone', a.s.dialogs[a.s.dialogs.length - 1].message + a.s.dialogs[a.s.dialogs.length - 1].detail, /cannot be undone/);
  t.deepEqual('hosted-gpu delete: recorded', [a.s.cli.count('remove'), a.job().remoteDeleted, a.job().state], [1, true, 'COMPLETED']);
  t.equal('hosted-gpu delete: not twice', await code(() => a.s.gpu.deleteRemote(a.id)), 'ILLEGAL_STATE');
  a.s.done();

  for (const status of ['ERROR', 'CANCEL_ACKNOWLEDGED']) {
    const b = await submitted({ status: [status] });
    t.equal('hosted-gpu delete: refused while running', await code(() => b.s.gpu.deleteRemote(b.id)), 'ILLEGAL_STATE');
    await b.s.gpu.tick();
    t.deepEqual('hosted-gpu monitor: ' + status + ' fails the job', [b.job().state, /kaggle log/.test(b.job().log)], ['FAILED', true]);
    b.s.done();
  }
  const odd = await submitted({ status: ['SOMETHING_NEW'] });
  await odd.s.gpu.tick();
  t.deepEqual('hosted-gpu monitor: an unknown status changes nothing but is shown', [odd.job().state, odd.job().remoteStatus], ['QUEUED', 'SOMETHING_NEW']);
  odd.s.done();

  for (const [label, over, expected] of [['no results file', null, 'MISSING_RESULTS'], ['broken file', 'oops{', 'BAD_JSON'], ['wrong job', { jobId: 'gjob_ffffffffffffffff' }, 'MISMATCH'], ['failed on Kaggle', { status: 'failed', error: 'no GPU', digest: '', answers: [] }, 'REMOTE_FAILED']]) {
    const c = await submitted({ status: ['COMPLETE'] });
    if (over !== null) c.s.cli.state.files = resultsFor(c.s, c.id, over);
    await c.s.gpu.tick();
    t.deepEqual('hosted-gpu monitor: ' + label, [c.job().state, c.job().error.split(':')[0], c.job().partial], ['FAILED', expected, false]);
    c.s.done();
  }
  const p = await submitted({ status: ['COMPLETE'] });
  p.s.cli.state.files = resultsFor(p.s, p.id, { status: 'partial', error: 'the time budget ran out', answers: [{ index: 0, text: 'only', outputTokens: 1, seconds: 1, cutOff: false }] });
  await p.s.gpu.tick();
  t.deepEqual('hosted-gpu monitor: partial results are a failure that keeps them', [p.job().state, p.job().partial, p.s.gpu.results(p.id).results.answers.length], ['FAILED', true, 1]);
  p.s.done();

  const r = await submitted({ status: ['RUNNING'], throws: { status: ['CLI_FAILED', 'CLI_FAILED'] } });
  await r.s.gpu.tick();
  t.deepEqual('hosted-gpu monitor: a read is retried', [r.s.cli.count('status'), r.job().state], [3, 'RUNNING']);
  r.s.cli.state.throws = { status: 'CLI_FAILED' };
  await r.s.gpu.tick();
  t.deepEqual('hosted-gpu monitor: at most three tries, state kept', [r.s.cli.count('status'), r.job().state], [6, 'RUNNING']);
  r.s.cli.state.throws = { status: 'SIGNED_OUT' };
  await r.s.gpu.tick();
  t.deepEqual('hosted-gpu monitor: signed out keeps the state', [r.s.cli.count('status'), r.job().state, r.s.gpu.status().signIn], [7, 'RUNNING', 'needed']);
  r.s.cli.state.throws = {}; r.s.cli.state.status = ['COMPLETE']; r.s.cli.state.files = resultsFor(r.s, r.id);
  await r.s.gpu.tick();
  t.equal('hosted-gpu monitor: and continues after sign-in', r.job().state, 'COMPLETED');
  r.s.done();

  const dl = await submitted({ status: ['COMPLETE'], throws: { output: 'CLI_FAILED' } });
  await dl.s.gpu.tick();
  t.equal('hosted-gpu monitor: a failed download stays DOWNLOADING', dl.job().state, 'DOWNLOADING');
  const stale = path.join(dl.s.dataDir, 'files', 'jobs', dl.id, 'download', 'stale.txt');
  fs.writeFileSync(stale, 'left over');
  dl.s.gpu.internal.close();
  const again = setup({ root: dl.s.root, cli: fakeCli({ status: ['COMPLETE'] }), flag: dl.s.flag, keep: true });
  again.cli.state.files = resultsFor(again, dl.id);
  await again.gpu.tick();
  t.deepEqual('hosted-gpu restart: a download is repeated into an emptied folder', [again.gpu.job(dl.id).job.state, fs.existsSync(stale), again.cli.count('push')], ['COMPLETED', false, 0]);
  again.done(); dl.s.done();

  // a job left in SUBMITTING by a crash is never pushed again
  for (const [label, cliOver, expected] of [['found on Kaggle', { status: ['RUNNING'] }, 'RUNNING'], ['not found', { throws: { status: 'CLI_FAILED' } }, 'SUBMIT_UNKNOWN']]) {
    const s = setup({ keep: true });
    const id = await s.prepare();
    s.gpu.internal.store().transition(id, 'SUBMITTING', { target: 'kaggle', owner: 'someone', slug: 'codesovereign-job-' + id.slice(5, 13) });
    s.gpu.internal.close();
    const next = setup({ root: s.root, cli: fakeCli(cliOver), flag: s.flag, keep: true });
    t.equal('hosted-gpu restart: SUBMITTING becomes SUBMIT_UNKNOWN', next.gpu.job(id).job.state, 'SUBMIT_UNKNOWN');
    await next.gpu.tick();
    t.deepEqual('hosted-gpu restart: ' + label + ', never pushed', [next.gpu.job(id).job.state, next.cli.count('push')], [expected, 0]);
    if (expected === 'SUBMIT_UNKNOWN') t.equal('hosted-gpu restart: the user can mark it failed', next.gpu.resolveUnknown(id).state, 'FAILED');
    else t.equal('hosted-gpu restart: only unknown jobs can be resolved', await code(async () => next.gpu.resolveUnknown(id)), 'ILLEGAL_STATE');
    next.done(); fs.rmSync(s.root, { recursive: true, force: true });
  }

  const o = await submitted({ status: ['QUEUED'] });
  await Promise.all([o.s.gpu.tick(), o.s.gpu.tick()]);
  t.equal('hosted-gpu monitor: overlapping ticks ask once', o.s.cli.count('status'), 1);
  o.s.gpu.setEnabled(false);
  await o.s.gpu.tick();
  t.equal('hosted-gpu monitor: switched off, nothing is asked', o.s.cli.count('status'), 1);
  o.s.done();

  // the timer drives tick while on, and stops when off
  const timed = setup({ deps: { pollMs: 10 }, cli: fakeCli({ status: ['QUEUED'] }) });
  timed.gpu.setEnabled(true);
  const tid = await timed.prepare(); await timed.gpu.approveAndSubmit(tid, 'granted');
  await new Promise((r) => setTimeout(r, 120));
  t.ok('hosted-gpu timer: checks status by itself', timed.cli.count('status') >= 1);
  timed.gpu.setEnabled(false);
  const seen = timed.cli.count('status');
  await new Promise((r) => setTimeout(r, 80));
  t.equal('hosted-gpu timer: stops when switched off', timed.cli.count('status'), seen);
  timed.done();
};

'use strict';
/* Findings of the whole-branch review, each reproduced before it was fixed. */
const fs = require('fs');
const path = require('path');
const { setup, fakeCli, code, fail } = require('./hostedgpu-common');
const { createKaggleCli } = require('../electron/lib/hosted-gpu/cli');

const cliSaying = (reply) => createKaggleCli({ exePath: () => 'kaggle', run: async () => Object.assign({ code: 0, stdout: '', stderr: '', timedOut: false }, reply) });
const DENIED = "Cannot access kernel 'someone/codesovereign-job-01234567' (Permission 'kernels.get' was denied). The most likely cause is a wrong kernel slug. The benchmark_task_slug returned by get_benchmark_leaderboard differs from the actual kernel slug, so use the slug from the notebook URL (kaggle.com/code/owner/KERNEL-SLUG), not from the leaderboard. It can also occur if the notebook is private.";

async function submitted(cliOver) {
  const s = setup({ cli: fakeCli(cliOver) });
  const id = await s.prepare();
  await s.gpu.approveAndSubmit(id, 'granted');
  return { s, id, job: () => s.gpu.job(id).job };
}
function partialResults(s, id, answers) {
  return (dir) => {
    const job = s.gpu.internal.store().get(id);
    fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({ schema: 1, jobId: id, inputSha256: job.inputSha256, status: answers === 2 ? 'ok' : 'partial', error: '', model: job.model, digest: '56671c2ab938', ollamaVersion: '0.40.18', gpus: ['Tesla T4'], timings: {}, answers: Array.from({ length: answers }, (_x, index) => ({ index, text: 'kept', outputTokens: 1, seconds: 1, cutOff: false })) }));
  };
}

module.exports = async (t) => {
  // 1. a push that may have reached Kaggle is never recorded as refused
  const push = async (reply) => (await cliSaying(reply).push('d', 30)).outcome;
  for (const [label, reply] of [
    ['a 502 from Kaggle', { code: 1, stderr: '502 Server Error: Bad Gateway for url: https://api.kaggle.com/v1/kernels.KernelsApiService/SaveKernel' }],
    ['a dropped connection', { code: 1, stderr: "ConnectionError: ('Connection aborted.', RemoteDisconnected('Remote end closed connection without response'))" }],
    ['an unexplained failure', { code: 1, stderr: 'Traceback: something failed' }]
  ]) t.equal('review push: ' + label + ' is unknown', await push(reply), 'unknown');
  for (const [label, reply] of [
    ['the CLI push error line', { stdout: 'Kernel push error: Maximum batch GPU session count of 2 reached.' }],
    ['a metadata check before sending', { code: 1, stderr: 'ValueError: Metadata file not found: kernel-metadata.json' }],
    ['an HTTP 4xx', { code: 1, stderr: '403 Client Error: Forbidden for url: https://api.kaggle.com/v1/x' }]
  ]) t.equal('review push: ' + label + ' is a refusal', await push(reply), 'rejected');

  // 2. "not found" is only said when Kaggle said it
  const notFound = async (reply) => { try { await cliSaying(reply).status('someone/codesovereign-job-01234567'); return null; } catch (e) { return !!e.notFound; } };
  t.equal('review status: the permission answer means not found, however long it is', await notFound({ code: 1, stderr: DENIED }), true);
  t.equal('review status: a 404 means not found', await notFound({ code: 1, stderr: '404 Client Error: Not Found for url: x' }), true);
  t.equal('review status: no network does not', await notFound({ code: 1, stderr: 'ConnectionError: failed to resolve api.kaggle.com' }), false);
  for (const [label, isNotFound, shown] of [['no answer', false, 'could not ask Kaggle'], ['Kaggle says it is unknown', true, 'not found']]) {
    const s = setup({ cli: fakeCli({ push: 'unknown' }) });
    const id = await s.prepare();
    await s.gpu.approveAndSubmit(id, 'granted');
    s.cli.status = async () => { const e = fail('CLI_FAILED'); e.notFound = isNotFound; throw e; };
    await s.gpu.tick();
    t.deepEqual('review unknown job: ' + label, [s.gpu.job(id).job.state, s.gpu.job(id).job.remoteStatus], ['SUBMIT_UNKNOWN', shown]);
    s.done();
  }

  // 3. a run Kaggle ended early keeps whatever it saved
  for (const status of ['ERROR', 'CANCEL_ACKNOWLEDGED']) {
    const a = await submitted({ status: [status] });
    a.s.cli.state.files = partialResults(a.s, a.id, 1);
    await a.s.gpu.tick();
    t.deepEqual('review ' + status + ': failed, with the saved answers kept as partial', [a.job().state, a.job().partial, ((a.s.gpu.results(a.id).results || {}).answers || []).length], ['FAILED', true, 1]);
    t.match('review ' + status + ': the error names what Kaggle reported', a.job().error, new RegExp(status));
    a.s.done();
  }
  const none = await submitted({ status: ['ERROR'] });
  await none.s.gpu.tick();
  t.deepEqual('review ERROR: says so when Kaggle kept no output', [none.job().state, none.job().partial, /no results/i.test(none.job().error)], ['FAILED', false, true]);
  none.s.done();
  const whole = await submitted({ status: ['ERROR'] });
  whole.s.cli.state.files = partialResults(whole.s, whole.id, 2);
  await whole.s.gpu.tick();
  t.deepEqual('review ERROR: never COMPLETED, even with every answer', [whole.job().state, whole.job().partial], ['FAILED', false]);
  whole.s.done();
  const noFetch = await submitted({ status: ['ERROR'], throws: { output: 'CLI_FAILED' } });
  await noFetch.s.gpu.tick();
  t.deepEqual('review ERROR: an unfetchable output does not leave the job stuck', [noFetch.job().state, /could not fetch/i.test(noFetch.job().error)], ['FAILED', true]);
  noFetch.s.done();
  const signedOut = await submitted({ status: ['ERROR'], throws: { output: 'SIGNED_OUT' } });
  await signedOut.s.gpu.tick();
  t.equal('review ERROR: signed out waits to fetch', signedOut.job().state, 'DOWNLOADING');
  signedOut.s.cli.state.throws = {}; signedOut.s.cli.state.files = partialResults(signedOut.s, signedOut.id, 1);
  await signedOut.s.gpu.tick();
  t.deepEqual('review ERROR: and is still a failure afterwards', [signedOut.job().state, signedOut.job().partial], ['FAILED', true]);
  signedOut.s.done();

  // 4. an approval left unused by a stopped submission does not block the next try
  const c = setup(); const id = await c.prepare();
  c.answers.during = () => { c.cli.state.owner = 'somebodyelse'; };
  t.equal('review approval: first try stops', await code(() => c.gpu.approveAndSubmit(id, 'granted')), 'CHANGED');
  c.answers.during = null; c.cli.state.owner = 'someone';
  const dialogs = c.dialogs.length;
  const again = await code(async () => (await c.gpu.approveAndSubmit(id, 'granted')).state);
  t.deepEqual('review approval: the next try asks again and submits', [again, c.dialogs.length - dialogs, c.cli.count('push')], ['NONE', 1, 1]);
  c.done();
};

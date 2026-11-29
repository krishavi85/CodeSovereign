'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readResults } = require('../electron/lib/hosted-gpu/results');

const EXPECT = { jobId: 'gjob_0123456789abcdef', inputSha256: 'b'.repeat(64), digest: '56671c2ab938', promptCount: 2 };
const answer = (index) => ({ index, text: 'a' + index, outputTokens: 3, seconds: 1.5, cutOff: false });
const good = (over) => Object.assign({ schema: 1, jobId: EXPECT.jobId, inputSha256: EXPECT.inputSha256, status: 'ok', error: '', model: 'qwen3.5:9b', digest: EXPECT.digest, ollamaVersion: '0.40.18', gpus: ['Tesla T4, 15360 MiB, 0 MiB'], timings: { install: 1, load: 2 }, answers: [answer(0), answer(1)] }, over || {});

module.exports = async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cs hgpu res '));
  let n = 0;
  const dirWith = (content) => {
    const d = path.join(root, 'd' + (n++)); fs.mkdirSync(d);
    if (content !== undefined) fs.writeFileSync(path.join(d, 'results.json'), typeof content === 'string' ? content : JSON.stringify(content));
    return d;
  };
  const read = (content) => readResults(dirWith(content), EXPECT);
  const codeOf = (r) => [r.ok, r.code];

  const full = dirWith(good()); fs.writeFileSync(path.join(full, 'run-me.sh'), 'echo no');
  const ok = readResults(full, EXPECT);
  t.deepEqual('hosted-gpu results: a full valid file is accepted, extra files ignored', [ok.ok, ok.partial, ok.results.answers.length], [true, false, 2]);
  t.deepEqual('hosted-gpu results: nothing there', codeOf(read(undefined)), [false, 'MISSING_RESULTS']);
  const asDir = dirWith(undefined); fs.mkdirSync(path.join(asDir, 'results.json'));
  t.deepEqual('hosted-gpu results: a folder is not a file', codeOf(readResults(asDir, EXPECT)), [false, 'NOT_A_FILE']);
  const linkDir = dirWith(undefined); const outside = path.join(root, 'outside.json'); fs.writeFileSync(outside, JSON.stringify(good()));
  let linked = false; try { fs.symlinkSync(outside, path.join(linkDir, 'results.json'), 'file'); linked = true; } catch (_) { /* no right to create links here */ }
  if (linked) t.deepEqual('hosted-gpu results: a link is refused', codeOf(readResults(linkDir, EXPECT)), [false, 'NOT_A_FILE']);
  else console.log('  - SKIPPED: this account cannot create file links, so the link refusal did not run');
  t.deepEqual('hosted-gpu results: more than 5 MB', codeOf(read('x'.repeat(5 * 1024 * 1024 + 1))), [false, 'TOO_LARGE']);
  t.deepEqual('hosted-gpu results: broken JSON', codeOf(read('{')), [false, 'BAD_JSON']);
  for (const [label, content] of [
    ['an unknown property', good({ extra: 1 })], ['a missing property', (() => { const g = good(); delete g.status; return g; })()],
    ['a duplicate index', good({ answers: [answer(0), answer(0)] })], ['an index out of range', good({ answers: [answer(0), answer(2)] })],
    ['an over-long answer', good({ answers: [answer(0), Object.assign(answer(1), { text: 'x'.repeat(20001) })] })], ['an array', []]
  ]) t.deepEqual('hosted-gpu results: ' + label + ' is refused', codeOf(read(content)), [false, 'BAD_SCHEMA']);
  for (const [label, over] of [['job id', { jobId: 'gjob_ffffffffffffffff' }], ['input hash', { inputSha256: 'c'.repeat(64) }], ['digest', { digest: '000000000000' }]]) {
    t.deepEqual('hosted-gpu results: a wrong ' + label + ' is a mismatch', codeOf(read(good(over))), [false, 'MISMATCH']);
  }
  const part = read(good({ status: 'partial', error: 'the time budget ran out', answers: [answer(0)] }));
  t.deepEqual('hosted-gpu results: partial answers are kept and marked', [part.ok, part.partial, part.results.answers.length], [false, true, 1]);
  const short = read(good({ answers: [answer(0)] }));
  t.deepEqual('hosted-gpu results: "ok" with answers missing is still partial', [short.ok, short.partial], [false, true]);
  const failed = read(good({ status: 'failed', error: 'no GPU was allocated', digest: '', answers: [] }));
  t.deepEqual('hosted-gpu results: a run that failed on Kaggle', [failed.ok, failed.partial, failed.code, failed.results.error], [false, false, 'REMOTE_FAILED', 'no GPU was allocated']);
  fs.rmSync(root, { recursive: true, force: true });
};

'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openStore } = require('../electron/lib/hosted-gpu/store');
const C = require('../electron/lib/hosted-gpu/constants');
const { createApprovals } = require('../electron/lib/modelstudio/approvals');

const REC = { model: 'qwen3.5:9b', minutes: 30, maxOutputTokens: 1024, promptCount: 1, sourceName: 'p.json', inputSha256: 'a'.repeat(64), testDouble: true };

module.exports = async (t) => {
  t.deepEqual('hosted-gpu constants: the model table', Object.keys(C.MODELS).filter((k) => C.MODELS[k].enabled), ['qwen3.5:9b']);
  t.deepEqual('hosted-gpu constants: limits', [C.LIMITS.maxPrompts, C.LIMITS.maxPromptChars, C.LIMITS.maxTotalBytes, C.LIMITS.minMinutes, C.LIMITS.maxMinutes, C.LIMITS.maxOutputTokens, C.LIMITS.maxResultBytes], [200, 8000, 204800, 15, 120, 1024, 5242880]);

  const s = openStore(':memory:');
  const j = s.createJob(REC);
  t.match('hosted-gpu store: id shape', j.jobId, /^gjob_[0-9a-f]{16}$/);
  t.equal('hosted-gpu store: starts PREPARED', j.state, 'PREPARED');
  t.equal('hosted-gpu store: no target yet', j.target, null);
  t.equal('hosted-gpu store: test double is recorded', j.testDouble, true);
  await t.throwsAsync('hosted-gpu store: cannot skip to COMPLETED', async () => s.transition(j.jobId, 'COMPLETED'));
  t.equal('hosted-gpu store: a refused transition changes nothing', s.get(j.jobId).state, 'PREPARED');
  s.transition(j.jobId, 'DISCARDED');
  await t.throwsAsync('hosted-gpu store: terminal stays terminal', async () => s.transition(j.jobId, 'SUBMITTING'));
  await t.throwsAsync('hosted-gpu store: the database itself refuses leaving a terminal state', async () => s.db.run("UPDATE jobs SET state = 'QUEUED' WHERE job_id = ?", j.jobId));

  const k = s.createJob(REC);
  s.transition(k.jobId, 'SUBMITTING', { target: 'kaggle', owner: 'someone', slug: 'codesovereign-job-00000000' });
  s.transition(k.jobId, 'SUBMIT_UNKNOWN');
  s.transition(k.jobId, 'QUEUED', { remoteStatus: 'QUEUED' });
  const done = s.transition(k.jobId, 'DOWNLOADING');
  t.deepEqual('hosted-gpu store: patches persist', [done.target, done.owner, done.slug, done.remoteStatus], ['kaggle', 'someone', 'codesovereign-job-00000000', 'QUEUED']);
  s.transition(k.jobId, 'FAILED', { error: 'x', partial: true });
  t.equal('hosted-gpu store: partial is a boolean', s.get(k.jobId).partial, true);
  t.ok('hosted-gpu store: endedAt set when terminal', !!s.get(k.jobId).endedAt);
  t.equal('hosted-gpu store: list returns both', s.list().length, 2);
  await t.throwsAsync('hosted-gpu store: unknown patch field refused', async () => s.transition(s.createJob(REC).jobId, 'DISCARDED', { state: 'QUEUED' }));
  s.audit.append('user', 'hostedgpu.test', 'job', j.jobId, {});
  t.ok('hosted-gpu store: audit chain verifies', s.audit.verify().ok);

  const approvals = createApprovals({ db: s.db, audit: s.audit, confirm: async () => true });
  const params = { purpose: 'gpu_upload', jobId: j.jobId, summaries: { gpu_upload: 'x' } };
  const p = approvals.prepare(params, ['gpu_upload']);
  const d = await approvals.decide(p.paramsHash, 'granted');
  t.equal('hosted-gpu store: approvals work on this database', d.decided, 'granted');
  approvals.consume(p.paramsHash, ['gpu_upload'], j.jobId);
  await t.throwsAsync('hosted-gpu store: an approval is single use', async () => approvals.consume(p.paramsHash, ['gpu_upload'], j.jobId));
  await t.throwsAsync('hosted-gpu store: approvals are kept', async () => s.db.run('DELETE FROM approvals'));
  s.close();

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs hgpu '));
  const file = path.join(dir, 'jobs.sqlite');
  const a = openStore(file);
  const saved = a.createJob(REC);
  a.close();
  const b = openStore(file);
  t.equal('hosted-gpu store: a reopened database keeps the job', b.get(saved.jobId).state, 'PREPARED');
  b.db.run('PRAGMA user_version = 99');
  b.close();
  await t.throwsAsync('hosted-gpu store: a newer database is refused', async () => openStore(file));
  fs.rmSync(dir, { recursive: true, force: true });
};

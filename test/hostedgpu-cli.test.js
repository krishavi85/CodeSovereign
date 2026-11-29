'use strict';
const path = require('path');
const { createKaggleCli, findKaggle, minimalEnv } = require('../electron/lib/hosted-gpu/cli');

const QUOTA = '[{"resource":"GPU","used":"2.22h","remaining":"27.78h","total":"30.00h","refreshAt":"2026-11-28T00:00:00+00:00"},{"resource":"TPU","used":"0.00h","remaining":"20.00h","total":"20.00h","refreshAt":"2026-11-28T00:00:00+00:00"}]';
const REF = 'someone/codesovereign-job-01234567';

function fake(reply) {
  const calls = [];
  const run = async (exe, args, opts) => { calls.push({ exe, args, opts }); return Object.assign({ code: 0, stdout: '', stderr: '', timedOut: false }, typeof reply === 'function' ? reply(args) : reply); };
  return { calls, cli: createKaggleCli({ exePath: () => 'C:\\Program Files\\k\\kaggle.exe', run }) };
}
const code = async (fn) => { try { await fn(); return 'NONE'; } catch (e) { return e.code || e.message; } };

module.exports = async (t) => {
  t.deepEqual('hosted-gpu cli: version', await fake({ stdout: 'Kaggle CLI 2.2.5\n' }).cli.version(), '2.2.5');
  t.equal('hosted-gpu cli: newer is fine', await fake({ stdout: 'Kaggle CLI 2.10.0' }).cli.version(), '2.10.0');
  t.equal('hosted-gpu cli: too old', await code(() => fake({ stdout: 'Kaggle CLI 2.2.4' }).cli.version()), 'CLI_TOO_OLD');
  t.deepEqual('hosted-gpu cli: account', await fake({ stdout: 'Configuration values\n- username: someone\n- auth_method: OAUTH\n' }).cli.account(), { owner: 'someone' });
  t.deepEqual('hosted-gpu cli: quota', await fake({ stdout: QUOTA }).cli.quota(), { remainingHours: 27.78, refreshAt: '2026-11-28T00:00:00+00:00' });
  t.equal('hosted-gpu cli: unreadable quota', await code(() => fake({ stdout: 'resource used' }).cli.quota()), 'QUOTA_UNREADABLE');
  for (const exit of [0, 1]) t.equal('hosted-gpu cli: signed out (exit ' + exit + ')', await code(() => fake({ code: exit, stdout: 'Authentication required to call the Kaggle API.\n' }).cli.quota()), 'SIGNED_OUT');

  const push = async (reply) => (await fake(reply).cli.push('C:\\temp dir\\pkg', 30)).outcome;
  t.equal('hosted-gpu cli: pushed', await push({ stdout: 'Kernel version 1 successfully pushed.  Please check progress at https://...' }), 'submitted');
  t.equal('hosted-gpu cli: a push error with exit 0 is not a submission', await push({ code: 0, stdout: 'Kernel push error: x' }), 'rejected');
  t.equal('hosted-gpu cli: a time-out is unknown', await push({ timedOut: true, code: 1 }), 'unknown');
  t.equal('hosted-gpu cli: silence is unknown', await push({}), 'unknown');
  t.equal('hosted-gpu cli: signed out before pushing is an error, not an outcome', await code(() => fake({ code: 1, stderr: 'Authentication required to call the Kaggle API.' }).cli.push('d', 30)), 'SIGNED_OUT');

  const p = fake({ stdout: 'successfully pushed' });
  await p.cli.push('C:\\temp dir\\pkg', 30);
  t.deepEqual('hosted-gpu cli: push arguments, a folder with spaces is one argument', p.calls[0].args, ['kernels', 'push', '-p', 'C:\\temp dir\\pkg', '--accelerator', 'NvidiaTeslaT4', '-t', '1800']);

  const s = await fake({ stdout: REF + ' has status "KernelWorkerStatus.QUEUED"' }).cli.status(REF);
  t.equal('hosted-gpu cli: status', s.status, 'QUEUED');
  const odd = await fake({ stdout: 'something new' }).cli.status(REF);
  t.deepEqual('hosted-gpu cli: unrecognised status is passed through', [odd.status, odd.raw], [null, 'something new']);
  t.equal('hosted-gpu cli: a failing read command is an error', await code(() => fake({ code: 1, stderr: 'Permission denied' }).cli.status(REF)), 'CLI_FAILED');

  const o = fake({}); await o.cli.output(REF, 'D:\\out'); await o.cli.logs(REF); await o.cli.remove(REF);
  t.deepEqual('hosted-gpu cli: output, logs, delete arguments', o.calls.map((c) => c.args), [['kernels', 'output', REF, '-p', 'D:\\out', '-o', '--file-pattern', '^results\\.json$'], ['kernels', 'logs', REF], ['kernels', 'delete', REF, '-y']]);
  for (const bad of ['someone/other-kernel', '-y/codesovereign-job-01234567 extra', 'codesovereign-job-01234567']) {
    const b = fake({});
    t.equal('hosted-gpu cli: a ref that is not one of our jobs is refused: ' + bad, await code(() => b.cli.remove(bad)), 'BAD_REF');
    t.equal('hosted-gpu cli: ... before anything runs', b.calls.length, 0);
  }
  const token = 'hf_' + 'A1b2'.repeat(10);
  const leaky = fake({ stdout: 'log line Bearer ' + token });
  t.ok('hosted-gpu cli: logs are redacted', !(await leaky.cli.logs(REF)).includes(token));
  const bad = fake({ code: 1, stderr: 'boom Bearer ' + token });
  let message = ''; try { await bad.cli.status(REF); } catch (e) { message = e.message; }
  t.ok('hosted-gpu cli: errors are redacted', message.length > 0 && !message.includes(token));

  const none = createKaggleCli({ exePath: () => null, run: async () => { throw new Error('must not run'); } });
  t.equal('hosted-gpu cli: missing CLI', await code(() => none.version()), 'CLI_MISSING');
  t.equal('hosted-gpu cli: the real wrapper is not a test double', createKaggleCli({ exePath: () => null }).isTestDouble, false);
  t.equal('hosted-gpu cli: an injected runner is a test double', fake({}).cli.isTestDouble, true);

  const env = minimalEnv({ PATH: 'p', USERPROFILE: 'u', APPDATA: 'a', GITHUB_TOKEN: 'x', KAGGLE_API_TOKEN: 'y', AWS_SECRET_ACCESS_KEY: 'z' });
  t.deepEqual('hosted-gpu cli: minimal environment', Object.keys(env).sort(), ['APPDATA', 'PATH', 'PYTHONIOENCODING', 'USERPROFILE']);

  const appdata = 'C:\\Users\\Some One\\AppData\\Roaming';
  const wanted = path.join(appdata, 'Python', 'Python315', 'Scripts', 'kaggle.exe');
  t.equal('hosted-gpu cli: found in the per-user Python folder', findKaggle({ platform: 'win32', env: { APPDATA: appdata, PATH: 'C:\\x' }, exists: (f) => f === wanted, readdir: () => ['Python315'] }), wanted);
  const onPath = path.join('C:\\tools', 'kaggle.exe');
  t.equal('hosted-gpu cli: PATH wins', findKaggle({ platform: 'win32', env: { PATH: 'C:\\tools', APPDATA: appdata }, exists: (f) => f === onPath || f === wanted, readdir: () => ['Python315'] }), onPath);
  t.equal('hosted-gpu cli: nothing found', findKaggle({ platform: 'win32', env: {}, exists: () => false, readdir: () => { throw new Error('no'); } }), null);
};

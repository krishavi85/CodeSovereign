'use strict';
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

/* M3.9 production launcher for the spool broker on Windows: it starts and stops a scheduled task that an administrator registered to run as the dedicated
 * broker account (scripts/m39-broker-account-setup.ps1). The agent never learns the account's password, and can start only that one task.
 * Only the Windows system copies of schtasks and tasklist are used. Untested against a real account until provisioning is authorised; the unit tests cover
 * the argument handling with a fake runner. */

const sys = (exe) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe + '.exe');
const TASK = /^[A-Za-z0-9._-]{1,64}$/;

function windowsTaskLauncher(o) {
  o = o || {};
  const taskName = o.taskName || 'CodeSovereignBroker', account = o.account || 'CodeSovereignBroker';
  if (!TASK.test(taskName) || !TASK.test(account)) throw new Error('task and account names may contain only letters, digits, dot, dash and underscore');
  const run = o.run || ((exe, args) => new Promise((resolve) => cp.execFile(sys(exe), args, { windowsHide: true, timeout: 15000, encoding: 'utf8' }, (e, stdout, stderr) => resolve({ status: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') }))));
  return {
    // the task is registered with MultipleInstances=IgnoreNew, so a hung or half-dead earlier instance would make /run do nothing: end it first (the result is ignored: it may not exist, or this user may lack the right)
    async startTask() { await run('schtasks', ['/end', '/tn', taskName]); const r = await run('schtasks', ['/run', '/tn', taskName]); if (r.status !== 0) throw new Error('schtasks /run failed (' + r.status + '): ' + (r.stderr || r.stdout).trim().slice(0, 160)); },
    async stopTask() { const r = await run('schtasks', ['/end', '/tn', taskName]); if (r.status !== 0) throw new Error('schtasks /end failed (' + r.status + '): ' + (r.stderr || r.stdout).trim().slice(0, 160)); },
    // fail closed: the broker process must be seen running under the dedicated account; if the owner cannot be read, the answer is "not confirmed"
    async identityCheck(status) {
      if (!status || !Number.isInteger(status.pid)) return { ok: false, reason: 'no broker process id' };
      const r = await run('tasklist', ['/v', '/fi', 'PID eq ' + status.pid, '/fo', 'csv', '/nh']);
      const m = r.stdout.match(/"[^"]*","(\d+)","[^"]*","[^"]*","[^"]*","[^"]*","([^"]*)"/);
      if (!m || Number(m[1]) !== status.pid) return { ok: false, reason: 'the broker process owner could not be read' };
      const owner = m[2].toLowerCase();
      const want = [account.toLowerCase(), (os.hostname() + '\\' + account).toLowerCase()];
      if (!want.includes(owner)) return { ok: false, reason: 'the broker process runs as "' + m[2] + '", not as the dedicated account' };
      if (owner === (os.userInfo().username || '').toLowerCase() || owner === (os.hostname() + '\\' + os.userInfo().username).toLowerCase()) return { ok: false, reason: 'the broker runs as the agent\'s own account' };
      return { ok: true };
    }
  };
}

module.exports = { windowsTaskLauncher };

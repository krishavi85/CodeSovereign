'use strict';
/* M3.9 preflight tooling: the read-only preflight and the provisioning script. These checks prove the tools are SAFE TO RUN, not that isolation exists:
 * no account has been created, so the broker still runs as the agent's own Windows user (see docs/agents/M3_9_PREFLIGHT_AND_PROVISIONING_PLAN.md). */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

module.exports = async function (t) {
  const pre = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'm39-preflight.js'), 'utf8');
  const ps = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'm39-broker-account-setup.ps1'), 'utf8');
  const exes = Array.from(pre.matchAll(/\{ exe: '(\w+)'/g), (m) => m[1]).sort();
  t.ok('m39 preflight: it may run only whoami, net, icacls, netstat, netsh, sc, reg and cmd, each through an argument allow-list', exes.join() === 'cmd,icacls,net,netsh,netstat,reg,sc,whoami' && /refuses to run a command that is not on its read-only allow-list/.test(pre));
  t.ok('m39 preflight: it contains no call that creates or changes accounts, ACLs, firewall rules, services, tasks or the registry (no net user /add, icacls /grant, netsh ... add or set, sc create, reg add)', !/\/add\b|\/grant|\/deny\b|\bsc\b.{0,10}create|reg(?:\.exe)?['", ]+(?:add|delete)|advfirewall['", ]+(?:add|set|delete)|New-LocalUser|Register-ScheduledTask/i.test(pre.replace(/ICACLS_BAD = .*\n/, '')));
  t.ok('m39 setup script: the default mode is a dry run; provisioning and removal need an elevated session and an exact consent phrase; it refuses the sandbox account, the current user and built-in accounts', /\[string\]\$Mode = 'DryRun'/.test(ps) && /if \(-not \$IsAdmin\) \{ throw/.test(ps) && /Consent -ne \$Phrase\[\$Mode\]/.test(ps) && /CodeSovereignSandbox/.test(ps));
  t.ok('m39 setup script: it neither prints nor writes the account password (no Write-Host, log or file receives it) and does not use a command-line password', !/(Write-Host|Say|Add-Content|Set-Content|Out-File)[^\n]*\$(?:pw|plain|BrokerSecret)\b/.test(ps) && !/schtasks[^\n]*\/rp/i.test(ps) && !/net user[^\n]*\/add/i.test(ps));
  if (process.platform === 'win32') {
    const parse = cp.spawnSync('powershell', ['-NoProfile', '-Command', "$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('" + path.join(__dirname, '..', 'scripts', 'm39-broker-account-setup.ps1').replace(/'/g, "''") + "',[ref]$t,[ref]$e); $e.Count"], { encoding: 'utf8' });
    t.ok('m39 setup script: it parses as valid PowerShell (syntax only; it has not been run in provisioning mode)', parse.status === 0 && parse.stdout.trim() === '0');
    const before = cp.spawnSync('powershell', ['-NoProfile', '-Command', "(Get-LocalUser -Name CodeSovereignBroker -ErrorAction SilentlyContinue) -ne $null"], { encoding: 'utf8' }).stdout.trim();
    const dry = cp.spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'scripts', 'm39-broker-account-setup.ps1')], { encoding: 'utf8', timeout: 60000 });
    const refused = cp.spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'scripts', 'm39-broker-account-setup.ps1'), '-Mode', 'Provision', '-Consent', 'wrong phrase'], { encoding: 'utf8', timeout: 60000 });
    const after = cp.spawnSync('powershell', ['-NoProfile', '-Command', "(Get-LocalUser -Name CodeSovereignBroker -ErrorAction SilentlyContinue) -ne $null"], { encoding: 'utf8' }).stdout.trim();
    t.ok('m39 setup script: a dry run prints the seven steps and changes nothing; a Provision request without the exact consent phrase is refused (the test never supplies the real phrase, so it cannot provision even from an elevated terminal); no account exists afterwards', /DRY RUN/.test(dry.stdout) && /\[7\]/.test(dry.stdout) && dry.status === 0 && before === after && /(Provision\/Remove need an elevated PowerShell|Consent phrase missing or wrong)/.test(refused.stderr + refused.stdout) && refused.status !== 0 && after === 'False');
  }
};

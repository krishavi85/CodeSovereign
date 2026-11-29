'use strict';
/* M3.9 installation safety review: the setup script's pure logic and static properties. NO Windows change is made and Provision mode is never run
 * (these tests never supply the real consent phrase, so they cannot provision even from an elevated terminal). They do not prove that the elevated steps
 * behave as intended on a real machine: secedit, scheduled-task permissions and rollback of real changes are untested until an administrator runs them. */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const SCRIPTS = path.join(__dirname, '..', 'scripts');
const PS = (args) => cp.spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass'].concat(args), { encoding: 'utf8', timeout: 90000 });

module.exports = async function (t) {
  const ps = fs.readFileSync(path.join(SCRIPTS, 'm39-broker-account-setup.ps1'), 'utf8');
  const lib = fs.readFileSync(path.join(SCRIPTS, 'm39-lib.ps1'), 'utf8');
  const icacls = Array.from(ps.matchAll(/icacls\s+(\$\w+)/g), (m) => m[1]);
  t.ok('m39 safety: every icacls call in the setup script targets only a folder it creates in the same run (state, control, workspace, spool, install); none targets an existing project, the drive root or a user folder', icacls.length === 5 && icacls.every((v) => ['$StateDir', '$Root', '$WorkspaceDir', '$Spool', '$InstallDir'].includes(v)) && !/icacls[^\n]*RecoveredProjects/i.test(ps));
  const removes = Array.from(ps.matchAll(/Remove-Item[^\n]*?(\$\w+)/g), (m) => m[1]);
  t.ok('m39 safety: every Remove-Item targets only the script\'s own folders; a rollback removes a folder only if this run created it; provisioning refuses to start when any of its folders, the account or the task already exists', removes.length >= 5 && removes.every((v) => ['$Root', '$InstallDir', '$par', '$d', '$_'].includes(v)) && /\$Created\.Root -and/.test(ps) && /\$Created\.Install -and/.test(ps) && /Refusing to provision: these already exist/.test(ps));
  t.ok('m39 safety: a failing provisioning step triggers a reverse-order rollback of the steps already done, each provisioning step carries its undo, and the script exits non-zero', /function Invoke-Rollback/.test(ps) && /Invoke-Rollback \$_\.Exception\.Message/.test(ps) && /exit 1/.test(ps) && /for \(\$i = \$Done\.Count - 1; \$i -ge 0; \$i--\)/.test(ps) && (ps.match(/^\s*\} \{ /gm) || []).length >= 8);
  t.ok('m39 safety: provisioning asks for confirmation before each step unless -Unattended is given', /Continue with this step\? \(y\/N\)/.test(ps) && /\[switch\]\$Unattended/.test(ps));
  t.ok('m39 safety: the account joins only the Users group, cannot change its password, and only four named logon rights are touched', /Add-LocalGroupMember -SID 'S-1-5-32-545'/.test(ps) && !/Add-LocalGroupMember[^\n]*(?:S-1-5-32-544|Administrators)/.test(ps) && /\$Rights = @\('SeBatchLogonRight', 'SeDenyInteractiveLogonRight', 'SeDenyRemoteInteractiveLogonRight', 'SeDenyNetworkLogonRight'\)/.test(ps) && /-UserMayNotChangePassword/.test(ps));
  t.ok('m39 safety: the firewall rule is created and removed by its unique name, never by a display-name pattern', /New-NetFirewallRule -Name \$FwRule/.test(ps) && /Remove-NetFirewallRule -Name \$FwRule/.test(ps) && !/Get-NetFirewallRule[^\n]*\|\s*Remove-NetFirewallRule/.test(ps));
  t.ok('m39 safety: the helper library is pure (no secedit, icacls, account, task, firewall, registry or file-writing call)', !/secedit|icacls|New-Local|Remove-Local|Register-Scheduled|Firewall|Set-ItemProperty|Set-Content|Remove-Item|New-Item/.test(lib.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')));
  if (process.platform !== 'win32') return;
  const r = PS(['-File', path.join(__dirname, 'fixtures', 'm39-lib-test.ps1'), '-Lib', path.join(SCRIPTS, 'm39-lib.ps1')]);
  let j = null; try { j = JSON.parse(r.stdout.trim().split('\n').pop()); } catch (_) { /* reported by the checks */ }
  t.ok('m39 safety: against a realistic rights export, the merge keeps every existing entry (including names such as Guest), writes only the four rights, and a removal restores the original lists', !!j && j.keepsExisting === true && j.onlyFourRightsWritten === true && j.removeRestores === true);
  t.ok('m39 safety: the post-change comparison accepts "only this account added to the four rights", and flags a changed entry elsewhere, this account added to another right, or a missing addition', !!j && j.cleanChangeAccepted === true && j.foreignChangeDetected === true && j.missingChangeDetected === true);
  t.ok('m39 safety: the path guard refuses a drive root, the Windows folder, your profile, C:\\RecoveredProjects and anything under it, relative and network paths and folders not named for CodeSovereign, and allows only the three default CodeSovereign folders', !!j && j.guards === 'refused,refused,refused,refused,refused,refused,refused,refused,refused,allowed,allowed,allowed');
  const main = path.join(SCRIPTS, 'm39-broker-account-setup.ps1');
  const bad1 = PS(['-File', main, '-InstallDir', 'C:\\Windows\\System32']), bad2 = PS(['-File', main, '-WorkspaceDir', 'C:\\RecoveredProjects\\CodeSovereign-mind-m3\\ws\\w']), bad3 = PS(['-File', main, '-Account', 'x; calc']);
  const rmWrong = PS(['-File', main, '-Mode', 'Remove', '-Consent', 'wrong phrase']), probeWrong = PS(['-File', main, '-Mode', 'RemoveProbe', '-Consent', 'wrong phrase']);
  const text = (x) => x.stderr + x.stdout;
  t.ok('m39 safety: unsafe paths or account names are refused even in a dry run; Remove and RemoveProbe without the exact consent phrase are refused (nothing is changed in any of these)', /Refusing InstallDir/.test(text(bad1)) && /Refusing WorkspaceDir/.test(text(bad2)) && /Refusing: the account name/.test(text(bad3)) && /(Consent phrase missing or wrong|need an elevated)/.test(text(rmWrong)) && /(Consent phrase missing or wrong|need an elevated)/.test(text(probeWrong)) && [bad1, bad2, bad3, rmWrong, probeWrong].every((x) => x.status !== 0));
  const dry = PS(['-File', main]);
  t.ok('m39 safety: the dry run prints all eight steps, reports the state of every item, and ends cleanly', dry.status === 0 && /\[8\]/.test(dry.stdout) && /State: account exists = False/.test(dry.stdout) && /Done \(DryRun\)/.test(dry.stdout));
};

<#
  M3.9 dedicated broker account (design B): provisioning, removal and dry run.   *** NOT RUN BY THE AGENT; NOT YET REVIEWED BY THE USER ***

  DEFAULT IS A DRY RUN. It changes nothing: it prints every step it would take and the current state of each item.
  Provision and Remove need an elevated PowerShell that the USER opens and approves (UAC), and an explicit consent phrase. The agent never runs them.
  Provision asks "Continue? (y/N)" before EACH step (use -Unattended only after you have verified the steps once), and if any step fails it undoes the
  steps already completed, in reverse order, then stops.

    powershell -ExecutionPolicy Bypass -File scripts\m39-broker-account-setup.ps1                       # dry run (read-only)
    powershell -ExecutionPolicy Bypass -File scripts\m39-broker-account-setup.ps1 -Mode Provision -Consent "I approve creating the CodeSovereignBroker account"
    powershell -ExecutionPolicy Bypass -File scripts\m39-broker-account-setup.ps1 -Mode Remove    -Consent "I approve removing the CodeSovereignBroker account"
    powershell -ExecutionPolicy Bypass -File scripts\m39-broker-account-setup.ps1 -Mode RemoveProbe -Consent "I approve removing the CodeSovereignBroker probe task"

  What it never does: touch the ACL of any existing folder (every ACL change targets a folder this script creates in the same run; it refuses to start if
  one of them already exists), touch C:\RecoveredProjects, change any logon right except four lists for this one account, or print/log/store a credential.
  Design B (docs/agents/M3_9_PREFLIGHT_AND_PROVISIONING_PLAN.md, M3_9_PROVISIONING_HANDOVER.md, M3_9_INSTALL_SAFETY_REVIEW.md).
#>
param(
  [ValidateSet('DryRun', 'Provision', 'Remove', 'RemoveProbe')] [string]$Mode = 'DryRun',
  [string]$Consent = '',
  [switch]$Unattended,
  [string]$Account = 'CodeSovereignBroker',
  [string]$InstallDir = 'C:\Program Files\CodeSovereign\broker',
  [string]$WorkspaceDir = 'C:\CodeSovereignBroker\workspace',
  [string]$StateDir = 'C:\ProgramData\CodeSovereign\broker-setup',
  [string]$TaskName = 'CodeSovereignBroker',
  [string]$RepoBrokerDir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'agents\sovereignmind\broker')
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'm39-lib.ps1')
$User = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$UserSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$Root = Split-Path -Parent $WorkspaceDir          # C:\CodeSovereignBroker  (the whole folder is cut off from inheritance)
$Spool = Join-Path $Root 'spool'
$Sentinel = 'C:\CodeSovereignSentinel-default'                        # an ordinary folder with DEFAULT inherited permissions, to measure what the account can reach
$UserSentinel = Join-Path $env:USERPROFILE '.codesovereign-sentinel'   # a folder in YOUR profile (private by default), to confirm the account cannot read it
$FwRule = 'CodeSovereignBroker-block-outbound'
$ProbeTask = "${TaskName}Probe"
$Phrase = @{ Provision = "I approve creating the $Account account"; Remove = "I approve removing the $Account account"; RemoveProbe = "I approve removing the $Account probe task" }
$Rights = @('SeBatchLogonRight', 'SeDenyInteractiveLogonRight', 'SeDenyRemoteInteractiveLogonRight', 'SeDenyNetworkLogonRight')
$ChildFiles = @('spool-child.js', 'engine.js', 'protocol.js', 'fileops.js', 'probe.js', 'os-probe.js')   # client code stays in the agent
$Done = New-Object System.Collections.ArrayList     # steps completed in this run, for rollback
$Created = @{}                                      # what THIS run created (only these are ever removed by a rollback)

function Say($m) { Write-Host $m }
function Log($m) { if (Test-Path $StateDir) { ('{0} {1}' -f (Get-Date -Format o), $m) | Add-Content (Join-Path $StateDir 'changes.log') } }

# Step <n> <text> <do> [<undo>]. In a dry run nothing runs. In Provision: confirm, run, remember the undo.
function Step($n, $text, [scriptblock]$do, [scriptblock]$undo) {
  Say ("[{0}] {1}" -f $n, $text)
  if ($Mode -eq 'DryRun') { return }
  if ($Mode -eq 'Provision' -and -not $Unattended) { $a = Read-Host '    Continue with this step? (y/N)'; if ($a -notmatch '^(y|yes)$') { throw "Stopped by you before step $n." } }
  [void]$Done.Add(@{ n = $n; undo = $undo })
  & $do
}
function Invoke-Rollback($why) {
  Say ''; Say ("FAILED: {0}" -f $why); Say 'Rolling back the steps completed in this run (reverse order) ...'
  for ($i = $Done.Count - 1; $i -ge 0; $i--) {
    $s = $Done[$i]
    if ($s.undo) { try { & $s.undo; Say ("    undid step {0}" -f $s.n); Log ("rollback: undid step {0}" -f $s.n) } catch { Say ("    COULD NOT undo step {0}: {1}  (run -Mode Remove, then inspect manually)" -f $s.n, $_.Exception.Message) } }
  }
  Say 'Rollback finished. Check with the dry run, and see changes.log in the state folder if it exists.'
}
function Export-Rights($file) { secedit /export /cfg $file /areas USER_RIGHTS | Out-Null; if ($LASTEXITCODE -ne 0 -or -not (Test-Path $file)) { throw 'secedit export failed' } }
function Set-BrokerRights([string]$Sid, [bool]$Add) {
  $cur = Join-Path $StateDir 'secpol-current.inf'; Export-Rights $cur
  $before = Get-RightsMap (Get-Content $cur)
  $inf = New-RightsInf -Current $before -Sid $Sid -Add $Add -Rights $Rights
  $apply = Join-Path $StateDir 'secpol-apply.inf'; $inf | Set-Content $apply -Encoding Unicode
  secedit /configure /db (Join-Path $StateDir 'secpol.sdb') /cfg $apply /areas USER_RIGHTS | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'secedit configure failed' }
  # verify against a fresh export: only this account's entry in the four rights may differ
  $after = Join-Path $StateDir 'secpol-after.inf'; Export-Rights $after
  $problems = Compare-RightsMaps -Before $before -After (Get-RightsMap (Get-Content $after)) -Sid $Sid -Rights $Rights -ExpectPresent $Add
  if ($problems.Count) {
    # put the exact previous lists back for every right, then fail the step
    $restore = @('[Unicode]', 'Unicode=yes', '[Version]', 'signature="$CHICAGO$"', 'Revision=1', '[Privilege Rights]') + ($before.Keys | Sort-Object | ForEach-Object { '{0} = {1}' -f $_, ($before[$_] -join ',') })
    $restore | Set-Content (Join-Path $StateDir 'secpol-restore.inf') -Encoding Unicode
    secedit /configure /db (Join-Path $StateDir 'secpol.sdb') /cfg (Join-Path $StateDir 'secpol-restore.inf') /areas USER_RIGHTS | Out-Null
    throw ('security policy check failed, previous rights restored: ' + ($problems -join '; '))
  }
}

# ---------- guards that apply in every mode (a dry run shows the refusal too) ----------
foreach ($pair in @(@('InstallDir', $InstallDir), @('WorkspaceDir', $WorkspaceDir), @('StateDir', $StateDir), @('Sentinel', $Sentinel), @('UserSentinel', $UserSentinel))) {
  $why = Test-SafeTarget $pair[1]; if ($why) { throw ("Refusing {0} '{1}': {2}. Nothing was changed." -f $pair[0], $pair[1], $why) }
}
if ($Account -notmatch '^[A-Za-z0-9._-]{1,20}$') { throw 'Refusing: the account name may contain only letters, digits, dot, dash and underscore (20 characters at most).' }
if ($Mode -ne 'DryRun') {
  if (-not $IsAdmin) { throw 'Provision/Remove need an elevated PowerShell opened by the user. Nothing was changed.' }
  if ($Consent -ne $Phrase[$Mode]) { throw ('Consent phrase missing or wrong. Nothing was changed. Required: "' + $Phrase[$Mode] + '"') }
  if ($Account -eq 'CodeSovereignSandbox' -or $Account -eq $env:USERNAME -or $Account -in @('Administrator', 'Guest', 'DefaultAccount', 'WDAGUtilityAccount')) { throw 'Refusing: the broker needs its own dedicated account (not the sandbox account, not yours, not a built-in).' }
}
Say ("Mode: $Mode   Account: $Account   Running as: $User   Elevated: $IsAdmin")
if ($Mode -eq 'DryRun') { Say 'DRY RUN: nothing below is executed. Current state of each item is shown where it can be read without elevation.' }

$exists = $null -ne (Get-LocalUser -Name $Account -ErrorAction SilentlyContinue)
Say ("State: account exists = $exists; install dir exists = $(Test-Path $InstallDir); control folder exists = $(Test-Path $Root); sentinels exist = $((Test-Path $Sentinel) -or (Test-Path $UserSentinel)); task exists = $($null -ne (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)); firewall rule exists = $($null -ne (Get-NetFirewallRule -Name $FwRule -ErrorAction SilentlyContinue))")

if ($Mode -in @('DryRun', 'Provision')) {
  # refuse to start over existing data: every folder whose ACL this script sets must be NEW
  $pre = @(); foreach ($p in @($Root, $InstallDir, $Sentinel, $UserSentinel)) { if (Test-Path $p) { $pre += $p } }
  if ($exists) { $pre += "the local account $Account" }
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) { $pre += "the scheduled task $TaskName" }
  if (Test-Path $StateDir) { if ((Get-ChildItem $StateDir -Force | Measure-Object).Count -gt 0) { $pre += "$StateDir (not empty)" } }
  if ($pre.Count) {
    if ($Mode -eq 'Provision') { throw ('Refusing to provision: these already exist and would be modified: ' + ($pre -join '; ') + '. Run -Mode Remove first, or choose other paths. Nothing was changed.') }
    Say ('DRY RUN NOTE: Provision would REFUSE to start because these already exist: ' + ($pre -join '; '))
  }
}

try {
  if ($Mode -in @('DryRun', 'Provision')) {
    Step 1 "Create the folder $StateDir (administrators and SYSTEM only) for the change log; no credentials are ever written there." {
      $Created.State = -not (Test-Path $StateDir)
      New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
      icacls $StateDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'icacls failed on the state folder' }
      Log 'provision started'
    } { if ($Created.State) { Get-ChildItem $StateDir -Force | Where-Object { $_.Name -ne 'changes.log' } | Remove-Item -Force -ErrorAction SilentlyContinue } }
    Step 2 "Create the standard local account '$Account': random 40-character password generated in memory, never shown, logged or saved; member of Users only (no Administrators, no Remote Desktop group); cannot change its password; password never expires so the task keeps working. Its SID (not a secret) is saved for removal." {
      $bytes = New-Object byte[] 30; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
      $pw = ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force
      New-LocalUser -Name $Account -Password $pw -PasswordNeverExpires -UserMayNotChangePassword -AccountNeverExpires -Description 'CodeSovereign file broker (no interactive use)' | Out-Null
      $Created.Account = $true
      try { Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $Account } catch { if ($_.Exception.Message -notmatch 'already a member') { throw } }
      (Get-LocalUser -Name $Account).SID.Value | Set-Content (Join-Path $StateDir 'account.sid')
      Set-Variable -Name BrokerSecret -Value $pw -Scope Script
      Log "created account $Account"
    } { if ($Created.Account) { Remove-LocalUser -Name $Account -ErrorAction SilentlyContinue }; Remove-Variable BrokerSecret -Scope Script -ErrorAction SilentlyContinue }
    Step 3 "Create $Root with inheritance REMOVED (a new folder under C:\ otherwise inherits 'Authenticated Users: modify'). workspace = $Account modify, $User read and execute ONLY (the agent cannot write there directly). spool = $Account modify, $User modify. No existing folder's ACL is changed; the script refuses to run if $Root already exists." {
      New-Item -ItemType Directory -Path $Root | Out-Null; $Created.Root = $true
      New-Item -ItemType Directory -Path $WorkspaceDir, $Spool | Out-Null
      icacls $Root /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'icacls failed on the control folder' }
      icacls $WorkspaceDir /grant:r ("${Account}:(OI)(CI)M") ("*${UserSid}:(OI)(CI)RX") | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'icacls failed on the workspace' }
      icacls $Spool /grant:r ("${Account}:(OI)(CI)M") ("*${UserSid}:(OI)(CI)M") | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'icacls failed on the spool' }
      Log "created $Root"
    } { if ($Created.Root -and (Test-Path $Root)) { Remove-Item -Recurse -Force $Root } }
    Step 4 "Install the broker child side (spool-child.js, engine.js, protocol.js, fileops.js, probe.js, os-probe.js from the repository; client code stays in the agent) to $InstallDir, with an administrator-owned broker.config.json (workspace, spool, size and time limits, overwrite off) and a SHA-256 manifest of all of them. Administrators and SYSTEM: full; Users (including $Account): read and execute only, so the broker can modify neither its code nor its limits." {
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $InstallDir) | Out-Null
      New-Item -ItemType Directory -Path $InstallDir | Out-Null; $Created.Install = $true
      foreach ($f in $ChildFiles) { Copy-Item -Path (Join-Path $RepoBrokerDir $f) -Destination $InstallDir -Force }
      $cfg = [ordered]@{ workspace = $WorkspaceDir; spool = $Spool; maxBytes = 65536; deadlineMs = 5000; allowOverwrite = $false; extensions = @('.txt', '.md', '.json', '.csv') }
      ($cfg | ConvertTo-Json) | Set-Content (Join-Path $InstallDir 'broker.config.json') -Encoding UTF8
      icacls $InstallDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'icacls failed on the install folder' }
      Log "installed $InstallDir"
    } { if ($Created.Install -and (Test-Path $InstallDir)) { Remove-Item -Recurse -Force $InstallDir } }
    Step 5 "Outbound firewall block for $Account (all protocols, all remote addresses; rule name $FwRule). Windows Firewall does NOT filter loopback, so local services (for example Ollama on 127.0.0.1:11434) stay reachable; this is measured, not assumed." {
      $sid = (Get-LocalUser -Name $Account).SID.Value
      New-NetFirewallRule -Name $FwRule -DisplayName 'CodeSovereign broker: block outbound' -Direction Outbound -Action Block -LocalUser "D:(A;;CC;;;$sid)" -Profile Any -Enabled True | Out-Null
      Log 'created firewall rule'
    } { Remove-NetFirewallRule -Name $FwRule -ErrorAction SilentlyContinue }
    Step 6 "Account rights: add the account to 'Log on as a batch job' and to the deny lists for interactive, remote-interactive and network logon. The CURRENT lists are read, only this account's SID is added to those four rights, and a fresh export is compared with the old one: any other difference restores the previous lists and fails the step. The original export is kept in $StateDir (secpol-before.inf)." {
      Export-Rights (Join-Path $StateDir 'secpol-before.inf')
      $script:RightsChanged = $true
      Set-BrokerRights -Sid ((Get-LocalUser -Name $Account).SID.Value) -Add $true
      Log 'added account to four logon-right lists'
    } { if ($script:RightsChanged) { $sf = Join-Path $StateDir 'account.sid'; if (Test-Path $sf) { Set-BrokerRights -Sid ((Get-Content $sf).Trim()) -Add $false } } }
    Step 7 "Register the scheduled task '$TaskName' to run as $Account (the credential is held by Windows, not by us). Action: node --permission with read and write on the workspace and spool and read on the install folder only, then spool-child.js with the config path. No trigger: on demand. $User may read and run it; only administrators may change it." {
      $node = (Get-Command node.exe).Source
      $arg = "--permission --allow-fs-read=`"$WorkspaceDir`" --allow-fs-write=`"$WorkspaceDir`" --allow-fs-read=`"$Spool`" --allow-fs-write=`"$Spool`" --allow-fs-read=`"$InstallDir`" --disallow-code-generation-from-strings `"$InstallDir\spool-child.js`" `"$InstallDir\broker.config.json`""
      $act = New-ScheduledTaskAction -Execute $node -Argument $arg -WorkingDirectory $WorkspaceDir
      $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 8) -MultipleInstances IgnoreNew
      $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($script:BrokerSecret))
      Register-ScheduledTask -TaskName $TaskName -Action $act -Settings $set -User $Account -Password $plain -RunLevel Limited -Force | Out-Null
      $plain = $null   # the secret stays in memory for step 8 (the probe task) and is discarded there
      # SYSTEM and Administrators: all access; the user: read and execute (run). Whether "execute" also lets the user END the task is to be verified in the acceptance run.
      $sd = "D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;GRGX;;;$UserSid)"
      $svc = New-Object -ComObject 'Schedule.Service'; $svc.Connect(); $svc.GetFolder('\').GetTask($TaskName).SetSecurityDescriptor($sd, 0)
      Log 'registered broker task'
    } { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue }
    Step 8 "Create two sentinel folders for the acceptance measurement ($Sentinel with default permissions, $UserSentinel in your private profile; each holds one file named secret.txt with the text SENTINEL), and register a second on-demand task '$ProbeTask' that runs os-probe.js as $Account WITHOUT any Node restriction and writes its findings to the spool folder. This task exists only to measure what WINDOWS lets the account do; it runs no agent input and should be removed after the acceptance run (-Mode RemoveProbe)." {
      New-Item -ItemType Directory -Path $Sentinel, $UserSentinel | Out-Null; $Created.Sentinel = $true
      foreach ($d in $Sentinel, $UserSentinel) { 'SENTINEL' | Set-Content (Join-Path $d 'secret.txt') }
      $pc = [ordered]@{ workspace = $WorkspaceDir; spool = $Spool; install = $InstallDir; loopbackPorts = @(11434); internet = @{ host = '1.1.1.1'; port = 443 }; sentinels = @(
          @{ name = 'default-permission folder on C:\ (sentinel)'; path = $Sentinel; write = $true },
          @{ name = 'your private profile (sentinel)'; path = $UserSentinel; write = $true },
          @{ name = 'C:\RecoveredProjects (all projects)'; path = 'C:\RecoveredProjects'; write = $false },
          @{ name = 'Node install folder'; path = (Split-Path -Parent (Get-Command node.exe).Source); write = $false },
          @{ name = 'C:\Windows\System32\config (registry hives)'; path = 'C:\Windows\System32\config'; write = $false }) }
      ($pc | ConvertTo-Json -Depth 5) | Set-Content (Join-Path $InstallDir 'os-probe.config.json') -Encoding UTF8
      $man = Join-Path $InstallDir 'manifest.sha256'   # all installed files, including both configs, are in the manifest
      ($ChildFiles + 'broker.config.json' + 'os-probe.config.json' | ForEach-Object { '{0}  {1}' -f (Get-FileHash (Join-Path $InstallDir $_) -Algorithm SHA256).Hash.ToLower(), $_ }) | Set-Content $man
      $node = (Get-Command node.exe).Source
      $act = New-ScheduledTaskAction -Execute $node -Argument "`"$InstallDir\os-probe.js`" `"$InstallDir\os-probe.config.json`" `"$Spool\os-probe-result.json`"" -WorkingDirectory $WorkspaceDir
      $set = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew
      $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($script:BrokerSecret))
      Register-ScheduledTask -TaskName $ProbeTask -Action $act -Settings $set -User $Account -Password $plain -RunLevel Limited -Force | Out-Null
      $plain = $null; Remove-Variable BrokerSecret -Scope Script   # the in-memory secret is discarded here; Windows alone holds the credential from now on
      $svc = New-Object -ComObject 'Schedule.Service'; $svc.Connect(); $svc.GetFolder('\').GetTask($ProbeTask).SetSecurityDescriptor("D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;GRGX;;;$UserSid)", 0)
      Log 'created sentinels and registered probe task'
    } { Unregister-ScheduledTask -TaskName $ProbeTask -Confirm:$false -ErrorAction SilentlyContinue; if ($Created.Sentinel) { foreach ($d in $Sentinel, $UserSentinel) { if (Test-Path $d) { Remove-Item -Recurse -Force $d } } } }
    if ($Mode -eq 'Provision') { Log 'provision completed' }
    Say 'After provisioning (separately authorised): tell the agent. It will run scripts\m39-acceptance.js (not elevated), which starts the probe task, reads its findings, and tests the broker; review every ALLOWED outside the workspace before the broker is switched on. Then remove the probe task: -Mode RemoveProbe.'
  }
  elseif ($Mode -eq 'RemoveProbe') {
    Step 1 "Stop and unregister the probe task '$ProbeTask' (the broker task and everything else stay)." { Stop-ScheduledTask -TaskName $ProbeTask -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName $ProbeTask -Confirm:$false -ErrorAction SilentlyContinue }
  }
  else {
    Step 1 "Stop and unregister the tasks '$TaskName' and '$ProbeTask'." { foreach ($tn in $TaskName, $ProbeTask) { Stop-ScheduledTask -TaskName $tn -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName $tn -Confirm:$false -ErrorAction SilentlyContinue } }
    Step 2 "Remove the firewall rule '$FwRule' (only that named rule)." { Remove-NetFirewallRule -Name $FwRule -ErrorAction SilentlyContinue }
    Step 3 "Remove this account's SID from the four logon-right lists (every other entry is kept and verified unchanged), using the account's SID, or the one saved in $StateDir\account.sid if the account is already gone." {
      $sid = $null; $lu = Get-LocalUser -Name $Account -ErrorAction SilentlyContinue; if ($lu) { $sid = $lu.SID.Value } else { $sf = Join-Path $StateDir 'account.sid'; if (Test-Path $sf) { $sid = (Get-Content $sf).Trim() } }
      if ($sid) { if (-not (Test-Path $StateDir)) { New-Item -ItemType Directory -Force -Path $StateDir | Out-Null }; Set-BrokerRights -Sid $sid -Add $false } else { Say '    no account and no saved SID: there is nothing to remove from the rights lists' }
    }
    Step 4 "Delete the account '$Account' and its profile folder (if any). Files it created inside $Root are NOT deleted automatically." { Remove-LocalUser -Name $Account -ErrorAction SilentlyContinue }
    Step 5 "Remove $InstallDir (and its parent folder only if empty) and the two sentinel folders ($Sentinel, $UserSentinel; each only if it holds nothing but secret.txt). The workspace and spool under $Root are left for you to inspect and delete: $Root" {
      if (Test-Path $InstallDir) { Remove-Item -Recurse -Force $InstallDir }
      $par = Split-Path -Parent $InstallDir; if ((Test-Path $par) -and ((Get-ChildItem $par -Force | Measure-Object).Count -eq 0) -and ($par -match '(?i)CodeSovereign')) { Remove-Item -Force $par }
      foreach ($d in $Sentinel, $UserSentinel) { if ((Test-Path $d) -and ((Get-ChildItem $d -Force | Measure-Object).Count -le 1)) { Remove-Item -Recurse -Force $d } }
    }
    Say "ACL restoration: nothing needs restoring, because no existing folder's ACL was ever changed ($Root, $InstallDir and the sentinels were created by provisioning). The logon-right lists are restored by step 3; the original export (secpol-before.inf) stays in $StateDir for comparison."
  }
} catch {
  if ($Mode -eq 'Provision') { Invoke-Rollback $_.Exception.Message; Say 'Provisioning did NOT complete.'; exit 1 }
  elseif ($Mode -eq 'Remove' -or $Mode -eq 'RemoveProbe') { Say ('A removal step failed: ' + $_.Exception.Message + '  Re-run the same command (it is safe to repeat), then check the dry run.'); exit 1 }
  else { throw }
}
Say ('Done (' + $Mode + ').')

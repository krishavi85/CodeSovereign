<#
  M3.9 dedicated broker account (design B): provisioning, removal and dry run.   *** NOT RUN BY THE AGENT; NOT YET REVIEWED BY THE USER ***

  DEFAULT IS A DRY RUN. It changes nothing: it prints every step it would take and the current state of each item.
  Provisioning and removal need an elevated PowerShell that the USER opens and approves (UAC), and an explicit consent phrase. The agent never runs them.

    powershell -ExecutionPolicy Bypass -File scripts\m39-broker-account-setup.ps1                       # dry run (read-only)
    powershell -ExecutionPolicy Bypass -File scripts\m39-broker-account-setup.ps1 -Mode Provision -Consent "I approve creating the CodeSovereignBroker account"
    powershell -ExecutionPolicy Bypass -File scripts\m39-broker-account-setup.ps1 -Mode Remove    -Consent "I approve removing the CodeSovereignBroker account"

  Design B (docs/agents/M3_9_PREFLIGHT_AND_PROVISIONING_PLAN.md): one standard local account; no password stored by us (Windows keeps the task credential);
  the spool broker started by a scheduled task the user may run but not edit; a protected install folder holding the broker files, an administrator-owned
  broker.config.json and a SHA-256 manifest; a workspace and spool folder whose inheritance is removed; an outbound firewall block for the account.
  Every change is recorded in an admin-only folder, with what is needed to undo it. Credentials are never printed, logged or written to disk by this script.
#>
param(
  [ValidateSet('DryRun', 'Provision', 'Remove')] [string]$Mode = 'DryRun',
  [string]$Consent = '',
  [string]$Account = 'CodeSovereignBroker',
  [string]$InstallDir = 'C:\Program Files\CodeSovereign\broker',
  [string]$WorkspaceDir = 'C:\CodeSovereignBroker\workspace',
  [string]$StateDir = 'C:\ProgramData\CodeSovereign\broker-setup',
  [string]$TaskName = 'CodeSovereignBroker',
  [string]$RepoBrokerDir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'agents\sovereignmind\broker')
)
$ErrorActionPreference = 'Stop'
$User = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$UserSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$Root = Split-Path -Parent $WorkspaceDir          # C:\CodeSovereignBroker  (the whole folder is cut off from inheritance)
$Spool = Join-Path $Root 'spool'
$Phrase = @{ Provision = "I approve creating the $Account account"; Remove = "I approve removing the $Account account" }
$Rights = @('SeBatchLogonRight', 'SeDenyInteractiveLogonRight', 'SeDenyRemoteInteractiveLogonRight', 'SeDenyNetworkLogonRight')
$ChildFiles = @('spool-child.js', 'engine.js', 'protocol.js', 'fileops.js', 'probe.js', 'os-probe.js')   # client code stays in the agent
$Sentinel = 'C:\CodeSovereignSentinel-default'                    # an ordinary folder with DEFAULT inherited permissions, to measure what the account can reach
$UserSentinel = Join-Path $env:USERPROFILE '.codesovereign-sentinel'  # a folder in YOUR profile (private by default), to confirm the account cannot read it

function Say($m) { Write-Host $m }
function Step($n, $text, [scriptblock]$do) {
  Say ("[{0}] {1}" -f $n, $text)
  if ($Mode -ne 'DryRun') { & $do }
}
# read the current rights lists, add or remove one SID in the four rights this design touches, apply only those lines (all other rights are left alone)
function Set-BrokerRights([string]$Sid, [bool]$Add) {
  $cur = Join-Path $StateDir 'secpol-current.inf'
  secedit /export /cfg $cur /areas USER_RIGHTS | Out-Null
  $lines = @{}
  foreach ($l in (Get-Content $cur)) { if ($l -match '^\s*(Se\w+)\s*=\s*(.*)$') { $lines[$Matches[1]] = @($Matches[2].Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ }) } }
  $out = @("[Unicode]", "Unicode=yes", "[Version]", 'signature="$CHICAGO$"', "Revision=1", "[Privilege Rights]")
  foreach ($r in $Rights) {
    $set = @(); if ($lines.ContainsKey($r)) { $set = @($lines[$r]) }
    $set = @($set | Where-Object { $_ -ne ('*' + $Sid) -and $_ -ne $Sid })
    if ($Add) { $set += ('*' + $Sid) }
    $out += ("{0} = {1}" -f $r, ($set -join ','))
  }
  $apply = Join-Path $StateDir 'secpol-apply.inf'
  $out | Set-Content $apply -Encoding Unicode
  secedit /configure /db (Join-Path $StateDir 'secpol.sdb') /cfg $apply /areas USER_RIGHTS | Out-Null
}

if ($Mode -ne 'DryRun') {
  if (-not $IsAdmin) { throw 'Provision/Remove need an elevated PowerShell opened by the user. Nothing was changed.' }
  if ($Consent -ne $Phrase[$Mode]) { throw ('Consent phrase missing or wrong. Nothing was changed. Required: "' + $Phrase[$Mode] + '"') }
  if ($Account -eq 'CodeSovereignSandbox' -or $Account -eq $env:USERNAME -or $Account -in @('Administrator', 'Guest')) { throw 'Refusing: the broker needs its own dedicated account (not the sandbox account, not yours, not a built-in).' }
}
Say ("Mode: $Mode   Account: $Account   Running as: $User   Elevated: $IsAdmin")
if ($Mode -eq 'DryRun') { Say 'DRY RUN: nothing below is executed. Current state of each item is shown where it can be read without elevation.' }

$exists = $null -ne (Get-LocalUser -Name $Account -ErrorAction SilentlyContinue)
Say ("State: account exists = $exists; install dir exists = $(Test-Path $InstallDir); workspace exists = $(Test-Path $WorkspaceDir); task exists = $($null -ne (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue))")

if ($Mode -ne 'Remove') {
  Step 1 "Create the folder $StateDir (administrators and SYSTEM only) for the change log; no credentials are ever written there." {
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
    icacls $StateDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
  }
  Step 2 "Create the standard local account '$Account': random 40-character password generated in memory, never shown, logged or saved; member of Users only (no Administrators, no Remote Desktop group); cannot change its password; password never expires so the task keeps working. Its SID (not a secret) is saved for removal." {
    $bytes = New-Object byte[] 30; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $pw = ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force
    New-LocalUser -Name $Account -Password $pw -PasswordNeverExpires -UserMayNotChangePassword -AccountNeverExpires -Description 'CodeSovereign file broker (no interactive use)' | Out-Null
    Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $Account   # Users only
    (Get-LocalUser -Name $Account).SID.Value | Set-Content (Join-Path $StateDir 'account.sid')
    Set-Variable -Name BrokerSecret -Value $pw -Scope Script
    ('{0} created account {1}' -f (Get-Date -Format o), $Account) | Add-Content (Join-Path $StateDir 'changes.log')
  }
  Step 3 "Create $Root with inheritance REMOVED (a new folder under C:\ otherwise inherits 'Authenticated Users: modify'). workspace = $Account modify, $User read and execute ONLY (the agent cannot write there directly). spool = $Account modify, $User modify. No existing folder's ACL is changed." {
    New-Item -ItemType Directory -Force -Path $WorkspaceDir, $Spool | Out-Null
    icacls $Root /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    icacls $WorkspaceDir /grant:r ("${Account}:(OI)(CI)M") ("*${UserSid}:(OI)(CI)RX") | Out-Null
    icacls $Spool /grant:r ("${Account}:(OI)(CI)M") ("*${UserSid}:(OI)(CI)M") | Out-Null
  }
  Step 4 "Install the broker child side (spool-child.js, engine.js, protocol.js, fileops.js, probe.js, os-probe.js from the repository; client code stays in the agent) to $InstallDir, with an administrator-owned broker.config.json (workspace, spool, size and time limits, overwrite off) and a SHA-256 manifest of all of them. Administrators and SYSTEM: full; Users (including $Account): read and execute only, so the broker can modify neither its code nor its limits." {
    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    foreach ($f in $ChildFiles) { Copy-Item -Path (Join-Path $RepoBrokerDir $f) -Destination $InstallDir -Force }
    $cfg = [ordered]@{ workspace = $WorkspaceDir; spool = $Spool; maxBytes = 65536; deadlineMs = 5000; allowOverwrite = $false; extensions = @('.txt', '.md', '.json', '.csv') }
    ($cfg | ConvertTo-Json) | Set-Content (Join-Path $InstallDir 'broker.config.json') -Encoding UTF8
    icacls $InstallDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
    $man = Join-Path $InstallDir 'manifest.sha256'
    ($ChildFiles + 'broker.config.json' | ForEach-Object { '{0}  {1}' -f (Get-FileHash (Join-Path $InstallDir $_) -Algorithm SHA256).Hash.ToLower(), $_ }) | Set-Content $man
  }
  Step 5 "Outbound firewall block for $Account (all protocols, all remote addresses). Windows Firewall does NOT filter loopback, so local services (for example Ollama on 127.0.0.1:11434) stay reachable; this is measured, not assumed." {
    $sid = (Get-LocalUser -Name $Account).SID.Value
    New-NetFirewallRule -DisplayName 'CodeSovereign broker: block outbound' -Direction Outbound -Action Block -LocalUser "D:(A;;CC;;;$sid)" -Profile Any -Enabled True | Out-Null
  }
  Step 6 "Account rights: add the account to 'Log on as a batch job' and to the deny lists for interactive, remote-interactive and network logon. The CURRENT lists are read and only this account's SID is added to those four rights (all other rights untouched); the original export is kept in $StateDir." {
    secedit /export /cfg (Join-Path $StateDir 'secpol-before.inf') /areas USER_RIGHTS | Out-Null
    Set-BrokerRights -Sid ((Get-LocalUser -Name $Account).SID.Value) -Add $true
    ('{0} added rights for {1}' -f (Get-Date -Format o), $Account) | Add-Content (Join-Path $StateDir 'changes.log')
  }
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
  }
  Step 8 "Create two sentinel folders for the acceptance measurement ($Sentinel with default permissions, $UserSentinel in your private profile; each holds one file named secret.txt with the text SENTINEL), and register a second on-demand task '${TaskName}Probe' that runs os-probe.js as $Account WITHOUT any Node restriction and writes its findings to the spool folder. This task exists only to measure what WINDOWS lets the account do; it runs no agent input." {
    New-Item -ItemType Directory -Force -Path $Sentinel, $UserSentinel | Out-Null
    foreach ($d in $Sentinel, $UserSentinel) { 'SENTINEL' | Set-Content (Join-Path $d 'secret.txt') }
    $pc = [ordered]@{ workspace = $WorkspaceDir; spool = $Spool; install = $InstallDir; loopbackPorts = @(11434); internet = @{ host = '1.1.1.1'; port = 443 }; sentinels = @(
        @{ name = 'default-permission folder on C:\ (sentinel)'; path = $Sentinel; write = $true },
        @{ name = 'your private profile (sentinel)'; path = $UserSentinel; write = $true },
        @{ name = 'C:\RecoveredProjects (all projects)'; path = 'C:\RecoveredProjects'; write = $false },
        @{ name = 'Node install folder'; path = (Split-Path -Parent (Get-Command node.exe).Source); write = $false },
        @{ name = 'C:\Windows\System32\config (registry hives)'; path = 'C:\Windows\System32\config'; write = $false }) }
    ($pc | ConvertTo-Json -Depth 5) | Set-Content (Join-Path $InstallDir 'os-probe.config.json') -Encoding UTF8
    # the new config and probe join the manifest
    $man = Join-Path $InstallDir 'manifest.sha256'
    ($ChildFiles + 'broker.config.json' + 'os-probe.config.json' | ForEach-Object { '{0}  {1}' -f (Get-FileHash (Join-Path $InstallDir $_) -Algorithm SHA256).Hash.ToLower(), $_ }) | Set-Content $man
    $node = (Get-Command node.exe).Source
    $act = New-ScheduledTaskAction -Execute $node -Argument "`"$InstallDir\os-probe.js`" `"$InstallDir\os-probe.config.json`" `"$Spool\os-probe-result.json`"" -WorkingDirectory $WorkspaceDir
    $set = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($script:BrokerSecret))
    Register-ScheduledTask -TaskName "${TaskName}Probe" -Action $act -Settings $set -User $Account -Password $plain -RunLevel Limited -Force | Out-Null
    $plain = $null; Remove-Variable BrokerSecret -Scope Script   # the in-memory secret is discarded here; Windows alone holds the credential from now on
    $svc = New-Object -ComObject 'Schedule.Service'; $svc.Connect(); $svc.GetFolder('\').GetTask("${TaskName}Probe").SetSecurityDescriptor("D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;GRGX;;;$UserSid)", 0)
  }
  Say 'After provisioning (separately authorised): tell the agent. It will run scripts\m39-acceptance.js (not elevated), which starts the probe task, reads its findings, and tests the broker; review every ALLOWED outside the workspace before the broker is switched on.'
} else {
  Step 1 "Stop and unregister the tasks '$TaskName' and '${TaskName}Probe'." { foreach ($tn in $TaskName, "${TaskName}Probe") { Stop-ScheduledTask -TaskName $tn -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName $tn -Confirm:$false -ErrorAction SilentlyContinue } }
  Step 2 "Remove the firewall rule 'CodeSovereign broker: block outbound'." { Get-NetFirewallRule -DisplayName 'CodeSovereign broker: block outbound' -ErrorAction SilentlyContinue | Remove-NetFirewallRule }
  Step 3 "Remove this account's SID from the four logon-right lists (every other entry is kept), using the SID saved in $StateDir\account.sid." { $sidFile = Join-Path $StateDir 'account.sid'; if (Test-Path $sidFile) { Set-BrokerRights -Sid ((Get-Content $sidFile).Trim()) -Add $false } }
  Step 4 "Delete the account '$Account' and its profile (if any). Files it created inside $Root are NOT deleted automatically." { Remove-LocalUser -Name $Account -ErrorAction SilentlyContinue }
  Step 5 "Remove $InstallDir and the two sentinel folders ($Sentinel, $UserSentinel; each holds only secret.txt). The workspace and spool under $Root are left for you to inspect and delete: $Root" { Remove-Item -Recurse -Force $InstallDir -ErrorAction SilentlyContinue; foreach ($d in $Sentinel, $UserSentinel) { if ((Test-Path $d) -and ((Get-ChildItem $d -Force | Measure-Object).Count -le 1)) { Remove-Item -Recurse -Force $d } } }
  Say "ACL restoration: $Root was created by provisioning, so removal means deleting it after inspection; no existing folder's ACL was changed. The local security policy changes are undone by step 3 (the original export, secpol-before.inf, stays in $StateDir for comparison)."
}
Say ('Done (' + $Mode + ').')

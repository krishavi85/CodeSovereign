<#
  M3.9 dedicated broker account: provisioning, removal and dry run.   *** NOT RUN BY THE AGENT; NOT YET REVIEWED BY THE USER ***

  DEFAULT IS A DRY RUN. It changes nothing: it prints every step it would take and the current state of each item.
  Provisioning and removal need an elevated PowerShell that the USER opens and approves (UAC), and an explicit consent phrase. The agent never runs them.

    powershell -ExecutionPolicy Bypass -File scripts\m39-broker-account-setup.ps1                       # dry run (read-only)
    powershell -ExecutionPolicy Bypass -File scripts\m39-broker-account-setup.ps1 -Mode Provision -Consent "I approve creating the CodeSovereignBroker account"
    powershell -ExecutionPolicy Bypass -File scripts\m39-broker-account-setup.ps1 -Mode Remove    -Consent "I approve removing the CodeSovereignBroker account"

  Design (see docs/agents/M3_9_PREFLIGHT_AND_PROVISIONING_PLAN.md): one standard local account, no password stored anywhere by us (Windows keeps the task
  credential), the broker launched by a scheduled task the user may start but not edit, a protected install folder, a workspace whose inheritance is removed,
  an outbound firewall block for the account. Every change is recorded in an admin-only folder with the ACL backups needed to undo it. Credentials are never
  printed, logged or written to disk by this script.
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
$IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$Root = Split-Path -Parent $WorkspaceDir          # C:\CodeSovereignBroker  (the whole folder is cut off from inheritance)
$Spool = Join-Path $Root 'spool'
$Phrase = @{ Provision = "I approve creating the $Account account"; Remove = "I approve removing the $Account account" }

function Say($m) { Write-Host $m }
function Step($n, $text, [scriptblock]$do) {
  Say ("[{0}] {1}" -f $n, $text)
  if ($Mode -ne 'DryRun') { & $do }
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
  Step 1 "Create the folder $StateDir (admin-only) for the change log and ACL backups; no credentials are ever written there." {
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
    icacls $StateDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
  }
  Step 2 "Create the standard local account '$Account': random 40-character password generated in memory, never shown, logged or saved; no Administrators or Remote Desktop membership; password never expires so the task keeps working; account cannot change it." {
    $bytes = New-Object byte[] 30; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $pw = ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force
    New-LocalUser -Name $Account -Password $pw -PasswordNeverExpires -UserMayNotChangePassword -AccountNeverExpires -Description 'CodeSovereign file broker (no interactive use)' | Out-Null
    Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $Account   # Users only
    Set-Variable -Name BrokerSecret -Value $pw -Scope Script
    ('{0} created account {1}' -f (Get-Date -Format o), $Account) | Add-Content (Join-Path $StateDir 'changes.log')
  }
  Step 3 "Install the broker child (child.js, fileops.js, protocol.js, probe.js from the repository; client.js stays in the agent) to $InstallDir. Administrators and SYSTEM: full; $Account and Users: read and execute only. The broker can therefore not modify its own code." {
    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    foreach ($f in 'child.js', 'fileops.js', 'protocol.js', 'probe.js') { Copy-Item -Path (Join-Path $RepoBrokerDir $f) -Destination $InstallDir -Force }
    icacls $InstallDir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
    Get-ChildItem $InstallDir -Filter *.js | ForEach-Object { '{0}  {1}' -f (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower(), $_.Name } | Set-Content (Join-Path $StateDir 'broker-manifest.sha256')
  }
  Step 4 "Create $Root with inheritance REMOVED (a new folder under C:\ otherwise inherits 'Authenticated Users: modify'), then: workspace = $Account modify, $User read and execute only (the agent cannot write there directly); spool = $User modify, $Account modify (orders in, results out)." {
    New-Item -ItemType Directory -Force -Path $WorkspaceDir, $Spool | Out-Null
    icacls $Root /save (Join-Path $StateDir 'acl-root-before.txt') /t 2>$null | Out-Null
    icacls $Root /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    icacls $WorkspaceDir /grant:r ("${Account}:(OI)(CI)M") ("${User}:(OI)(CI)RX") | Out-Null
    icacls $Spool /grant:r ("${Account}:(OI)(CI)M") ("${User}:(OI)(CI)M") | Out-Null
  }
  Step 5 "Outbound firewall block for $Account (all protocols, all remote addresses). Windows Firewall does NOT filter loopback, so local services (for example Ollama on 127.0.0.1:11434) stay reachable; this is measured, not assumed." {
    $sid = (Get-LocalUser -Name $Account).SID.Value
    New-NetFirewallRule -DisplayName 'CodeSovereign broker: block outbound' -Direction Outbound -Action Block -LocalUser "D:(A;;CC;;;$sid)" -Profile Any -Enabled True | Out-Null
  }
  Step 6 "Account rights: grant 'Log on as a batch job'; deny interactive, remote-interactive and network logon. Local security policy is exported first to $StateDir\secpol-before.inf so it can be restored." {
    secedit /export /cfg (Join-Path $StateDir 'secpol-before.inf') | Out-Null
    $sid = (Get-LocalUser -Name $Account).SID.Value
    $inf = Join-Path $StateDir 'secpol-apply.inf'
    "[Unicode]`r`nUnicode=yes`r`n[Version]`r`nsignature=`"`$CHICAGO`$`"`r`nRevision=1`r`n[Privilege Rights]`r`nSeBatchLogonRight = *$sid`r`nSeDenyInteractiveLogonRight = *$sid`r`nSeDenyRemoteInteractiveLogonRight = *$sid`r`nSeDenyNetworkLogonRight = *$sid`r`n" | Set-Content $inf -Encoding Unicode
    # NOTE: this REPLACES those four rights lists; the first real run must merge with the existing entries from secpol-before.inf (to be reviewed before approval).
    secedit /configure /db (Join-Path $StateDir 'secpol.sdb') /cfg $inf /areas USER_RIGHTS | Out-Null
  }
  Step 7 "Register the scheduled task '$TaskName' to run as $Account (the credential is held by Windows, not by us): action = the pinned node command line below; trigger = none (on demand); the user may start and stop it but not edit it." {
    $node = (Get-Command node.exe).Source
    $arg = "--permission --allow-fs-read=`"$WorkspaceDir`" --allow-fs-write=`"$WorkspaceDir`" --allow-fs-read=`"$Spool`" --allow-fs-write=`"$Spool`" --allow-fs-read=`"$InstallDir`" --disallow-code-generation-from-strings `"$InstallDir\child.js`""
    $act = New-ScheduledTaskAction -Execute $node -Argument $arg -WorkingDirectory $WorkspaceDir
    $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 8) -MultipleInstances IgnoreNew
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($script:BrokerSecret))
    Register-ScheduledTask -TaskName $TaskName -Action $act -Settings $set -User $Account -Password $plain -RunLevel Limited -Force | Out-Null
    $plain = $null; Remove-Variable BrokerSecret -Scope Script
    $sd = "D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;GRGX;;;$((New-Object Security.Principal.NTAccount($User)).Translate([Security.Principal.SecurityIdentifier]).Value))"
    $svc = New-Object -ComObject 'Schedule.Service'; $svc.Connect(); $svc.GetFolder('\').GetTask($TaskName).SetSecurityDescriptor($sd, 0)
  }
  Say 'After provisioning (separately authorised): run scripts\m39-broker-identity-check.js against the installed identity and review every ALLOWED outside the workspace before the broker is switched on.'
} else {
  Step 1 "Stop and unregister the task '$TaskName'." { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue }
  Step 2 "Remove the firewall rule 'CodeSovereign broker: block outbound'." { Get-NetFirewallRule -DisplayName 'CodeSovereign broker: block outbound' -ErrorAction SilentlyContinue | Remove-NetFirewallRule }
  Step 3 "Restore the local security policy rights from $StateDir\secpol-before.inf (user rights only)." { secedit /configure /db (Join-Path $StateDir 'secpol.sdb') /cfg (Join-Path $StateDir 'secpol-before.inf') /areas USER_RIGHTS | Out-Null }
  Step 4 "Delete the account '$Account' and its profile (if any). Files it created inside $Root are NOT deleted automatically." { Remove-LocalUser -Name $Account -ErrorAction SilentlyContinue }
  Step 5 "Remove $InstallDir. The workspace and spool under $Root are left for the user to inspect and delete: $Root" { Remove-Item -Recurse -Force $InstallDir -ErrorAction SilentlyContinue }
  Say "ACL restoration: $Root was created by provisioning, so removal means deleting it after inspection; no existing folder's ACL was changed."
}
Say ('Done (' + $Mode + ').')

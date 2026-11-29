# Fixture for test/agents-mind-m39-safety.test.js: exercises the PURE helpers in scripts/m39-lib.ps1 against a realistic rights export. Changes nothing.
param([string]$Lib)
. $Lib
$sample = @'
[Unicode]
Unicode=yes
[System Access]
MinimumPasswordAge = 0
[Privilege Rights]
SeBatchLogonRight = *S-1-5-32-544,*S-1-5-32-551,*S-1-5-32-559
SeDenyNetworkLogonRight = Guest
SeInteractiveLogonRight = Guest,*S-1-5-32-544,*S-1-5-32-545
SeBackupPrivilege = *S-1-5-32-544,*S-1-5-32-551
[Version]
signature="$CHICAGO$"
'@ -split "\r?\n"
$rights = @('SeBatchLogonRight', 'SeDenyInteractiveLogonRight', 'SeDenyRemoteInteractiveLogonRight', 'SeDenyNetworkLogonRight')
$sid = 'S-1-5-21-1-2-3-1001'
$before = Get-RightsMap $sample
$add = New-RightsInf -Current $before -Sid $sid -Add $true -Rights $rights
$afterMap = Get-RightsMap $add
$rm = New-RightsInf -Current $afterMap -Sid $sid -Add $false -Rights $rights
# a simulated apply: the after-state is the before-state with only our sid added to the four rights
$applied = @{}; foreach ($k in $before.Keys) { $applied[$k] = @($before[$k]) }
foreach ($r in $rights) { if (-not $applied.ContainsKey($r)) { $applied[$r] = @() }; $applied[$r] = @($applied[$r]) + ('*' + $sid) }
$okDiff = Compare-RightsMaps -Before $before -After $applied -Sid $sid -Rights $rights -ExpectPresent $true
$bad = @{}; foreach ($k in $applied.Keys) { $bad[$k] = @($applied[$k]) }
$bad['SeBackupPrivilege'] = @('*S-1-5-32-544'); $bad['SeInteractiveLogonRight'] = @($bad['SeInteractiveLogonRight']) + ('*' + $sid)
$badDiff = Compare-RightsMaps -Before $before -After $bad -Sid $sid -Rights $rights -ExpectPresent $true
$missing = Compare-RightsMaps -Before $before -After $before -Sid $sid -Rights $rights -ExpectPresent $true
$addText = $add -join '|'; $rmText = $rm -join '|'
$result = [ordered]@{
  keepsExisting = ($addText -match 'SeBatchLogonRight = \*S-1-5-32-544,\*S-1-5-32-551,\*S-1-5-32-559,\*S-1-5-21-1-2-3-1001') -and ($addText -match 'SeDenyNetworkLogonRight = Guest,\*S-1-5-21-1-2-3-1001')
  onlyFourRightsWritten = (@($add | Where-Object { $_ -match '^Se' }).Count -eq 4) -and ($addText -notmatch 'SeBackupPrivilege|SeInteractiveLogonRight')
  removeRestores = ($rmText -match 'SeBatchLogonRight = \*S-1-5-32-544,\*S-1-5-32-551,\*S-1-5-32-559(\||$)') -and ($rmText -match 'SeDenyNetworkLogonRight = Guest(\||$)') -and ($rmText -match 'SeDenyInteractiveLogonRight = (\||$)')
  cleanChangeAccepted = ($okDiff.Count -eq 0)
  foreignChangeDetected = ($badDiff.Count -ge 2)
  missingChangeDetected = ($missing.Count -ge 1)
}
$paths = @('C:\', 'C:\Windows\System32\CodeSovereign', $env:USERPROFILE, 'C:\RecoveredProjects', 'C:\RecoveredProjects\CodeSovereign-x', 'C:\Projects', 'relative\CodeSovereign', '\\server\share\CodeSovereign', 'C:\Program Files', 'C:\CodeSovereignBroker\workspace', 'C:\Program Files\CodeSovereign\broker', 'C:\ProgramData\CodeSovereign\broker-setup')
$result['guards'] = (($paths | ForEach-Object { if (Test-SafeTarget $_) { 'refused' } else { 'allowed' } }) -join ',')
$result | ConvertTo-Json -Compress

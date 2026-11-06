# M3.9 setup helpers: PURE functions (no system access) so they can be unit-tested without administrator rights. Dot-sourced by m39-broker-account-setup.ps1.

# Parse the [Privilege Rights] lines of a `secedit /export` file into @{ SeRight = @('*S-1-..', 'Guest', ...) }
function Get-RightsMap([string[]]$Lines) {
  $map = @{}
  $in = $false
  foreach ($l in $Lines) {
    if ($l -match '^\s*\[(.+)\]\s*$') { $in = ($Matches[1] -eq 'Privilege Rights'); continue }
    if ($in -and $l -match '^\s*(Se\w+)\s*=\s*(.*)$') { $map[$Matches[1]] = @($Matches[2].Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }
  }
  return $map
}

# Build the INF that adds (or removes) ONE sid in exactly the listed rights, keeping every existing entry of those rights. Rights not listed are not written.
function New-RightsInf([hashtable]$Current, [string]$Sid, [bool]$Add, [string[]]$Rights) {
  $out = @('[Unicode]', 'Unicode=yes', '[Version]', 'signature="$CHICAGO$"', 'Revision=1', '[Privilege Rights]')
  foreach ($r in $Rights) {
    $set = @(); if ($Current.ContainsKey($r)) { $set = @($Current[$r]) }
    $set = @($set | Where-Object { $_ -ne ('*' + $Sid) -and $_ -ne $Sid })
    if ($Add) { $set += ('*' + $Sid) }
    $out += ('{0} = {1}' -f $r, ($set -join ','))
  }
  return $out
}

# Compare two rights maps. Returns the list of differences that are NOT "this sid added to / removed from one of $Rights". Empty list = nothing else changed.
function Compare-RightsMaps([hashtable]$Before, [hashtable]$After, [string]$Sid, [string[]]$Rights, [bool]$ExpectPresent) {
  $problems = @()
  $names = @($Before.Keys) + @($After.Keys) | Sort-Object -Unique
  foreach ($n in $names) {
    $b = @(); if ($Before.ContainsKey($n)) { $b = @($Before[$n]) }
    $a = @(); if ($After.ContainsKey($n)) { $a = @($After[$n]) }
    $bs = @($b | Where-Object { $_ -ne ('*' + $Sid) -and $_ -ne $Sid } | Sort-Object)
    $as = @($a | Where-Object { $_ -ne ('*' + $Sid) -and $_ -ne $Sid } | Sort-Object)
    if (($bs -join '|') -ne ($as -join '|')) { $problems += ("{0}: entries other than this account's changed" -f $n) }
    $has = ($a -contains ('*' + $Sid)) -or ($a -contains $Sid)
    if ($Rights -contains $n) { if ($has -ne $ExpectPresent) { $problems += ("{0}: this account's entry is {1}, expected {2}" -f $n, $has, $ExpectPresent) } }
    elseif ($has) { $problems += ("{0}: this account was added to a right this design does not touch" -f $n) }
  }
  return $problems
}

# A folder this script is allowed to create and later delete: absolute, not a root, not a system or profile folder, and named for CodeSovereign.
function Test-SafeTarget([string]$Path) {
  if ([string]::IsNullOrWhiteSpace($Path) -or -not [IO.Path]::IsPathRooted($Path)) { return 'must be an absolute path' }
  if ($Path -match '^\\\\') { return 'network paths are not allowed' }
  $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')
  if ($full -match '^[A-Za-z]:$') { return 'a drive root is not allowed' }
  if (($full.Split('\') | Where-Object { $_ }).Count -lt 2) { return 'too shallow' }
  foreach ($bad in @($env:SystemRoot, $env:USERPROFILE, $env:ProgramFiles, ${env:ProgramFiles(x86)}, 'C:\Users', 'C:\RecoveredProjects')) {
    if ($bad -and ($full -ieq $bad.TrimEnd('\'))) { return "$bad itself is not allowed" }
  }
  if ($full -notmatch '(?i)CodeSovereign') { return 'the folder name must contain CodeSovereign so that only folders belonging to this installation are ever created or deleted' }
  foreach ($under in @('C:\RecoveredProjects\')) { if ($full.StartsWith($under, [StringComparison]::OrdinalIgnoreCase)) { return 'folders under C:\RecoveredProjects are not allowed (existing projects are never touched)' } }
  if ($full.StartsWith($env:SystemRoot, [StringComparison]::OrdinalIgnoreCase)) { return 'the Windows folder is not allowed' }
  return $null
}

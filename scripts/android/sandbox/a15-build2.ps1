# A15 Build 2 of 2 (authorized in chat). Run from a PowerShell terminal: the same context that ran Build 1.
# 1. pre-launch checks against Build 1's recorded values (any difference: stop, no Sandbox is started)
# 2. ONE offline Sandbox build with the reproducibility option, evidence a15-repro-build2.json
# 3. post-run recheck of the content fingerprints
$A = 'C:\RecoveredProjects\CodeSovereign-app-a15'
$E = "$A\docs\plans\evidence"
node "$A\scripts\android\sandbox\a15-fingerprints.js" pre "$E\a15-prelaunch-build1.json" "$E\a15-prelaunch-build2-powershell.json"
if ($LASTEXITCODE -eq 0) {
  node "$A\scripts\android\sandbox\offline-live.js" offline C:\RecoveredProjects\a5-project --repro --evidence a15-repro-build2.json
  node "$A\scripts\android\sandbox\a15-fingerprints.js" post "$E\a15-prelaunch-build2-powershell.json" "$E\a15-postlaunch-build2-powershell.json"
} else {
  Write-Host 'PRE-LAUNCH CHECK FAILED - no Sandbox was started'
}

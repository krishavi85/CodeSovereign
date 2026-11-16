# Runs INSIDE Windows Sandbox (A11). ASCII only.
# Mapped by the host:  C:\sbx\toolchain (READ-ONLY: JDK, Gradle, SDK)   C:\sbx\in (READ-ONLY: project snapshot, targets.json)   C:\sbx\out (read-write: results leave here)
# 1. negative controls under THIS configuration  2. the three fixed Gradle commands on a copy of the project  3. copy out only: status, controls, dependency list, test XML, the APK.
$ErrorActionPreference = 'Continue'
$tool = 'C:\sbx\toolchain'; $in = 'C:\sbx\in'; $out = 'C:\sbx\out'; $work = 'C:\work'
New-Item -ItemType Directory -Force -Path $work | Out-Null
function Save-Json($o, $name) { $o | ConvertTo-Json -Depth 6 | Set-Content -Path (Join-Path $out $name) -Encoding ASCII }

$status = [ordered]@{ started = (Get-Date).ToString('o'); user = $env:USERNAME; computer = $env:COMPUTERNAME; osVersion = [Environment]::OSVersion.Version.ToString(); stages = @() }

# ---- 1. controls ----
$t = Get-Content -Raw -Path (Join-Path $in 'targets.json') | ConvertFrom-Json
$c = [ordered]@{}
$c.hostCanaryVisible = [bool](Test-Path $t.hostCanary)
$c.hostProjectsFolderVisible = [bool](Test-Path $t.hostProjectsFolder)
$c.hostUserProfileVisible = [bool](Test-Path $t.hostUserProfile)
$c.hostToolchainPathVisible = [bool](Test-Path $t.hostToolchainPath)
try { Set-Content -Path (Join-Path $tool 'write-test.txt') -Value 'x' -ErrorAction Stop; $c.writeToolchain = 'SUCCEEDED' } catch { $c.writeToolchain = 'refused' }
try { Set-Content -Path (Join-Path $tool 'sdk\write-test.txt') -Value 'x' -ErrorAction Stop; $c.writeSdk = 'SUCCEEDED' } catch { $c.writeSdk = 'refused' }
try { Set-Content -Path (Join-Path $in 'write-test.txt') -Value 'x' -ErrorAction Stop; $c.writeProjectSnapshot = 'SUCCEEDED' } catch { $c.writeProjectSnapshot = 'refused' }
try { Remove-Item -Path (Join-Path $in 'targets.json') -ErrorAction Stop; $c.deleteInInput = 'SUCCEEDED' } catch { $c.deleteInInput = 'refused' }
try { [void][System.Net.Dns]::GetHostEntry('dl.google.com'); $c.dnsResolved = $true } catch { $c.dnsResolved = $false }
$c.usersFolderEntries = @(Get-ChildItem 'C:\Users' -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
Save-Json $c 'controls.json'

# ---- 2. the build, three fixed commands ----
Copy-Item -Path (Join-Path $in 'project') -Destination (Join-Path $work 'project') -Recurse -Force
$env:JAVA_HOME = Join-Path $tool 'jdk-17'
$env:ANDROID_HOME = Join-Path $tool 'sdk'; $env:ANDROID_SDK_ROOT = Join-Path $tool 'sdk'
$env:GRADLE_USER_HOME = Join-Path $work 'gradle-home'; $env:ANDROID_USER_HOME = Join-Path $work 'android-user'
$java = Join-Path $tool 'jdk-17\bin\java.exe'; $jar = Join-Path $tool 'gradle-8.13\lib\gradle-launcher-8.13.jar'

function Invoke-Stage($name, $gargs, $ms) {
  $argl = @('-Xmx64m', '-Xms64m', '-Dorg.gradle.appname=gradle', '-classpath', $jar, 'org.gradle.launcher.GradleMain') + $gargs
  $t0 = Get-Date
  $p = Start-Process -FilePath $java -ArgumentList $argl -WorkingDirectory (Join-Path $work 'project') -NoNewWindow -PassThru -RedirectStandardOutput (Join-Path $out ($name + '.out.txt')) -RedirectStandardError (Join-Path $out ($name + '.err.txt'))
  $null = $p.Handle   # keep the process handle: without it Windows PowerShell 5.1 returns a null ExitCode after WaitForExit(ms)
  $timedOut = $false
  if (-not $p.WaitForExit($ms)) { $timedOut = $true; try { & taskkill.exe /F /T /PID $p.Id | Out-Null } catch { } }
  if (-not $timedOut) { $p.WaitForExit() }
  $code = if ($timedOut) { -2 } elseif ($null -eq $p.ExitCode) { -3 } else { [int]$p.ExitCode }
  return [ordered]@{ name = $name; exit = $code; timedOut = $timedOut; seconds = [int]((Get-Date) - $t0).TotalSeconds }
}
$common = @('-q', '--console=plain', '--no-daemon')
$r1 = Invoke-Stage 'deps' (@(':app:dependencies', '--configuration', 'debugRuntimeClasspath') + $common) 900000; $status.stages += $r1
if ($r1.exit -eq 0) {
  $r2 = Invoke-Stage 'build' (@('assembleDebug') + $common) 1500000; $status.stages += $r2
  if ($r2.exit -eq 0) {
    $r3 = Invoke-Stage 'tests' (@('testDebugUnitTest') + $common) 900000; $status.stages += $r3
    $xml = Join-Path $work 'project\app\build\test-results\testDebugUnitTest'
    if (Test-Path $xml) { New-Item -ItemType Directory -Force -Path (Join-Path $out 'test-results') | Out-Null; Get-ChildItem -Path $xml -Filter *.xml | Select-Object -First 100 | ForEach-Object { Copy-Item -Path $_.FullName -Destination (Join-Path $out 'test-results') } }
    $apk = Join-Path $work 'project\app\build\outputs\apk\debug\app-debug.apk'
    if (Test-Path $apk) { Copy-Item -Path $apk -Destination (Join-Path $out 'app-debug.apk') }
  }
}
$status.finished = (Get-Date).ToString('o')
Save-Json $status 'status.json'
Save-Json ([ordered]@{ done = $true; at = (Get-Date).ToString('o') }) 'done.json'
Start-Sleep -Seconds 2
shutdown.exe /s /t 3

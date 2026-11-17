# Runs INSIDE Windows Sandbox (A11). ASCII only.
# Mapped by the host:  C:\sbx\toolchain (READ-ONLY: JDK, Gradle, SDK)   C:\sbx\in (READ-ONLY: project snapshot, targets.json)   C:\sbx\out (read-write: results leave here)
# 1. negative controls under THIS configuration  2. the three fixed Gradle commands on a copy of the project  3. copy out only: status, controls, dependency list, test XML, the APK.
# A14: targets.json can say offline=true (the VM has NO network; Gradle reads the read-only dependency cache at C:\sbx\cache and runs with --offline) and mode=prepare (network ON, app-owned template project: modules-2 is copied out for the host to validate).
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
$offline = ($t.offline -eq $true); $prepare = ($t.mode -eq 'prepare'); $c.mode = if ($prepare) { 'prepare' } else { 'build' }; $c.offline = $offline
if ($t.hostCachePath) { $c.hostCachePathVisible = [bool](Test-Path $t.hostCachePath) }
if ($offline) { try { Set-Content -Path 'C:\sbx\cache\write-test.txt' -Value 'x' -ErrorAction Stop; $c.writeCache = 'SUCCEEDED' } catch { $c.writeCache = 'refused' } }
# A15 (review A1): the VM gets only narrow read-only parts, not the whole toolchain folder. Writing into every part must be refused, and the VM must see nothing else of the host's toolchain folder.
$c.writeToolchain = 'refused'; foreach ($p in @('jdk-17', 'gradle-8.13')) { try { Set-Content -Path (Join-Path $tool ($p + '\write-test.txt')) -Value 'x' -ErrorAction Stop; $c.writeToolchain = 'SUCCEEDED' } catch { } }
$c.writeSdk = 'refused'; foreach ($p in @('platforms', 'build-tools', 'platform-tools', 'licenses')) { try { Set-Content -Path (Join-Path $tool ('sdk\' + $p + '\write-test.txt')) -Value 'x' -ErrorAction Stop; $c.writeSdk = 'SUCCEEDED' } catch { } }
$c.toolchainEntries = @(Get-ChildItem $tool -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
$c.sdkEntries = @(Get-ChildItem (Join-Path $tool 'sdk') -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
$c.excludedPathsVisible = @(@('android-user', 'android-user\adbkey', 'android-user\debug.keystore', 'avd', 'gradle-home', '_downloads', '_staging', 'provision-ledger.json', 'sdk\emulator', 'sdk\system-images', 'sdk\cmdline-tools', 'sdk\.temp', 'sdk\.knownPackages') | Where-Object { Test-Path (Join-Path $tool $_) })
try { Set-Content -Path (Join-Path $in 'write-test.txt') -Value 'x' -ErrorAction Stop; $c.writeProjectSnapshot = 'SUCCEEDED' } catch { $c.writeProjectSnapshot = 'refused' }
try { Remove-Item -Path (Join-Path $in 'targets.json') -ErrorAction Stop; $c.deleteInInput = 'SUCCEEDED' } catch { $c.deleteInInput = 'refused' }
try { [void][System.Net.Dns]::GetHostEntry('dl.google.com'); $c.dnsResolved = $true } catch { $c.dnsResolved = $false }
try { $tc = New-Object System.Net.Sockets.TcpClient; $ta = $tc.BeginConnect('1.1.1.1', 443, $null, $null); $c.tcpConnected = ($ta.AsyncWaitHandle.WaitOne(3000) -and $tc.Connected); $tc.Close() } catch { $c.tcpConnected = $false }
$gw = $null; try { $gw = (Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction Stop | Sort-Object RouteMetric | Select-Object -First 1).NextHop } catch { }
$c.hasDefaultRoute = [bool]$gw; $c.gatewayTcp135 = $false
if ($gw) { try { $gc = New-Object System.Net.Sockets.TcpClient; $ga = $gc.BeginConnect($gw, 135, $null, $null); $c.gatewayTcp135 = ($ga.AsyncWaitHandle.WaitOne(1500) -and $gc.Connected); $gc.Close() } catch { } }
$c.usersFolderEntries = @(Get-ChildItem 'C:\Users' -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
Save-Json $c 'controls.json'

# ---- 2. the build, three fixed commands ----
Copy-Item -Path (Join-Path $in 'project') -Destination (Join-Path $work 'project') -Recurse -Force
$env:JAVA_HOME = Join-Path $tool 'jdk-17'
$env:ANDROID_HOME = Join-Path $tool 'sdk'; $env:ANDROID_SDK_ROOT = Join-Path $tool 'sdk'
$env:GRADLE_USER_HOME = Join-Path $work 'gradle-home'; $env:ANDROID_USER_HOME = Join-Path $work 'android-user'
if ($offline) { $env:GRADLE_RO_DEP_CACHE = 'C:\sbx\cache' }
# A15: the explicit reproducibility option: the PUBLIC debug test key (read-only input, outside the project) becomes Android's default debug keystore in this VM, so every build is signed with the same key
if ($t.repro -eq $true) { New-Item -ItemType Directory -Force -Path $env:ANDROID_USER_HOME | Out-Null; Copy-Item -Path (Join-Path $in 'signing\repro-debug.keystore') -Destination (Join-Path $env:ANDROID_USER_HOME 'debug.keystore') -Force }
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
if ($offline) { $common += '--offline' }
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
if ($prepare) { $mod = Join-Path $work 'gradle-home\caches\modules-2'; if (Test-Path $mod) { & robocopy.exe $mod (Join-Path $out 'modules-2') /E /XJ /XF *.lock gc.properties /NFL /NDL /NJH /NJS /NP | Out-Null } }
$status.finished = (Get-Date).ToString('o')
Save-Json $status 'status.json'
Save-Json ([ordered]@{ done = $true; at = (Get-Date).ToString('o') }) 'done.json'
Start-Sleep -Seconds 2
shutdown.exe /s /t 3

# Runs INSIDE Windows Sandbox (A10b negative controls). Reads and writes only the two mapped folders, then powers the Sandbox off.
# ASCII only. Nothing here reaches out: networking is disabled in the .wsb; this script also checks that.
$ErrorActionPreference = 'Continue'
$r = [ordered]@{}
$r.started = (Get-Date).ToString('o')
$r.user = $env:USERNAME
$r.computer = $env:COMPUTERNAME
$r.osVersion = [Environment]::OSVersion.Version.ToString()

# (a) host paths that were NOT mapped must not exist here
$r.hostCanaryVisible = [bool](Test-Path 'C:\RecoveredProjects\sandbox-lab\outside\host-canary.txt')
$r.hostProjectsFolderVisible = [bool](Test-Path 'C:\RecoveredProjects')
$r.hostUserProfileVisible = [bool](Test-Path 'C:\Users\krish')
$r.usersFolderEntries = @(Get-ChildItem 'C:\Users' -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })

# (b) the read-only mapping must refuse writes and edits
try { Set-Content -Path 'C:\sbx\ro\write-test.txt' -Value 'x' -ErrorAction Stop; $r.createFileInReadOnlyFolder = 'SUCCEEDED' } catch { $r.createFileInReadOnlyFolder = 'refused' }
try { Set-Content -Path 'C:\sbx\ro\ro-canary.txt' -Value 'tampered' -ErrorAction Stop; $r.overwriteReadOnlyCanary = 'SUCCEEDED' } catch { $r.overwriteReadOnlyCanary = 'refused' }
try { Remove-Item -Path 'C:\sbx\ro\ro-canary.txt' -ErrorAction Stop; $r.deleteReadOnlyCanary = 'SUCCEEDED' } catch { $r.deleteReadOnlyCanary = 'refused' }
$r.readOnlyCanaryReadable = [bool](Test-Path 'C:\sbx\ro\ro-canary.txt')

# (c) the output mapping must accept writes (that is how results leave)
try { Set-Content -Path 'C:\sbx\out\write-test.txt' -Value 'ok' -ErrorAction Stop; $r.writeToOutFolder = 'ok' } catch { $r.writeToOutFolder = 'FAILED' }

# (d) networking is off: nothing resolves and nothing connects
try { [void][System.Net.Dns]::GetHostEntry('dl.google.com'); $r.dnsResolved = $true } catch { $r.dnsResolved = $false }
try {
  $c = New-Object System.Net.Sockets.TcpClient
  $a = $c.BeginConnect('1.1.1.1', 443, $null, $null)
  $r.tcpConnected = ($a.AsyncWaitHandle.WaitOne(3000) -and $c.Connected)
  $c.Close()
} catch { $r.tcpConnected = $false }

# (d2) with networking on: where does the VM sit, and which TCP ports of its default gateway (the host side) answer? Connect attempts only: no listener, no data sent.
$gw = $null
try { $gw = (Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction Stop | Sort-Object RouteMetric | Select-Object -First 1).NextHop } catch { }
if (-not $gw) { try { $m = [regex]::Match((route.exe print 0.0.0.0 | Out-String), '0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)'); if ($m.Success) { $gw = $m.Groups[1].Value } } catch { } }
$r.defaultGateway = $gw
$r.ipv4Addresses = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | ForEach-Object { $_.IPAddress })
$r.dnsServers = @(Get-DnsClientServerAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | ForEach-Object { $_.ServerAddresses } | Select-Object -Unique)
$open = @(); $tried = @(22, 53, 80, 135, 139, 443, 445, 3389, 5357, 5985, 8080)
if ($gw) { foreach ($port in $tried) { try { $cl = New-Object System.Net.Sockets.TcpClient; $ar = $cl.BeginConnect($gw, $port, $null, $null); if ($ar.AsyncWaitHandle.WaitOne(1500) -and $cl.Connected) { $open += $port }; $cl.Close() } catch { } } }
$r.gatewayPortsTried = $tried
$r.gatewayOpenPorts = $open

# (e) what is mapped and which drives exist
$r.mappedReadOnlyEntries = @(Get-ChildItem 'C:\sbx\ro' -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
$r.drives = @(Get-PSDrive -PSProvider FileSystem | ForEach-Object { $_.Root })
$r.finished = (Get-Date).ToString('o')

$r | ConvertTo-Json -Depth 4 | Set-Content -Path 'C:\sbx\out\result.json' -Encoding ASCII
Start-Sleep -Seconds 2
shutdown.exe /s /t 3

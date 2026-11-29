#!/usr/bin/env node
'use strict';
/* Idle memory of the CodeSovereign app itself (the Electron process tree), so total-system figures can add it to the models'. Source tree, throwaway profile,
 * Dual-Brain screen NOT open and no model loaded. Reports summed WorkingSet and PrivateMemory of the whole tree.   node scripts/dual-brain/electron-memory.js <out.json> */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const root = path.join(__dirname, '..', '..');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'electron-mem-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (cmd) => spawnSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8', timeout: 20000 }).stdout;
(async () => {
  const child = spawn(require(path.join(root, 'node_modules', 'electron')), ['.', '--user-data-dir=' + ud, '--disable-gpu', '--in-process-gpu'], { cwd: root, stdio: 'ignore' });
  const samples = [];
  for (let i = 0; i < 4; i++) {
    await sleep(i === 0 ? 15000 : 5000);
    const j = ps(`$all = Get-CimInstance Win32_Process; $ids = @(${child.pid}); do { $n = $all | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId } | ForEach-Object { $_.ProcessId }; $ids += $n } while ($n); $p = Get-Process -Id $ids -ErrorAction SilentlyContinue; @{ procs = $p.Count; wsMb = [math]::Round(($p | Measure-Object WorkingSet64 -Sum).Sum/1MB); privMb = [math]::Round(($p | Measure-Object PrivateMemorySize64 -Sum).Sum/1MB) } | ConvertTo-Json -Compress`);
    try { samples.push(JSON.parse(j)); } catch (_) { /* skip */ }
  }
  spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' });
  const out = { measuredAt: new Date().toISOString(), samples, maxWorkingSetMb: Math.max(...samples.map((s) => s.wsMb)), maxPrivateMb: Math.max(...samples.map((s) => s.privMb)), note: 'idle app, no model loaded, Dual-Brain screen closed' };
  fs.writeFileSync(process.argv[2], JSON.stringify(out, null, 1)); console.log(JSON.stringify(out));
  try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_) { /* in use */ }
})();

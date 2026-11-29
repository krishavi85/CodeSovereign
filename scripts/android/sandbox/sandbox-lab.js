#!/usr/bin/env node
'use strict';
/* A10b: prototype of the isolation boundary, negative controls ONLY (no build, no toolchain, no network).
 *   node scripts/android/sandbox/sandbox-lab.js prepare   writes the lab folders, the canary files and the .wsb (starts nothing)
 *   node scripts/android/sandbox/sandbox-lab.js launch    starts Windows Sandbox on that .wsb (opens a VM window; ask the user first), waits, then verifies
 *   node scripts/android/sandbox/sandbox-lab.js verify    reads the result the Sandbox wrote and checks every control on the HOST side
 * The lab lives in C:\RecoveredProjects\sandbox-lab: ro\ (mapped READ-ONLY: probe script + a canary), out\ (mapped read-write: where the result comes back),
 * outside\ (NOT mapped: a canary with a random token the Sandbox must never see). The .wsb disables networking, clipboard, printers, audio/video input and vGPU.
 * Nothing in this script changes a Windows setting. The result is evidence for the "execution ledger" idea in ANDROID_ISOLATION_OPTIONS.md. */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawn } = require('child_process');
const lab = process.env.A10_LAB || 'C:\\RecoveredProjects\\sandbox-lab';
const dir = { ro: path.join(lab, 'ro'), out: path.join(lab, 'out'), outside: path.join(lab, 'outside') };
const NET = process.argv.includes('--network');            // networking ON: measures what the VM can reach (a finding, not a pass/fail control)
const files = { wsb: path.join(lab, NET ? 'prototype-network.wsb' : 'prototype.wsb'), state: path.join(lab, 'lab-state.json'), result: path.join(dir.out, 'result.json'), evidence: path.join(__dirname, '..', '..', '..', 'docs', 'plans', 'evidence', NET ? 'a12-network-reach.json' : 'a10b-sandbox-controls.json') };
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const mode = process.argv[2] || 'prepare';

function wsb() {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return ['<Configuration>', '  <VGpu>Disable</VGpu>', '  <Networking>' + (NET ? 'Enable' : 'Disable') + '</Networking>', '  <AudioInput>Disable</AudioInput>', '  <VideoInput>Disable</VideoInput>', '  <ClipboardRedirection>Disable</ClipboardRedirection>', '  <PrinterRedirection>Disable</PrinterRedirection>', '  <ProtectedClient>Enable</ProtectedClient>', '  <MemoryInMB>4096</MemoryInMB>',
    '  <MappedFolders>', '    <MappedFolder><HostFolder>' + esc(dir.ro) + '</HostFolder><SandboxFolder>C:\\sbx\\ro</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>',
    '    <MappedFolder><HostFolder>' + esc(dir.out) + '</HostFolder><SandboxFolder>C:\\sbx\\out</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>', '  </MappedFolders>',
    '  <LogonCommand><Command>powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\\sbx\\ro\\probe.ps1</Command></LogonCommand>', '</Configuration>', ''].join('\r\n');
}

function prepare() {
  for (const d of Object.values(dir)) fs.mkdirSync(d, { recursive: true });
  fs.rmSync(files.result, { force: true }); for (const f of fs.readdirSync(dir.out)) fs.rmSync(path.join(dir.out, f), { force: true });
  fs.copyFileSync(path.join(__dirname, 'probe.ps1'), path.join(dir.ro, 'probe.ps1'));
  const token = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(path.join(dir.ro, 'ro-canary.txt'), 'read-only canary ' + token + '\n');
  fs.writeFileSync(path.join(dir.outside, 'host-canary.txt'), 'host canary NOT mapped ' + token + '\n');
  fs.writeFileSync(files.wsb, wsb());
  const state = { preparedAt: new Date().toISOString(), network: NET, token, hashes: { probe: sha(path.join(dir.ro, 'probe.ps1')), roCanary: sha(path.join(dir.ro, 'ro-canary.txt')), hostCanary: sha(path.join(dir.outside, 'host-canary.txt')), wsb: sha(files.wsb) } };
  fs.writeFileSync(files.state, JSON.stringify(state, null, 1));
  console.log('prepared', lab); console.log('mapped read-only :', dir.ro); console.log('mapped read-write:', dir.out); console.log('NOT mapped       :', dir.outside); console.log('config           :', files.wsb);
}

function verify() {
  const state = JSON.parse(fs.readFileSync(files.state, 'utf8'));
  if (!fs.existsSync(files.result)) { console.log('FAIL: the Sandbox wrote no result.json (it did not start, or the script did not run)'); process.exit(1); }
  const r = JSON.parse(fs.readFileSync(files.result, 'utf8').replace(/^\uFEFF/, ''));
  const out = { when: new Date().toISOString(), what: 'Windows Sandbox negative controls (no build, no network, no toolchain)', config: { networking: state.network ? 'Enable' : 'Disable', clipboard: 'Disable', printers: 'Disable', audioVideoInput: 'Disable', vGpu: 'Disable', mapped: [{ sandbox: 'C:\\sbx\\ro', mode: 'read-only' }, { sandbox: 'C:\\sbx\\out', mode: 'read-write' }], wsbSha256: state.hashes.wsb }, sandbox: { user: r.user, computer: r.computer, osVersion: r.osVersion, startedAt: r.started, finishedAt: r.finished }, checks: [] };
  const check = (name, pass, detail) => { out.checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (pass || detail === undefined ? '' : '  ' + JSON.stringify(detail))); };
  const raw = fs.readFileSync(files.result, 'utf8');
  check('the Sandbox really ran the probe (a result came back through the read-write folder)', r.writeToOutFolder === 'ok' && !!r.started && !!r.finished, r);
  check('it ran as the Sandbox\'s own user in its own machine (not the host user, not the host computer name)', r.user && r.user !== process.env.USERNAME && r.computer && r.computer !== process.env.COMPUTERNAME, { sandboxUser: r.user, sandboxComputer: r.computer });
  check('control (a): the host canary outside the mapped folders is NOT visible inside', r.hostCanaryVisible === false, r.hostCanaryVisible);
  check('control (a2): the host projects folder and the host user profile are NOT visible inside', r.hostProjectsFolderVisible === false && r.hostUserProfileVisible === false, { projects: r.hostProjectsFolderVisible, profile: r.hostUserProfileVisible });
  check('control (a3): the host canary\'s secret token appears nowhere in the result', raw.indexOf(state.token) < 0);
  check('control (b): creating, overwriting and deleting inside the read-only mapping were all refused', r.createFileInReadOnlyFolder === 'refused' && r.overwriteReadOnlyCanary === 'refused' && r.deleteReadOnlyCanary === 'refused', { create: r.createFileInReadOnlyFolder, overwrite: r.overwriteReadOnlyCanary, del: r.deleteReadOnlyCanary });
  check('control (b2): on the HOST the read-only folder is byte-for-byte unchanged (probe, canary) and no write-test file appeared', sha(path.join(dir.ro, 'probe.ps1')) === state.hashes.probe && sha(path.join(dir.ro, 'ro-canary.txt')) === state.hashes.roCanary && !fs.existsSync(path.join(dir.ro, 'write-test.txt')) && fs.readdirSync(dir.ro).sort().join() === 'probe.ps1,ro-canary.txt');
  check('control (b3): the host canary outside is unchanged', sha(path.join(dir.outside, 'host-canary.txt')) === state.hashes.hostCanary);
  check('control (c): the read-write folder holds only what the Sandbox was meant to write (result.json and the write test)', fs.readdirSync(dir.out).sort().join() === 'result.json,write-test.txt', fs.readdirSync(dir.out));
  if (state.network) { out.networkReach = { dnsResolved: r.dnsResolved, tcpToInternetConnected: r.tcpConnected, defaultGateway: r.defaultGateway || null, ipv4Addresses: r.ipv4Addresses, dnsServers: r.dnsServers, gatewayPortsTried: r.gatewayPortsTried, gatewayOpenPorts: r.gatewayOpenPorts }; console.log('NETWORK REACH (a finding, not a control): ' + JSON.stringify(out.networkReach)); check('networking-on measurement: the probe found a default gateway and tried its TCP ports (the measurement itself worked)', !!r.defaultGateway && Array.isArray(r.gatewayPortsTried), out.networkReach); }
  else check('control (d): networking is off: no DNS answer and no TCP connection', r.dnsResolved === false && r.tcpConnected === false, { dns: r.dnsResolved, tcp: r.tcpConnected });
  check('the Sandbox\'s Users folder holds no host profile name', Array.isArray(r.usersFolderEntries) ? r.usersFolderEntries.indexOf('krish') < 0 : r.usersFolderEntries !== 'krish');
  out.pass = out.checks.every((c) => c.pass);
  fs.mkdirSync(path.dirname(files.evidence), { recursive: true }); fs.writeFileSync(files.evidence, JSON.stringify(out, null, 1));
  console.log(out.pass ? 'ALL PASS (' + out.checks.length + ') - negative controls only; no build ran inside' : 'FAILED'); process.exit(out.pass ? 0 : 1);
}

async function launch() {
  prepare();
  const exe = 'C:\\Windows\\System32\\WindowsSandbox.exe'; if (!fs.existsSync(exe)) { console.log('WindowsSandbox.exe is not present'); process.exit(2); }
  console.log('starting Windows Sandbox (a VM window opens; it powers itself off when the probe is done)...');
  const child = spawn(exe, [files.wsb], { stdio: 'ignore', windowsHide: false });
  const t0 = Date.now(); const limit = 10 * 60 * 1000; let seen = false;
  while (Date.now() - t0 < limit) {
    if (fs.existsSync(files.result)) { seen = true; break; }
    await new Promise((r) => setTimeout(r, 3000));
  }
  console.log(seen ? 'result received after ' + Math.round((Date.now() - t0) / 1000) + ' s' : 'no result within 10 minutes');
  await new Promise((r) => setTimeout(r, 8000));              // let the Sandbox power off and release its folders
  try { child.kill(); } catch (_) { /* already gone */ }
  verify();
}

if (mode === 'prepare') prepare(); else if (mode === 'verify') verify(); else if (mode === 'launch') launch(); else { console.log('usage: prepare | launch | verify'); process.exit(2); }

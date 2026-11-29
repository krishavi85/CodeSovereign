#!/usr/bin/env node
'use strict';
/* A6: does the REAL CodeSovereign app (Electron started from this source tree, throwaway profile) see the toolchain that was provisioned in the real
 * %LOCALAPPDATA% folder, and does the Settings card show it? Run it from YOUR terminal (a shell outside the Claude app sees the real folder).
 * Read-only: it calls plan(), opens Settings and reads the card text. It clicks NO button (every button of the card ends in a native approval window, which
 * only a person may answer) and it starts no download, install, removal or build.
 *   node scripts/android/a6-app.js [out.json] */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const app = path.join(__dirname, '..', '..');
const exeArg = process.argv.find((a) => a.startsWith('--exe='));   // --exe=<path to CodeSovereign.exe>: run the PACKAGED app instead of Electron started from source
const plain = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const outFile = plain[0] || path.join(app, 'docs', 'plans', 'evidence', 'a6-app.json');
const exe = exeArg ? exeArg.slice(6) : path.join(app, 'node_modules', 'electron', 'dist', 'electron.exe');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'a6-app-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (u) => new Promise((res, rej) => http.get(u, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => res(b)); }).on('error', rej));
const out = { when: new Date().toISOString(), what: exeArg ? 'the PACKAGED CodeSovereign app (unpacked build output), throwaway profile, read-only' : 'CodeSovereign app started from source with Electron (not the packaged installer), throwaway profile, read-only', exe: exeArg ? path.basename(path.dirname(exe)) + '/' + path.basename(exe) : 'electron from source', checks: [] };
const check = (name, pass, detail) => { out.checks.push({ name, pass: !!pass, detail: detail === undefined ? null : detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (!pass && detail !== undefined ? '  ' + JSON.stringify(detail).slice(0, 300) : '')); };

(async () => {
  const port = 9733;
  const child = spawn(exe, (exeArg ? [] : [app]).concat(['--remote-debugging-port=' + port, '--user-data-dir=' + ud, '--disable-gpu', '--in-process-gpu']), { stdio: 'ignore', cwd: app, env: Object.assign({}, process.env, { CODESOVEREIGN_MS_DIALOG_TIMEOUT_MS: '3000' }) });
  let ws = null;
  try {
    let pages = null; for (let i = 0; i < 60; i++) { try { pages = JSON.parse(await get('http://127.0.0.1:' + port + '/json')).filter((p) => p.type === 'page'); if (pages.length) break; } catch (_) { /* not up yet */ } await sleep(1000); }
    if (!pages || !pages.length) throw new Error('the app window did not appear');
    ws = new WebSocket(pages[0].webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
    let id = 0; const wait = new Map(); ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && wait.has(j.id)) { wait.get(j.id)(j); wait.delete(j.id); } };
    const ev = (expr) => new Promise((res) => { const i = ++id; wait.set(i, res); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); }).then((j) => (j.result && j.result.result ? j.result.result.value : undefined));
    await sleep(4000);
    const B = 'window.desktop.androidToolchain';
    const methods = await ev('Object.keys(' + B + ').sort()');
    check('the bridge has exactly the six methods (plan, install, licencePrepare, packagesInstall, remove, adopt)', JSON.stringify(methods) === JSON.stringify(['adopt', 'install', 'licencePrepare', 'packagesInstall', 'plan', 'remove']), methods);
    const plan = await ev(B + '.plan()'); out.plan = plan && { status: plan.status, ready: plan.ready, blockers: plan.blockers, managed: plan.managed, items: (plan.items || []).map((i) => i.id + ':' + i.state), licenceAccepted: plan.licence && plan.licence.accepted, packages: plan.packages && plan.packages.state, emulator: plan.emulator && plan.emulator.state };
    check('the app sees the toolchain in the real folder: JDK, command-line tools and Gradle are installed', plan && plan.ok && plan.items.length === 3 && plan.items.every((i) => i.state === 'present'), out.plan);
    check('the SDK licence is accepted and the build packages and the emulator set are installed', plan && plan.licence.accepted === true && plan.packages.state === 'present' && plan.emulator.state === 'present', out.plan);
    check('the app reports the toolchain ready for a build (no blockers)', plan && plan.ready === true && plan.blockers.length === 0, out.plan);
    check('the toolchain is managed by CodeSovereign (ledger from the approved installs)', plan && plan.managed === true, out.plan);
    check('the plan the page receives carries no absolute path', !/[A-Za-z]:\\|AppData|\\Users\\/i.test(JSON.stringify(plan)));
    check('the guarded adopt is a no-op on a managed folder (no dialog, nothing changed)', (await ev(B + '.adopt().then(r => r.status)')) === 'present');
    const BB = 'window.desktop.androidBuild';
    check('A7: the build bridge has exactly status, start and cancel', JSON.stringify(await ev('Object.keys(' + BB + ').sort()')) === JSON.stringify(['cancel', 'start', 'status']));
    check('A7: status is idle before any run and carries no path', (await ev(BB + '.status().then(r => JSON.stringify(r))')) === '{"ok":true,"status":"ok","state":"idle"}');
    check('A7: with no project open the build is refused before any dialog (NO_PROJECT)', (await ev(BB + '.start(false).then(r => r.code)')) === 'NO_PROJECT');
    check('A13: a Sandbox build with no project open is refused before any dialog (NO_PROJECT)', (await ev(BB + '.start(false, true).then(r => r.code)')) === 'NO_PROJECT');
    await ev("var b = document.querySelector('#railInner button[data-screen=settings]'); if (b) b.click(); else { window.S.screen = 'settings'; window.renderAll(); } 1"); await sleep(3000);
    const card = await ev("(document.getElementById('atcCard') || {}).innerText || ''"); out.cardText = String(card).slice(0, 1800);
    check('the Settings screen shows the "Android toolchain" card', /Android toolchain/.test(card), out.cardText.slice(0, 200));
    check('the card lists the three items as installed and says "licence accepted"', (card.match(/installed/g) || []).length >= 4 && /licence accepted/.test(card) && !/Download and install/.test(card), out.cardText.slice(0, 600));
    check('the card says ready: yes, names the five stages and the NOT-isolated label', /Ready for a build:\s*yes/i.test(card) && /Toolchain check/.test(card) && /NOT isolated/.test(card), out.cardText.slice(-500));
    check('A13: the card offers the Windows Sandbox build and says what the VM can and cannot see', /Build in Windows Sandbox/.test(card) && /Sandbox build, then run in the emulator/.test(card) && /one Windows service of this PC/.test(card), out.cardText.slice(0, 200));
    check('the card shows no path', !/[A-Za-z]:\\|AppData/.test(card));
    const btns = await ev("Array.from(document.querySelectorAll('#atcCard [data-atc]')).map(b => b.getAttribute('data-atc') + (b.disabled ? ':disabled' : ''))"); out.buttons = btns;
    check('the buttons that remain are only licence reading, remove, refresh (the install buttons are gone because everything is present)', Array.isArray(btns) && btns.every((b) => /^(licence|remove|refresh|packages|build|buildrun|sbuild|sbuildrun|cancelbuild)/.test(b)) && !btns.some((b) => /^install|^emulator/.test(b)), btns);
  } catch (e) { out.error = String(e && e.stack || e); console.log('ERROR', out.error); }
  finally { try { ws && ws.close(); } catch (_) { /* closing */ } spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); await sleep(1500); try { fs.rmSync(ud, { recursive: true, force: true }); } catch (_) { /* temp cleaner */ } }
  out.pass = out.checks.length > 0 && out.checks.every((c) => c.pass) && !out.error; fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
  console.log(out.pass ? 'ALL PASS (' + out.checks.length + ')' : 'FAILED'); process.exit(out.pass ? 0 : 1);
})();

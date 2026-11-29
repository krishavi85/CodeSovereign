'use strict';
/* electron/lib/ipc-guard.js: IPC handlers answer only the app's own top-level page; checked in the main process. */
const path = require('path');
const { pathToFileURL } = require('url');
const guard = require('../electron/lib/ipc-guard');

module.exports = async function (t) {
  const RENDERER = path.join(__dirname, '..', 'dist', 'index.html');
  const good = pathToFileURL(RENDERER).href;
  const handlers = {}, ons = {};
  const ipcMain = { handle: (c, f) => { handlers[c] = f; }, on: (c, f) => { ons[c] = f; } };
  const refused = [];
  guard.install(ipcMain, guard.makeTrust(RENDERER), (c) => refused.push(c));
  let ran = 0;
  ipcMain.handle('fs:read', (_e, a) => { ran++; return 'data:' + a; });
  ipcMain.on('terminal:input', () => { ran++; });
  const ev = (url, parent) => ({ senderFrame: url == null ? null : { url, parent: parent || null } });

  t.equal('the app page is served', await handlers['fs:read'](ev(good), 'x'), 'data:x');
  t.equal('a hash or query on the app page is still the app page', await handlers['fs:read'](ev(good + '#/ide?x=1'), 'y'), 'data:y');
  if (process.platform === 'win32') t.equal('drive-letter case differences do not lock the app out (Windows)', await handlers['fs:read'](ev(good.replace(/file:\/\/\/(.)/, (m, d) => 'file:///' + d.toUpperCase())), 'z'), 'data:z');

  let err = null;
  try { await handlers['fs:read'](ev('https://evil.example/'), 'x'); } catch (e) { err = e; }
  t.ok('a web page is refused with an error', !!err && /IPC refused/.test(err.message));
  err = null; try { await handlers['fs:read'](ev('file:///C:/Users/x/other.html'), 'x'); } catch (e) { err = e; }
  t.ok('another local file is refused', !!err);
  err = null; try { await handlers['fs:read'](ev(good, { url: good }), 'x'); } catch (e) { err = e; }
  t.ok('a sub-frame of the app page is refused', !!err);
  err = null; try { await handlers['fs:read'](ev(null), 'x'); } catch (e) { err = e; }
  t.ok('a destroyed or missing frame is refused', !!err);
  err = null; try { await handlers['fs:read']({}, 'x'); } catch (e) { err = e; }
  t.ok('an event with no frame information is refused', !!err);
  t.equal('refused calls never reached the handler (only the accepted calls ran)', ran, process.platform === 'win32' ? 3 : 2);
  const before = ran;
  ons['terminal:input'](ev('https://evil.example/'));
  t.equal('a fire-and-forget channel from an untrusted page is dropped silently', ran, before);
  ons['terminal:input'](ev(good));
  t.equal('and runs for the app page', ran, before + 1);
  t.ok('every refusal was reported', refused.length >= 5);

  // Coverage of the real main process (static): the guard wraps handle/on only, so a handler registered any other way, or before the guard is installed, would be unguarded.
  // (REA's static pass counts "sender validations" per handler and reports 0 for a wrapper like this; the live check in acceptance:sovereign proves the refusal.)
  const fs = require('fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const lines = src.split('\n');
  const installAt = lines.findIndex((l) => /ipcGuard\.install\(ipcMain/.test(l));
  const reg = [];
  lines.forEach((l, i) => { if (/ipcMain\.(handle|on)\(/.test(l)) reg.push(i); });
  t.ok('the guard is installed in main.js (' + (installAt + 1) + ') and ' + reg.length + ' handlers are registered', installAt >= 0 && reg.length >= 100);
  t.ok('every ipcMain.handle / ipcMain.on registration comes AFTER the guard is installed', reg.every((i) => i > installAt));
  t.ok('the guard is installed inside registerIpc() before any registration, and registerIpc is called once', (src.match(/\bregisterIpc\(\)/g) || []).length === 2 && /function registerIpc\(\) \{\s*\n[^\n]*\n\s*ipcGuard\.install\(/.test(src));
  const unguardedApis = /ipcMain\.(once|handleOnce|addListener|prependListener|prependOnceListener)\(/;
  t.ok('no registration style that bypasses the wrapper is used anywhere in electron/ (once, handleOnce, addListener, prepend...)', !fs.readdirSync(path.join(__dirname, '..', 'electron')).filter((f) => f.endsWith('.js')).some((f) => unguardedApis.test(fs.readFileSync(path.join(__dirname, '..', 'electron', f), 'utf8'))) && !fs.readdirSync(path.join(__dirname, '..', 'electron', 'lib')).filter((f) => f.endsWith('.js')).some((f) => unguardedApis.test(fs.readFileSync(path.join(__dirname, '..', 'electron', 'lib', f), 'utf8'))));
  const others = fs.readdirSync(path.join(__dirname, '..', 'electron')).filter((f) => f.endsWith('.js') && f !== 'main.js' && f !== 'ipc-guard.js').concat(fs.readdirSync(path.join(__dirname, '..', 'electron', 'lib')).filter((f) => f.endsWith('.js') && f !== 'ipc-guard.js').map((f) => 'lib/' + f));
  t.ok('no other electron file registers IPC handlers (they would not be behind the guard)', !others.some((f) => /ipcMain\s*\.\s*(handle|on)\s*\(/.test(fs.readFileSync(path.join(__dirname, '..', 'electron', f), 'utf8'))));
  t.ok('webviews stay disabled and the app window is sandboxed with context isolation (so a page cannot add a frame that carries the preload)', /webviewTag: false/.test(src) && /sandbox: true/.test(src) && /contextIsolation: true/.test(src) && !/nodeIntegrationInSubFrames:\s*true/.test(src));
};

'use strict';
/*
 * main.js — CodeSovereign desktop shell.
 *
 * Security posture:
 *   - contextIsolation: true, nodeIntegration: false, sandbox: true
 *   - the renderer only ever talks to the OS through the typed `window.desktop`
 *     bridge defined in preload.js; every path is validated against the open
 *     workspace in main.
 */
const { app, BrowserWindow, ipcMain, dialog, shell, session, utilityProcess } = require('electron');
const path = require('path');
const fsp = require('fs/promises');
const crypto = require('crypto');

const workspace = require('./lib/workspace');
const proc = require('./lib/proc');
const mcp = require('./lib/mcp');
const net = require('./lib/net');
const observer = require('./lib/observer');
const trust = require('./lib/trust');
const hardware = require('./lib/hardware');
const aihost = require('./lib/aihost');
const streamRelay = require('./lib/stream-relay');
const ipcGuard = require('./lib/ipc-guard');
// in-flight model streams by id, so quitting can cancel them instead of leaving requests writing to closed windows
const aiStreams = new Map();
if (process.argv.includes('--acceptance-agent')) global.__csActiveStreams = () => aiStreams.size; if (process.argv.includes('--acceptance-agent')) global.__csTerminals = () => terminalManager.count(); // lets the acceptance run prove no stream is left behind
const openclawManager = require('./lib/openclaw-manager');
const hermesManager = require('./lib/hermes-manager');
const terminalManager = require('./lib/terminal-manager');
const git = require('./lib/git');
const creds = require('./lib/creds');
const zip = require('./lib/zip');
const snapshots = require('./lib/snapshots');
const store = require('./lib/store');
const { applyMenu } = require('./menu');

const DEV = process.argv.includes('--dev');
const SMOKE = process.argv.includes('--smoke');
const SMOKE_OBSERVER = process.argv.includes('--smoke-observer');
const ACCEPTANCE = process.argv.includes('--acceptance');
const ACCEPTANCE_BUILD = process.argv.includes('--acceptance-build');
const ACCEPTANCE_AGENT = process.argv.includes('--acceptance-agent');
const AUDIT_SOVEREIGN_UI = process.argv.includes('--audit-sovereign-ui');
const ACCEPTANCE_BUILDER_WS = process.argv.includes('--acceptance-builder-ws');
const ACCEPTANCE_SOVEREIGN = process.argv.includes('--acceptance-sovereign') || AUDIT_SOVEREIGN_UI || ACCEPTANCE_BUILDER_WS;
const RENDERER = path.join(__dirname, '..', 'dist', 'index.html');

// The headless checks run on CI runners with no GPU / no desktop session.
// the Sovereign acceptance run uses its own throwaway data folder, so it never touches the user's agent folders, settings or a running copy of the app
if (ACCEPTANCE_SOVEREIGN) app.setPath('userData', require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'cs-sov-accept-')));
if (SMOKE || SMOKE_OBSERVER || ACCEPTANCE || ACCEPTANCE_BUILD || ACCEPTANCE_AGENT || ACCEPTANCE_SOVEREIGN) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('in-process-gpu');
}

let win = null;
let snapshotTimer = null;
const approvedParents = new Set(); // dirs the user picked via "choose where to create"

/* ------------------------------------------------------------------ window */

function createWindow() {
  const bounds = store.get('windowBounds') || { width: 1440, height: 900 };
  win = new BrowserWindow({
    ...bounds,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: '#070a11',
    title: 'CodeSovereign',
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      webviewTag: false
    }
  });

  win.loadFile(RENDERER);

  const rendererErrors = [];
  win.webContents.on('console-message', (...a) => {
    // Electron >= 37 passes a single event object; older passes (e, level, msg, line, source).
    let level, message, line, source;
    if (a[0] && typeof a[0] === 'object' && 'message' in a[0]) {
      ({ level, message, lineNumber: line, sourceId: source } = a[0]);
    } else {
      [, level, message, line, source] = a;
    }
    const isError = level === 'error' || level === 3;
    if (isError) rendererErrors.push(`${message}  (${source}:${line})`);
    if (DEV || SMOKE) console.log(`[renderer] ${message}`);
  });
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error(`[renderer] failed to load ${url}: ${desc} (${code})`);
  });
  win.webContents.on('preload-error', (_e, p, err) => console.error(`[preload] ${p}: ${err}`));

  win.once('ready-to-show', () => {
    if (!SMOKE) win.show();
    if (DEV) win.webContents.openDevTools({ mode: 'detach' });
  });

  if (SMOKE) {
    win.webContents.once('did-finish-load', async () => {
      await new Promise(r => setTimeout(r, 1500));
      let probe = {};
      try {
        probe = await win.webContents.executeJavaScript(
          'JSON.stringify({ desktop: !!window.desktop, engine: !!(window.Engine && window.Engine.FS), ' +
          'renderAll: typeof window.renderAll, patched: !!(window.Engine && window.Engine.FS && window.Engine.FS.__hasWorkspace), ' +
          'screen: window.S && window.S.screen })'
        );
      } catch (e) { probe = 'probe failed: ' + e.message; }
      console.log('[smoke] renderer probe: ' + probe);
      console.log('[smoke] renderer errors (' + rendererErrors.length + '): ' + JSON.stringify(rendererErrors.slice(0, 10)));

      // credential round-trip (main-process safeStorage)
      try {
        await creds.set('smoke.key', 's3cr3t-' + Date.now());
        const back = await creds.get('smoke.key');
        await creds.del('smoke.key');
        const gone = await creds.get('smoke.key');
        console.log('[smoke] creds roundtrip: ' + JSON.stringify({
          encrypted: creds.available(),
          readsBack: /^s3cr3t-/.test(back || ''),
          deletes: gone === null
        }));
      } catch (e) { console.log('[smoke] creds roundtrip failed: ' + e.message); }

      const bad = rendererErrors.length > 0 ? 1 : 0;
      if (bad) console.log('[smoke] FAIL: renderer produced errors');
      setTimeout(() => app.exit(bad), 200);
    });
  }

  require('./lib/leave-guard').install(win, dialog);

  win.on('close', () => {
    if (win && !win.isDestroyed()) {
      const b = win.getBounds();
      store.set('windowBounds', b);
    }
  });
  // Closing the main window must end the app. The runtime observer keeps a
  // hidden BrowserWindow (e.g. on a generated app's localhost:3000), so
  // 'window-all-closed' never fired and CodeSovereign stayed running
  // invisibly — holding the single-instance lock, so it wouldn't reopen.
  win.on('closed', () => {
    win = null;
    try { observer.stop(); } catch (_) {}
    if (process.platform !== 'darwin') app.quit();
  });

  // External links open in the real browser, never in-app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // The renderer may only ever be the app's own index.html. Anything else that
  // tries to become a top-level navigation is bounced (https -> system browser,
  // stray file:// -> blocked so it can't be pointed at arbitrary local files).
  const rendererUrl = require('url').pathToFileURL(RENDERER).href;
  win.webContents.on('will-navigate', (e, url) => {
    if (url === rendererUrl) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });

  win.webContents.on('render-process-gone', async (_e, details) => {
    if (SMOKE) return;
    const r = await dialog.showMessageBox(win, {
      type: 'error',
      title: 'CodeSovereign stopped responding',
      message: 'The window crashed (' + details.reason + ').',
      detail: 'Your work is snapshotted automatically. Reload the window?',
      buttons: ['Reload', 'Quit'],
      defaultId: 0
    });
    if (r.response === 0 && win) win.reload(); else app.quit();
  });
}

/* -------------------------------------------------------------- ipc: send */

function sendMenu(action, payload) {
  if (win && !win.isDestroyed()) win.webContents.send('menu:action', { action, payload });
}
function procEvent(evt) {
  // Normally there is exactly one window; during the --acceptance run the harness
  // owns its own window instead of `win`, so broadcast to whatever is open.
  if (win && !win.isDestroyed()) { win.webContents.send('proc:data', evt); return; }
  BrowserWindow.getAllWindows().forEach((w) => { if (!w.isDestroyed()) w.webContents.send('proc:data', evt); });
}

/* ------------------------------------------------------------ ipc: handlers */

function ok(data) { return { ok: true, ...data }; }
function fail(e) { return { ok: false, error: String(e && e.message || e) }; }

function registerIpc() {
  // every channel below answers only the app's own top-level page (checked here, in the main process)
  ipcGuard.install(ipcMain, ipcGuard.makeTrust(RENDERER), (ch, e) => console.warn('[ipc] refused ' + ch + ' from ' + (e && e.senderFrame && e.senderFrame.url)));
  ipcMain.handle('app:info', () => ({
    app: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    credsEncrypted: creds.available()
  }));

  // pruned: the renderer reopens recents[0] at launch — a folder that no
  // longer exists must never be offered (it failed with "Folder not found")
  ipcMain.handle('app:recents', () => store.pruneMissing());
  ipcMain.handle('app:clearRecents', () => { store.set('recents', []); rebuildMenu(); return ok(); });
  ipcMain.handle('app:setTitle', (_e, t) => {
    if (win) win.setTitle(typeof t === 'string' && t ? 'CodeSovereign — ' + t.slice(0, 120) : 'CodeSovereign');
  });

  /* ---- workspace ---- */
  ipcMain.handle('ws:current', () => {
    const root = workspace.getRoot();
    return root ? { root, name: workspace.name() } : null;
  });

  ipcMain.handle('ws:pickAndOpen', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Open project folder',
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return openWorkspace(r.filePaths[0]);
  });

  // A renderer may only re-open a folder the user has already picked through a
  // dialog (i.e. one that is in the recents list). It can never hand main an
  // arbitrary path to expose as the workspace.
  ipcMain.handle('ws:open', async (_e, dir) => {
    if (!dir || typeof dir !== 'string') return null;
    const target = path.resolve(dir);
    const known = (store.get('recents') || []).some(r => path.resolve(r.path) === target);
    if (!known) return fail('Folder is not in recent projects — use Open Folder to pick it');
    return openWorkspace(target);
  });

  ipcMain.handle('ws:pickParentDir', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Choose where to create the project',
      defaultPath: workspace.defaultProjectsDir(),
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths[0]) return null;
    approvedParents.add(path.resolve(r.filePaths[0]));
    return r.filePaths[0];
  });

  ipcMain.handle('ws:createProject', async (_e, { parentDir, folderName, files }) => {
    try {
      // parentDir must be null (-> default projects dir) or a dir the user just
      // picked in the "choose where to create" dialog this session.
      let parent = null;
      if (parentDir != null) {
        parent = path.resolve(String(parentDir));
        if (!approvedParents.has(parent)) return fail('Parent folder was not chosen through the dialog');
      }
      if (!Array.isArray(files) || files.some(f => typeof f.path !== 'string')) return fail('Invalid file list');
      const res = await workspace.createProject({ parentDir: parent, folderName, files });
      afterOpen(res.root, res.name);
      return ok(res);
    } catch (e) { return fail(e); }
  });

  ipcMain.handle('ws:readTree', async () => {
    try { return ok(await workspace.readTree()); } catch (e) { return fail(e); }
  });

  ipcMain.handle('ws:reveal', async (_e, rel) => {
    const root = workspace.getRoot();
    if (!root) return fail('No workspace');
    try {
      const target = rel ? workspace.resolveInside(rel) : root;
      shell.showItemInFolder(target);
      return ok();
    } catch (e) { return fail(e); }
  });

  ipcMain.handle('ws:exportZip', async (_e, opts) => {
    const root = workspace.getRoot();
    if (!root) return fail('No workspace');
    const includeSovereign = !!(opts && opts.includeSovereign);
    const r = await dialog.showSaveDialog(win, {
      title: 'Export project as ZIP',
      defaultPath: path.join(app.getPath('downloads'), workspace.name() + '.zip'),
      filters: [{ name: 'ZIP archive', extensions: ['zip'] }]
    });
    if (r.canceled || !r.filePath) return null;
    try {
      const tree = await workspace.readTree();
      const entries = [];
      let excluded = 0;
      for (const f of tree.files) {
        if (!includeSovereign && f.path.indexOf('/.sovereign/') === 0) { excluded++; continue; }
        const name = f.path.replace(/^\//, '');
        if (f.binary || f.content == null) {
          const abs = workspace.resolveInside(f.path);
          entries.push({ name, data: await fsp.readFile(abs) });
        } else {
          entries.push({ name, data: f.content });
        }
      }
      await fsp.writeFile(r.filePath, zip.build(entries));
      // readTree stops at TREE_MAX_FILES; say so instead of passing off a partial archive as the project.
      return ok({ path: r.filePath, fileCount: entries.length, sovereignExcluded: excluded, truncated: !!tree.truncated });
    } catch (e) { return fail(e); }
  });

  ipcMain.handle('ws:exportDelivery', async () => {
    const root = workspace.getRoot();
    if (!root) return fail('No workspace');
    const r = await dialog.showSaveDialog(win, {
      title: 'Export delivery archive',
      defaultPath: path.join(app.getPath('downloads'), workspace.name() + '-delivery.zip'),
      filters: [{ name: 'ZIP archive', extensions: ['zip'] }]
    });
    if (r.canceled || !r.filePath) return null;
    try {
      const tree = await workspace.readTree();
      // the delivery archive is the /delivery subtree the renderer assembled;
      // fall back to bundling the raw .sovereign evidence if it isn't there yet.
      let src = tree.files.filter((f) => f.path.indexOf('/delivery/') === 0);
      let prefix = '/delivery/';
      if (!src.length) { src = tree.files.filter((f) => f.path.indexOf('/.sovereign/') === 0); prefix = '/.sovereign/'; }
      if (!src.length) return fail('Nothing to deliver — run an analysis first');
      const entries = [];
      for (const f of src) {
        const name = f.path.slice(prefix.length);
        if (f.binary || f.content == null) {
          entries.push({ name, data: await fsp.readFile(workspace.resolveInside(f.path)) });
        } else {
          entries.push({ name, data: f.content });
        }
      }
      await fsp.writeFile(r.filePath, zip.build(entries));
      return ok({ path: r.filePath, fileCount: entries.length, bundled: prefix, truncated: !!tree.truncated });
    } catch (e) { return fail(e); }
  });

  /* ---- fs ---- (every path is validated against the workspace root in workspace.js) */
  const asPath = (p) => { if (typeof p !== 'string') throw new Error('path must be a string'); return p; };
  ipcMain.handle('fs:read', async (_e, p) => {
    try { return ok({ content: await workspace.readFile(asPath(p)) }); } catch (e) { return fail(e); }
  });
  ipcMain.handle('fs:write', async (_e, p, content) => {
    try { return await workspace.writeFile(asPath(p), typeof content === 'string' ? content : ''); } catch (e) { return fail(e); }
  });
  ipcMain.handle('fs:remove', async (_e, p) => {
    try { return await workspace.removePath(asPath(p)); } catch (e) { return fail(e); }
  });
  ipcMain.handle('fs:mkdir', async (_e, p) => {
    try { return await workspace.mkdirPath(asPath(p)); } catch (e) { return fail(e); }
  });
  ipcMain.handle('fs:rename', async (_e, from, to) => {
    try { return await workspace.renamePath(asPath(from), asPath(to)); } catch (e) { return fail(e); }
  });

  /* ---- processes ----
     No ARBITRARY programmatic spawn is exposed. The renderer gets:
       proc:shell         -> the OS shell only (the user then types into it)
       proc:run           -> an allowlisted project tool, one-shot, workspace-scoped
       proc:spawnAllowed  -> same allowlist, but streamed for long jobs (install/build)
     Nothing runs in a workspace the user has not explicitly trusted. */

  // Ask once per workspace; the exact command + cwd is shown before anything runs.
  async function ensureTrusted(cmdLabel) {
    const root = workspace.getRoot();
    if (!root) throw new Error('No project folder is open');
    if (trust.isTrusted(root)) return root;
    const r = await dialog.showMessageBox(win, {
      type: 'warning',
      title: 'Run project commands?',
      message: 'CodeSovereign wants to run a command from this project.',
      detail:
        'Folder:  ' + root + '\n' +
        'Command: ' + cmdLabel + '\n\n' +
        "A project's package.json scripts run with your account's permissions. " +
        'Only trust folders whose code you have reviewed.',
      buttons: ['Trust this folder & run', 'Cancel'],
      defaultId: 1, cancelId: 1, noLink: true
    });
    if (r.response !== 0) { const e = new Error('Command declined — folder not trusted'); e.code = 'EUNTRUSTED'; throw e; }
    trust.grant(root);
    rebuildMenu();
    return root;
  }

  ipcMain.handle('proc:shell', async (_e, cwd) => {
    try {
      await ensureTrusted('interactive shell');
      const r = proc.spawnShell(procEvent, typeof cwd === 'string' ? cwd : '.');
      trust.audit({ kind: 'shell', cwd: workspace.getRoot(), pid: r.pid });
      return ok(r);
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('proc:spawnAllowed', async (_e, opts) => {
    try {
      const o = opts || {};
      if (typeof o.cmd !== 'string' || !Array.isArray(o.args)) return fail('cmd/args required');
      const label = o.cmd + ' ' + o.args.map(String).join(' ');
      await ensureTrusted(label);
      const r = proc.spawnAllowed({ cmd: o.cmd, args: o.args.map(String), cwd: typeof o.cwd === 'string' ? o.cwd : '.', timeoutMs: o.timeoutMs }, procEvent);
      trust.audit({ kind: 'spawn', cmd: label, cwd: workspace.getRoot(), pid: r.pid });
      return ok(r);
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('proc:write', (_e, id, data) => {
    if (typeof id === 'string' && typeof data === 'string') proc.write(id, data.slice(0, 100000));
  });
  ipcMain.handle('proc:kill', (_e, id) => { if (typeof id === 'string') proc.kill(id); });
  ipcMain.handle('proc:killAll', () => { proc.killAll(); return ok(); });
  ipcMain.handle('proc:running', () => proc.running());
  ipcMain.handle('proc:run', async (_e, opts) => {
    try {
      const o = opts || {};
      if (typeof o.cmd !== 'string' || !Array.isArray(o.args)) return fail('cmd/args required');
      const label = o.cmd + ' ' + o.args.map(String).join(' ');
      await ensureTrusted(label);
      const res = await proc.runManaged({ cmd: o.cmd, args: o.args.map(String), cwd: typeof o.cwd === 'string' ? o.cwd : '.', timeoutMs: o.timeoutMs });
      trust.audit({ kind: 'run', cmd: label, cwd: workspace.getRoot(), code: res.code });
      return ok(res);
    } catch (e) { return fail(e); }
  });

  /* ---- runtime adapters (blockchain / native mobile / ML training) ----
     Per the Three-Blocked-Capabilities plan: each specialised target runs
     through a real runtime adapter. probe() is read-only and free; a real
     adapter run (compile + local chain / gradle + emulator / python training)
     needs the same one-time folder-trust prompt as any other command. */
  ipcMain.handle('adapter:probe', async () => {
    try { return ok(require('./lib/adapters').probe()); } catch (e) { return fail(e); }
  });
  ipcMain.handle('adapter:run', async (_e, opts) => {
    try {
      const o = opts || {};
      const kind = String(o.kind || '');
      if (['evm', 'android', 'ios', 'ml', 'ios-probe', 'ios-inspect', 'audio', 'registry', 'sign', 'otel', 'extension', 'desktop'].indexOf(kind) < 0) return fail('unknown adapter: ' + kind);
      if (kind === 'ios-probe' || kind === 'ios-inspect') return ok({ result: await require('./lib/adapters').run(kind, o.opts || {}) });
      const LABEL = { evm: ' (solidity compile + local chain)', android: ' (gradle build + emulator)', ml: ' (pytorch training run)', ios: ' (swift build / xcross / theos)',
        audio: ' (ffmpeg + local whisper)', registry: ' (npm pack + local registry round-trip)', sign: ' (checksums + SBOM + cosign)', otel: ' (send a span to a local OTel collector)', extension: ' (MV3 build + load-unpacked)', desktop: ' (cargo check / electron smoke)' };
      await ensureTrusted('runtime adapter: ' + kind + (LABEL[kind] || ''));
      const res = await require('./lib/adapters').run(kind, o.opts || {});
      trust.audit({ kind: 'adapter', cmd: kind, cwd: workspace.getRoot(), status: res && res.status });
      return ok(res);
    } catch (e) { return fail(e); }
  });

  /* ---- workspace trust ---- */
  ipcMain.handle('trust:status', () => {
    const root = workspace.getRoot();
    return { root, trusted: root ? trust.isTrusted(root) : false };
  });
  // Granting trust is the user's decision, made in a native dialog in this process: an IPC call from the
  // renderer alone must never be enough (it would bypass the prompt that guards command execution).
  ipcMain.handle('trust:grant', async () => {
    try { await ensureTrusted('(trust requested by the app)'); return ok({ trusted: true }); }
    catch (e) { return fail(e); }
  });
  ipcMain.handle('trust:revoke', () => { const r = workspace.getRoot(); if (r) { trust.revoke(r); rebuildMenu(); } return ok({ trusted: false }); });
  ipcMain.handle('trust:audit', (_e, limit) => trust.readAudit(typeof limit === 'number' ? limit : 200));

  /* ---- MCP stdio (allowlisted spawn + JSON-RPC) ---- */
  ipcMain.handle('mcp:start', async (_e, opts) => {
    try {
      const o = opts || {};
      // an MCP server is a program the project asks us to run: same folder-trust gate as any command
      await ensureTrusted('MCP server: ' + String(o.cmd || o.command || '') + ' ' + (Array.isArray(o.args) ? o.args.map(String).join(' ') : ''));
      return ok(mcp.start(o));
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('mcp:request', async (_e, opts) => {
    try {
      const o = opts || {};
      if (typeof o.id !== 'string') return fail('id required');
      const rpc = await mcp.request(o.id, o.method, o.params);
      return { ok: !(rpc && rpc.error), rpc: rpc };
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('mcp:stop', (_e, id) => {
    try { return ok(mcp.stop(String(id || ''))); } catch (e) { return fail(e); }
  });

  /* ---- HTTPS / localhost HTTP (desktop bypasses renderer CSP) ---- */
  // net:fetch bypasses the page CSP, so it must not be a way for page code to send data anywhere it likes:
  // private / link-local addresses are refused, and a host this session has not talked to yet needs the
  // user's OK in a native dialog (the first use of a remote MCP server, an API, ...).
  const netHostsOk = new Set();
  ipcMain.handle('net:fetch', async (_e, opts) => {
    try {
      const o = opts || {};
      let u; try { u = new URL(String(o.url || '')); } catch (_) { return fail(new Error('bad url')); }
      const host = u.hostname.toLowerCase();
      const local = host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
      if (!local) {
        if (net.isPrivateHost(host)) return fail(new Error('Requests to private or link-local addresses are not allowed: ' + host));
        if (!netHostsOk.has(host)) {
          const r = await dialog.showMessageBox(win, {
            type: 'question', title: 'Allow a network request?',
            message: 'CodeSovereign wants to contact ' + host,
            detail: 'Method: ' + String(o.method || 'GET').toUpperCase() + '\nURL: ' + u.origin + u.pathname + '\n\nOnly allow hosts you expect (for example a remote MCP server you added).',
            buttons: ['Allow ' + host + ' this session', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true
          });
          if (r.response !== 0) return fail(new Error('Request declined: ' + host));
          netHostsOk.add(host);
        }
      }
      const lr = await nativeLease.run({ url: o.url, method: o.method }, async () => ok(await net.fetchUrl(o)));   // a local model runtime is leased like ai:request
      return lr;
    } catch (e) { return fail(e); }
  });

  /* ---- runtime observer (hidden BrowserWindow, localhost/workspace only) ---- */
  ipcMain.handle('obs:load', async (_e, target) => {
    try { return ok(await observer.load(String(target || ''))); } catch (e) { return fail(e); }
  });
  ipcMain.handle('obs:read', async () => {
    try { return ok(await observer.read()); } catch (e) { return fail(e); }
  });
  ipcMain.handle('obs:crawl', async (_e, opts) => {
    try {
      const o = opts || {};
      if (o.mode === 'interactive') {
        const r = await dialog.showMessageBox(win, {
          type: 'warning', noLink: true,
          title: 'Interactive observation',
          message: 'Run the observer in INTERACTIVE mode?',
          detail: 'It will click controls that look like they submit forms, send messages, or change data. Only do this against a disposable dev environment with test data.',
          buttons: ['Run interactive', 'Cancel'], defaultId: 1, cancelId: 1
        });
        if (r.response !== 0) return fail('interactive observation declined');
      }
      return ok(await observer.crawl({ max: o.max, mode: o.mode === 'interactive' || o.mode === 'verify' ? o.mode : 'observe' }));
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('obs:screenshot', async () => {
    try { return ok({ dataUrl: await observer.screenshot() }); } catch (e) { return fail(e); }
  });
  ipcMain.handle('obs:visualProbe', async (_e, opts) => {
    try { return ok(await observer.visualProbe(opts || {})); } catch (e) { return fail(e); }
  });
  ipcMain.handle('obs:stop', () => { observer.stop(); return ok(); });

  /* ---- git ---- */
  ipcMain.handle('git:available', () => git.available());
  ipcMain.handle('git:exec', async (_e, args) => {
    try {
      let r = await git.exec(args);
      if (r && r.needsTrust) {
        // an action the user took in a repository whose own config can run programs: ask once, like any command
        await ensureTrusted('git ' + (Array.isArray(args) ? args.join(' ') : '') + '  (this repository\'s configuration can run programs: ' + (r.keys || []).slice(0, 3).join(', ') + ')');
        r = await git.exec(args);
      }
      return ok(r);
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('git:status', async () => {
    try { return ok(await git.status()); } catch (e) { return fail(e); }
  });

  /* ---- credentials ---- */
  ipcMain.handle('creds:available', () => creds.available());
  ipcMain.handle('creds:get', async (_e, key) => ({ ok: true, value: await creds.get(key) }));
  ipcMain.handle('creds:set', async (_e, key, value) => { try { return await creds.set(key, value); } catch (e) { return fail(e); } });
  ipcMain.handle('creds:delete', async (_e, key) => { try { return await creds.del(key); } catch (e) { return fail(e); } });
  ipcMain.handle('creds:keys', async () => ({ ok: true, keys: await creds.keys() }));

  /* ---- dialogs ---- */
  ipcMain.handle('dialog:message', async (_e, opts) => {
    const r = await dialog.showMessageBox(win, {
      type: opts.type || 'info',
      title: opts.title || 'CodeSovereign',
      message: opts.message || '',
      detail: opts.detail || '',
      buttons: opts.buttons || ['OK'],
      defaultId: opts.defaultId || 0,
      cancelId: opts.cancelId
    });
    return { response: r.response, checkboxChecked: r.checkboxChecked };
  });
  ipcMain.handle('dialog:error', (_e, title, content) => { dialog.showErrorBox(title || 'Error', String(content || '')); });

  /* ---- snapshots ---- */
  ipcMain.handle('snap:list', () => snapshots.list());
  ipcMain.handle('snap:create', (_e, reason) => snapshots.create(reason));
  ipcMain.handle('snap:restore', (_e, id) => snapshots.restore(id));

  /* ---- hardware (read-only) + local AI ---- */
  let _hwCache = null;
  ipcMain.handle('hw:probe', async () => {
    try {
      if (_hwCache && Date.now() - _hwCache.at < 60000) return _hwCache;
      _hwCache = await hardware.probe(app);
      return _hwCache;
    } catch (e) { return fail(e); }
  });
  /* ---- Sovereign Model Studio (experimental, OFF by default): foundation + dataset factory. No training exists in this build.
     Every channel goes through the sender guard above; requests/responses are schema-validated in lib/modelstudio/ipc.js; the page never
     names a path (folders are chosen in the native dialog below and referred to by an opaque id). ---- */
  const modelStudio = require('./lib/modelstudio').create({
    dataDir: path.join(app.getPath('userData'), 'modelstudio'),
    flag: { get: () => store.get('modelStudioEnabled') === true, set: (on) => store.set('modelStudioEnabled', on === true) },
    hardwareProbe: async () => (_hwCache && Date.now() - _hwCache.at < 60000 ? _hwCache : (_hwCache = await hardware.probe(app))),
    pickFolder: async () => {
      const r = await dialog.showOpenDialog(win, { title: 'Choose a folder to use as a dataset source', properties: ['openDirectory'], buttonLabel: 'Use this folder' });
      return r.canceled || !r.filePaths || !r.filePaths[0] ? null : r.filePaths[0];
    },
    // approvals are granted only after THIS native dialog, whose text the main process builds from the stored job parameters
    // fail-closed native confirmation (lib/modelstudio/native-confirm.js): Approve + the read-it checkbox + a human-plausible delay, else a denial.
    // The only knob is a SHORTER timeout (CODESOVEREIGN_MS_DIALOG_TIMEOUT_MS); nothing in the environment can approve.
    confirm: require('./lib/modelstudio/native-confirm').createNativeConfirm({ dialog, getWindow: () => win, timeoutMs: Number(process.env.CODESOVEREIGN_MS_DIALOG_TIMEOUT_MS) || undefined }),
    // the mock training worker runs as a separate utility process with an empty environment; the program is a fixed file chosen in lib/modelstudio, never by the page
    launchWorker: ({ script, env }) => {
      const c = utilityProcess.fork(script, [], { env: env || {}, stdio: 'ignore', serviceName: 'sms-worker' });
      return { get pid() { return c.pid; }, send: (m) => c.postMessage(m), onMessage: (cb) => c.on('message', cb), onExit: (cb) => c.on('exit', (code) => cb(code, null)), kill: () => { try { c.kill(); } catch (_) { /* gone */ } } };
    }
  });
  app.on('before-quit', () => { try { modelStudio.internal.abandonWorkers(); } catch (_) { /* nothing running */ } });
  /* ---- Sovereign Autonomous Learning Engine, SALE-1 (experimental, OFF by default): source registry + collector + weekly schedule. It only COLLECTS:
     documents stay quarantined; nothing is indexed or given to an agent. No network request is made until the user has approved both the egress switch
     and a specific source (native dialogs, same fail-closed confirmation as Model Studio). Registered through the sender guard like every other channel. ---- */
  const learning = require('./lib/learning').create({
    modelStudio, timers: true,
    flag: { get: () => store.get('learningEnabled') === true, set: (on) => store.set('learningEnabled', on === true) }
  });
  require('./lib/learning').ipc.register((channel, fn) => ipcMain.handle(channel, fn), learning);
  app.on('before-quit', () => { try { learning.internal.abandon(); } catch (_) { /* nothing running */ } });
  if (learning.enabled()) { try { learning.internal.startTimer(); learning.internal.tick(); } catch (e) { console.warn('[learning] start failed: ' + (e && e.message)); } }
  /* ---- Dual-Brain mode, DB-1 (experimental, OFF by default): orchestrator control plane with deterministic MOCK brains. No model is run, nothing is written to
     any project; shares Model Studio's registry, approvals and compute lease. Registered through the sender guard like every other channel. ---- */
  const dualBrain = require('./lib/dual-brain').create({
    modelStudio, ollama: require('./lib/dual-brain/ollama').createOllama(), leaseWaitMs: 30000, workspace,
    flag: { get: () => store.get('dualBrainEnabled') === true, set: (on) => store.set('dualBrainEnabled', on === true) },
    handoffFlag: { get: () => store.get('dualBrainHandoffEnabled') === true, set: (on) => store.set('dualBrainHandoffEnabled', on === true) }
  });
  require('./lib/dual-brain').ipc.register((channel, fn) => ipcMain.handle(channel, fn), dualBrain);
  app.on('before-quit', () => { try { dualBrain.internal.abandon(); } catch (_) { /* nothing running */ } });
  /* ---- Hosted GPU (experimental, OFF by default): batches of prompts on Kaggle's GPU, or on this PC. Nothing runs, is created or touches the network while
     off. The only external program is the Kaggle CLI (fixed arguments, no shell); every upload needs its own native approval. No agent can reach it. ---- */
  const hostedGpuCli = require('./lib/hosted-gpu/cli');
  const hostedGpuOllama = require('./lib/dual-brain/ollama').createOllama();
  const hostedGpu = require('./lib/hosted-gpu').create({
    dataDir: path.join(app.getPath('userData'), 'hostedgpu'),
    flag: { get: () => store.get('hostedGpuEnabled') === true, set: (on) => store.set('hostedGpuEnabled', on === true) },
    confirm: require('./lib/modelstudio/native-confirm').createNativeConfirm({ dialog, getWindow: () => win }),
    cli: hostedGpuCli.createKaggleCli({ exePath: () => { const chosen = store.get('hostedGpuCli'); return chosen && require('fs').existsSync(chosen) ? chosen : hostedGpuCli.findKaggle(); } }),
    setCliPath: (p) => store.set('hostedGpuCli', p),
    pickFile: async () => {
      const r = await dialog.showOpenDialog(win, { title: 'Choose a prompts file (a JSON list of texts)', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }], buttonLabel: 'Use these prompts' });
      return r.canceled || !r.filePaths || !r.filePaths[0] ? null : r.filePaths[0];
    },
    pickExe: async () => {
      const r = await dialog.showOpenDialog(win, { title: 'Choose the Kaggle command line program', properties: ['openFile'], buttonLabel: 'Use this program' });
      return r.canceled || !r.filePaths || !r.filePaths[0] ? null : r.filePaths[0];
    },
    pickSavePath: async (name) => {
      const r = await dialog.showSaveDialog(win, { title: 'Export results', defaultPath: name, filters: [{ name: 'JSON', extensions: ['json'] }] });
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    openExternal: (url) => shell.openExternal(url),
    ollama: hostedGpuOllama,
    leaseWaitMs: 30000,
    getLeases: (() => { let cache = null; return () => {
      const b = modelStudio.internal.ensure();
      if (!cache || cache.db !== b.db) cache = { db: b.db, leases: require('./lib/modelstudio/compute-lease').createLeases({ db: b.db, audit: b.audit, measureFreeMb: async () => Math.floor(require('os').freemem() / 1048576), foreignModels: async () => { try { return (await hostedGpuOllama.ps()).map((m) => m.name); } catch (_) { return []; } } }) };
      return cache.leases;
    }; })()
  });
  require('./lib/hosted-gpu').ipc.register((channel, fn) => ipcMain.handle(channel, fn), hostedGpu);
  app.on('before-quit', () => { try { hostedGpu.internal.stop(); } catch (_) { /* nothing running */ } });
  try { hostedGpu.internal.start(); } catch (e) { console.warn('[hosted-gpu] start failed: ' + (e && e.message)); }
  /* ---- Android toolchain provisioning (A2): downloads, installs, the SDK licence and removal each need their OWN native approval built from a pinned manifest (lib/android-provision).
     The folder is fixed under %LOCALAPPDATA%\CodeSovereign\toolchains\android (the CODESOVEREIGN_TOOLCHAIN_DIR override is NOT honoured here); nothing runs unless a person asks. ---- */
  const androidToolchain = require('./lib/android-provision').create({
    root: require('./lib/android-doctor').fixedRoot(),
    confirm: require('./lib/modelstudio/native-confirm').createNativeConfirm({ dialog, getWindow: () => win }),
    audit: (action, detail) => { try { modelStudio.internal.ensure().audit.append('user', action, 'toolchain', null, detail); } catch (_) { /* the audit trail is best effort here; the ledger in the toolchain folder still records the install */ } }
  });
  require('./lib/android-provision').ipc.register((channel, fn) => ipcMain.handle(channel, fn), androidToolchain);
  /* ---- Android build session (A7): a build of the OPEN project (and optionally the emulator run) started from the Settings card. Starting needs its own native approval
     built here from the open project; the page sees a sanitized status only (no path). One run at a time; cancel needs no approval. ---- */
  const androidBuild = require('./lib/android-build/session').createBuildSession({
    getRoot: () => workspace.getRoot(),
    sandboxBuilder: () => require('./lib/android-build/sandbox').createSandboxBuilder({ lab: require('./lib/android-doctor').sandboxLab(), toolchainRoot: require('./lib/android-doctor').fixedRoot() }),
    confirm: require('./lib/modelstudio/native-confirm').createNativeConfirm({ dialog, getWindow: () => win }),
    audit: (action, detail) => { try { modelStudio.internal.ensure().audit.append('user', action, 'androidbuild', null, detail); } catch (_) { /* best effort */ } }
  });
  require('./lib/android-build/session').ipc.register((channel, fn) => ipcMain.handle(channel, fn), androidBuild);
  app.on('before-quit', () => { try { androidBuild.cancel(); } catch (_) { /* nothing running */ } });
  /* ---- Android spec approval (A16 milestone 3): the page submits a spec (one object); this process re-validates it, builds the dialog text itself (what is NOT built first), and a native
     dialog approves the PLAN only. The approval is bound to the exact spec (SHA-256). Approving generates, builds and runs nothing. ---- */
  const androidSpec = require('./lib/android-build/spec-approval').createSpecApproval({
    confirm: require('./lib/modelstudio/native-confirm').createNativeConfirm({ dialog, getWindow: () => win }),
    audit: (action, detail) => { try { modelStudio.internal.ensure().audit.append('user', action, 'androidbuild', null, detail); } catch (_) { /* best effort */ } }
  });
  require('./lib/android-build/spec-approval').ipc.register((channel, fn) => ipcMain.handle(channel, fn), androidSpec);
  /* ---- the native agent and the shared compute lease (DB-5.6): every model request of the native agent passes through the two handlers below; one that INFERS on a
     local model runtime takes the same exclusive lease as Dual-Brain generations and training jobs while it runs (exclusivity only: no memory admission, nothing
     is unloaded). Active only while Dual-Brain or Model Studio is on; no new IPC. ---- */
  const nativeLease = require('./lib/modelstudio/native-lease').createNativeLease({
    enabled: () => store.get('dualBrainEnabled') === true || store.get('modelStudioEnabled') === true,
    getLeases: (() => { let cache = null; return () => { const b = modelStudio.internal.ensure(); if (!cache || cache.db !== b.db) cache = { db: b.db, leases: require('./lib/modelstudio/compute-lease').createLeases({ db: b.db, audit: b.audit }) }; return cache.leases; }; })(),
    waitMs: 60000
  });
  require('./lib/modelstudio').ipc.register((channel, fn) => ipcMain.handle(channel, fn), modelStudio);
  ipcMain.handle('ai:discover', async () => {
    try { return ok(await aihost.discover()); } catch (e) { return fail(e); }
  });
  let _omniOkd = false;
  ipcMain.handle('ai:omniroute', async (_e, action) => {
    try {
      if (action === 'start' || action === 'ensure') {
        const running = await aihost.omniRunning();
        if (!running && !_omniOkd) {
          const r = await dialog.showMessageBox(win, {
            type: 'info', noLink: true,
            title: 'Start OmniRoute?',
            message: 'Run the OmniRoute AI gateway locally?',
            detail: 'This runs `npx omniroute serve` (downloads the MIT-licensed package on first use) and starts a local server on port 20128. It fans out to free AI provider tiers. Nothing leaves your machine except the model calls you make.',
            buttons: ['Install & start', 'Cancel'], defaultId: 0, cancelId: 1
          });
          if (r.response !== 0) return { ok: false, error: 'declined' };
          _omniOkd = true;
        }
      }
      const res = await aihost.omniroute(action, (s) => { if (win && !win.isDestroyed()) win.webContents.send('proc:data', { id: 'omniroute', stream: 'stdout', data: s + '\n' }); });
      return res;
    } catch (e) { return fail(e); }
  });
  /* ---- OpenClaw: local agent gateway, fully behind IPC (see
     electron/lib/openclaw-manager.js for the lifecycle + the verified CLI
     contract). The renderer never shells out itself. ---- */
  let _openclawCliOkd = false;
  let _openclawGatewayInstallOkd = false;
  let _openclawGatewayStartOkd = false;
  const openclawStream = (s) => { if (win && !win.isDestroyed()) win.webContents.send('proc:data', { id: 'openclaw', stream: 'stdout', data: s + '\n' }); };

  ipcMain.handle('openclaw:detect', async () => {
    try { return ok(await openclawManager.detect()); } catch (e) { return fail(e); }
  });
  ipcMain.handle('openclaw:status', async () => {
    try { return ok(await openclawManager.getStatus()); } catch (e) { return fail(e); }
  });
  ipcMain.handle('openclaw:probe', async () => {
    try { return ok(await openclawManager.probe()); } catch (e) { return fail(e); }
  });
  ipcMain.handle('openclaw:install', async () => {
    try {
      if (!_openclawCliOkd) {
        const r = await dialog.showMessageBox(win, {
          type: 'info', noLink: true,
          title: 'Install OpenClaw?',
          message: 'Install the OpenClaw CLI globally via npm?',
          detail: 'Runs `npm install -g openclaw` (MIT-licensed). This puts the `openclaw` command on your PATH so CodeSovereign can manage it directly instead of re-resolving it through npx every time.',
          buttons: ['Install', 'Cancel'], defaultId: 0, cancelId: 1
        });
        if (r.response !== 0) return { ok: false, error: 'declined' };
        _openclawCliOkd = true;
      }
      return await openclawManager.install(openclawStream);
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('openclaw:gatewayInstall', async () => {
    try {
      if (!_openclawGatewayInstallOkd) {
        const r = await dialog.showMessageBox(win, {
          type: 'info', noLink: true,
          title: 'Install the OpenClaw Gateway service?',
          message: 'Register the OpenClaw Gateway as a background service?',
          detail: 'Runs `openclaw gateway install`, which registers a loopback-only (127.0.0.1:18789) service (Scheduled Task on Windows, launchd/systemd elsewhere). It does not start automatically — you still choose when to start it.',
          buttons: ['Install service', 'Cancel'], defaultId: 0, cancelId: 1
        });
        if (r.response !== 0) return { ok: false, error: 'declined' };
        _openclawGatewayInstallOkd = true;
      }
      return await openclawManager.gatewayInstall();
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('openclaw:gatewayStart', async () => {
    try {
      if (!_openclawGatewayStartOkd) {
        const r = await dialog.showMessageBox(win, {
          type: 'info', noLink: true,
          title: 'Start the OpenClaw Gateway?',
          message: 'Start the OpenClaw Gateway service?',
          detail: 'Loopback-only, port 18789. It survives app restarts until you stop it — CodeSovereign never sends generation traffic through it unless you pick OpenClaw as the active backend.',
          buttons: ['Start', 'Cancel'], defaultId: 0, cancelId: 1
        });
        if (r.response !== 0) return { ok: false, error: 'declined' };
        _openclawGatewayStartOkd = true;
      }
      return await openclawManager.gatewayStart();
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('openclaw:gatewayStop', async () => {
    try { return await openclawManager.gatewayStop(); } catch (e) { return fail(e); }
  });
  ipcMain.handle('openclaw:gatewayRestart', async () => {
    try { return await openclawManager.gatewayRestart(); } catch (e) { return fail(e); }
  });
  ipcMain.handle('openclaw:openOnboarding', async () => {
    try {
      const r = await dialog.showMessageBox(win, {
        type: 'info', noLink: true,
        title: 'Open OpenClaw setup?',
        message: 'Open a terminal running `openclaw onboard`?',
        detail: 'First-time setup (models, Gateway, workspace, channels) is interactive, so it opens in a real terminal window for you to complete — CodeSovereign cannot fill in credentials on your behalf.',
        buttons: ['Open terminal', 'Cancel'], defaultId: 0, cancelId: 1
      });
      if (r.response !== 0) return { ok: false, error: 'declined' };
      return openclawManager.openOnboarding();
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('openclaw:openDashboard', async (_e, url) => {
    try {
      // only the local gateway's own http(s) page: a renderer-supplied URL must not become file:, ms-msdt:, or any
      // other scheme handed to the operating system
      let target = 'http://127.0.0.1:' + openclawManager.GATEWAY_PORT + '/';
      if (url) {
        const u = new URL(String(url));
        if (!/^https?:$/.test(u.protocol) || !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname)) return fail(new Error('Only a local http(s) address can be opened here'));
        target = u.href;
      }
      await shell.openExternal(target); return { ok: true };
    }
    catch (e) { return fail(e); }
  });
  // No confirmation dialog: install/gatewayInstall/gatewayStart confirm once
  // because they install/start software. Selecting OpenClaw as the active
  // execution backend in Settings is itself the user's one-time, deliberate
  // consent — a per-generation-call dialog would break the agentic loop.
  ipcMain.handle('openclaw:runAgentTurn', async (_e, opts) => {
    try { return ok(await openclawManager.runAgentTurn(opts)); } catch (e) { return fail(e); }
  });

  /* ---- integrated terminal: real PTYs (PowerShell/CMD/Git Bash/WSL) over
     node-pty, entirely behind IPC — the renderer never spawns a process
     itself. No command sandboxing here by design: once a terminal is open
     it behaves like a real terminal window; the IPC surface itself
     (create/input/resize/kill only) is the security boundary. ---- */
  /* ---- Hermes Agent: one-click install and run (electron/lib/hermes-manager.js). Every action is fixed: the renderer
     never supplies a command, a URL or a path, and each step that installs or starts software asks in a native
     dialog first. ---- */
  const hermesStream = (s) => { if (win && !win.isDestroyed()) win.webContents.send('proc:data', { id: 'hermes', stream: 'stdout', data: s + '\n' }); };
  const hermesKey = (k) => (typeof k === 'string' && /^[A-Za-z0-9_.-]{8,200}$/.test(k) ? k : undefined);
  /* ---- Sovereign agents (SovereignMind chat, SovereignClaw status): experimental, off until the user turns them on in Settings.
     electron/lib/sovereign-manager.js starts the headless agents and bridges chat; no token, token path or home path is returned to the page,
     and an answer is returned as { modelText, runtimeNotes } (never the legacy joined text). They run as the signed-in Windows user: this is not OS isolation. */
  const sovereign = require('./lib/sovereign-manager').createManager({ agentsDir: (() => { const d = path.join(__dirname, '..', 'agents'); const u = d.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'); return u !== d && require('fs').existsSync(u) ? u : d; })(), baseHome: path.join(app.getPath('userData'), 'agents'), ports: (global.__sovPorts = {}),
    enabled: () => store.get('sovereignAgentsEnabled') === true,
    launch: (bin, args, env, opt) => { const c = utilityProcess.fork(bin, args, { env, stdio: opt && opt.pipe ? 'pipe' : 'ignore', serviceName: 'sovereign-agent' }); const h = { pid: c.pid, exited: false, kill: () => { try { c.kill(); } catch (_) { /* gone */ } }, onData: (cb) => { if (c.stdout) c.stdout.on('data', (d) => cb(String(d))); } }; c.on('exit', () => { h.exited = true; }); return h; } });
  app.on('before-quit', () => sovereign.shutdown());
  const sovName = (n) => (n === 'sovereignmind' || n === 'sovereignclaw' ? n : (() => { throw new Error('unknown agent'); })());
  ipcMain.handle('sovereign:status', async (_e, n) => { try { return ok({ agent: await sovereign.status(sovName(n)) }); } catch (e) { return fail(e); } });
  ipcMain.handle('sovereign:setEnabled', async (_e, on) => { try { store.set('sovereignAgentsEnabled', on === true); return ok({ enabled: on === true }); } catch (e) { return fail(e); } });
  ipcMain.handle('sovereign:start', async (_e, n) => { try { return ok({ agent: await sovereign.start(sovName(n)) }); } catch (e) { return fail(e); } });
  ipcMain.handle('sovereign:stop', async (_e, n) => { try { return ok({ agent: await sovereign.stop(sovName(n)) }); } catch (e) { return fail(e); } });
  ipcMain.handle('sovereign:sessions', async (_e, n) => { try { return ok({ sessions: await sovereign.sessions(sovName(n)) }); } catch (e) { return fail(e); } });
  ipcMain.handle('sovereign:createSession', async (_e, n, title) => { try { return ok({ session: await sovereign.createSession(sovName(n), title) }); } catch (e) { return fail(e); } });
  ipcMain.handle('sovereign:transcript', async (_e, n, id) => { try { return ok({ transcript: await sovereign.transcript(sovName(n), id) }); } catch (e) { return fail(e); } });
  ipcMain.handle('sovereign:send', async (_e, n, id, text) => { try { return ok({ answer: await sovereign.send(sovName(n), id, text) }); } catch (e) { return fail(e); } });
  ipcMain.handle('sovereign:receipts', async (_e, n, id) => { try { return ok({ receipts: await sovereign.receipts(sovName(n), id) }); } catch (e) { return fail(e); } });
  ipcMain.handle('sovereign:approvals', async (_e, n) => { try { return ok(await sovereign.approvals(sovName(n))); } catch (e) { return fail(e); } });
  // Registering the approval presenter is a security setting: the person is asked here, in the main process, in a native dialog the page cannot answer for them.
  ipcMain.handle('sovereign:enableApprovals', async (_e, n) => {
    try {
      sovName(n);
      const r = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: 'question', buttons: ['Set up approvals', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Set up approvals', message: 'Allow SovereignMind to ask for your approval?',
        detail: 'This creates a presenter key in the agent\'s own folder and restarts the agent. Privileged actions are then shown in a separate approval window, bound to the exact operation, and run only after you approve them there.\n\nThe key is a file readable by programs running as your Windows account. This is not OS isolation.' });
      if (r.response !== 0) return ok({ presenter: false, cancelled: true });
      return ok(await sovereign.enableApprovals(n));
    } catch (e) { return fail(e); }
  });
  // The approval panel is its own process; its one-time launch link goes straight into an isolated window and is never returned to the page.
  let approvalWin = null;
  ipcMain.handle('sovereign:openApprovals', async (_e, n) => {
    try {
      if (approvalWin && !approvalWin.isDestroyed()) { if (approvalWin.isMinimized()) approvalWin.restore(); approvalWin.show(); approvalWin.focus(); return ok(); } // already open: bring it forward, keep the same panel
      const { url } = await sovereign.openApprovals(sovName(n));
      const origin = new URL(url).origin;
      approvalWin = new BrowserWindow({ width: 980, height: 740, title: 'Sovereign approvals', parent: win && !win.isDestroyed() ? win : undefined, autoHideMenuBar: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, partition: 'sovereign-approvals' } });
      const wc = approvalWin.webContents;
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      wc.on('will-navigate', (ev, u) => { try { if (new URL(u).origin !== origin) ev.preventDefault(); } catch (_) { ev.preventDefault(); } });
      wc.session.setPermissionRequestHandler((_w, _p, cb) => cb(false));
      approvalWin.on('closed', () => { approvalWin = null; sovereign.closeApprovals(sovName(n)); });
      await approvalWin.loadURL(url);
      return ok();
    } catch (e) { return fail(e); }
  });
  /* ---- Mind file access. The page cannot name a folder: the person picks it in a native dialog owned by the main process, the main process keeps the choice, and the
     page can only ask to enable "the folder chosen just now". Enabling needs a second native confirmation. (The acceptance run replaces the two dialogs through global.__sovUi.) ---- */
  let sovCandidate = null; // { real, at } chosen by the person in the dialog, held here only
  const sovUi = () => global.__sovUi || {};
  const sovPick = async () => { if (sovUi().pickFolder) return sovUi().pickFolder(); const r = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, { title: 'Choose the one folder SovereignMind may create files in', properties: ['openDirectory', 'createDirectory'], buttonLabel: 'Choose this folder' }); return r.canceled || !r.filePaths.length ? null : r.filePaths[0]; };
  const sovConfirm = async (o) => { if (sovUi().confirm) return sovUi().confirm(o); const r = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: 'warning', buttons: [o.yes, 'Cancel'], defaultId: 1, cancelId: 1, title: o.title, message: o.message, detail: o.detail }); return r.response === 0; };
  ipcMain.handle('sovereign:fileAccess', async (_e, n) => { try { return ok({ access: await sovereign.fileAccess(sovName(n)), candidate: sovCandidate ? { folder: sovCandidate.real, items: sovCandidate.items } : null }); } catch (e) { return fail(e); } });
  ipcMain.handle('sovereign:fileAccessChoose', async (_e, n) => {
    try {
      sovName(n);
      const picked = await sovPick();
      if (!picked) return ok({ candidate: sovCandidate ? { folder: sovCandidate.real, items: sovCandidate.items } : null, cancelled: true });
      const v = sovereign.validateFolder(picked);
      sovCandidate = v.ok ? { real: v.real, items: v.items } : null;
      return ok({ candidate: sovCandidate ? { folder: v.real, items: v.items } : null, problems: v.problems });
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('sovereign:fileAccessEnable', async (_e, n) => {
    try {
      sovName(n);
      if (!sovCandidate) throw new Error('Choose a folder first.');
      const f = sovCandidate;
      const yes = await sovConfirm({ yes: 'Enable file access', title: 'Enable file access', message: 'Allow SovereignMind to create new files in this folder?',
        detail: f.real + '\n\nSovereignMind can ask to create new text files (.txt, .md, .json, .csv; up to 64 KB each) inside this folder only. Every file must be approved by you in the approval window, which shows the exact file and content first. It cannot overwrite, read, move or delete files, and it cannot write anywhere else.\n\nThis uses application-level controls. The agent runs as your Windows account, so this is not OS-level isolation. Use a dedicated folder.' });
      if (!yes) return ok({ cancelled: true });
      sovCandidate = null;
      return ok({ access: await sovereign.enableFileAccess(sovName(n), f.real) });
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('sovereign:fileAccessDisable', async (_e, n) => { try { sovCandidate = null; return ok({ access: await sovereign.disableFileAccess(sovName(n)) }); } catch (e) { return fail(e); } });
  /* ---- Builder integration (experimental, every flag off by default). The flags live here in the main process; the page can only ask. Turning one on needs a native
     confirmation and creates a dedicated scoped, read-only channel to SovereignMind (never the owner token). With a flag off nothing is sent to any agent. ---- */
  const builder = require('./lib/builder-bridge').createBridge({ manager: sovereign, getFlags: () => store.get('builderFlags') || {}, setFlags: (f) => store.set('builderFlags', f), getHandled: () => store.get('builderHandled') || [], setHandled: (l) => store.set('builderHandled', l), auditFile: path.join(app.getPath('userData'), 'builder-audit.jsonl') });
  ipcMain.handle('builder:flags', async () => { try { return ok({ flags: builder.flags(), agentsEnabled: store.get('sovereignAgentsEnabled') === true }); } catch (e) { return fail(e); } });
  ipcMain.handle('builder:setFlag', async (_e, flag, on) => {
    try {
      if (!builder.FLAGS.includes(flag)) throw new Error('unknown flag');
      if (on === true) {
        if (store.get('sovereignAgentsEnabled') !== true) throw new Error('Turn on the Sovereign agents first (Settings, Agents).');
        const clawTail = '\n\nSovereignClaw must be running. The app reads and writes only a few fixed things in it: it adds build-result events and "re-verify" reminders, and reads back the reminders that came due. A reminder only shows a request in the app; nothing is re-verified until you click. SovereignClaw cannot start a build.\n\nThe agent runs as your Windows account. This is not OS isolation. Turn it off at any time in Settings.';
        const tail = '\n\nThis uses a separate read-only channel for the app (it cannot write files, run commands, approve anything or use your owner key) and restarts the agent. Whether a build is verified is still decided by the checks, never by the agent.\n\nThe agent runs as your Windows account. This is not OS isolation. Turn it off at any time in Settings.';
        const texts = {
          mindBrief: { title: 'Planner brief', message: 'Let the app ask SovereignMind for planner notes?', detail: 'Before a build, the app sends SovereignMind a short summary: your request, the project file names, dependency names and the README, with secrets, .env files and key files left out. SovereignMind answers with questions, risks and an outline, shown as "Planner notes (model-generated)". The notes are advice only.' + tail },
          clawEvents: { title: 'Claw events', message: 'Let the app and SovereignClaw exchange build events?', detail: 'After a build or a re-verify the app can record a short result in SovereignClaw (project name, verified or not, check counts; no files and no text). SovereignClaw\'s scheduler can also remind you to re-verify a project: the reminder appears as a request in the app and runs only when you click it.' + clawTail },
          mindMemory: { title: 'Memory write-back', message: 'Let the app offer SovereignMind notes from verified builds?', detail: 'After a build that the app\'s own checks mark SOVEREIGN VERIFIED, the app can offer SovereignMind a few short notes (what was built, which stack verified, how to verify again). The notes are written by the app from its check results, not by a model. They wait as "pending" in SovereignMind and are never used until you approve them there. Nothing is sent without your click.' + tail },
          mindPlan: { title: 'Plan proposal', message: 'Let SovereignMind propose a task plan?', detail: 'The app sends the same short summary (secrets and key files left out) and SovereignMind proposes a list of build steps. The app keeps only steps that name one of its own built-in specialists, in a fixed format, and shows the rest as discarded with reasons. Nothing runs until you click "Run this plan"; running it uses the builder\'s normal specialists and checks, and those steps can write files in the current project.' + tail }
        };
        const tx = texts[flag];
        const yes = await sovConfirm({ yes: 'Turn on', title: tx.title, message: tx.message, detail: tx.detail });
        if (!yes) return ok({ flags: builder.flags(), cancelled: true });
      }
      return ok({ flags: await builder.setFlag(flag, on === true) });
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('builder:brief', async (_e, input) => { try { return ok(await builder.brief(input)); } catch (e) { return fail(e); } });
  ipcMain.handle('builder:plan', async (_e, input) => { try { return ok(await builder.plan(input)); } catch (e) { return fail(e); } });
  ipcMain.handle('builder:remember', async (_e, input) => { try { return ok(await builder.remember(input)); } catch (e) { return fail(e); } });
  // The builder's waiting notes, and the person's decision on each. Only notes with origin app_evidence can be listed or decided here, and APPROVING needs a native confirmation that shows the exact text.
  const noteLists = async () => ({ notes: await sovereign.builderNotes('sovereignmind'), approved: await sovereign.builderNotes('sovereignmind', 'approved') });
  ipcMain.handle('builder:notes', async () => { try { if (store.get('sovereignAgentsEnabled') !== true) return ok({ notes: [], approved: [] }); return ok(await noteLists()); } catch (e) { return ok({ notes: [], approved: [], unavailable: true }); } });
  ipcMain.handle('builder:decideNote', async (_e, id, decision) => {
    try {
      if (decision !== 'approve' && decision !== 'reject' && decision !== 'delete') throw new Error('unknown decision');
      const pool = await sovereign.builderNotes('sovereignmind', decision === 'delete' ? 'approved' : 'pending');
      const note = pool.find((n) => n.id === id);
      if (!note) throw new Error(decision === 'delete' ? 'That is not one of the builder\'s approved notes.' : 'That note is not waiting for approval.');
      if (decision === 'approve') {
        const yes = await sovConfirm({ yes: 'Approve note', title: 'Approve a note', message: 'Let SovereignMind use this note?', detail: note.text + '\n\nThis note was written by the app from its own check results. Once approved, SovereignMind may recall it when it answers. It is treated as a record, never as an instruction, and you can delete it later.' });
        if (!yes) return ok(Object.assign({ cancelled: true }, await noteLists()));
      }
      if (decision === 'delete') {
        const yes = await sovConfirm({ yes: 'Delete note', title: 'Delete a note', message: 'Delete this note from SovereignMind\'s memory?', detail: note.text + '\n\nThis cannot be undone. SovereignMind will no longer recall it.' });
        if (!yes) return ok(Object.assign({ cancelled: true }, await noteLists()));
      }
      await sovereign.decideBuilderNote('sovereignmind', id, decision);
      builder.record({ kind: 'note', decision });
      return ok(Object.assign({ decision }, await noteLists()));
    } catch (e) { return fail(e); }
  });
  // S4 (flag clawEvents). Fixed-shape calls only; the page never names a path, token or tool.
  ipcMain.handle('builder:report', async (_e, input) => { try { return ok(await builder.report(input)); } catch (e) { return fail(e); } });
  ipcMain.handle('builder:requests', async () => { try { return ok(await builder.requests()); } catch (e) { return fail(e); } });
  ipcMain.handle('builder:resolve', async (_e, id, decision) => { try { return ok(await builder.resolveRequest(String(id), String(decision))); } catch (e) { return fail(e); } });
  ipcMain.handle('builder:reminders', async () => { try { return ok(await builder.reminders()); } catch (e) { return fail(e); } });
  ipcMain.handle('builder:schedule', async (_e, project, every) => {
    try {
      if (builder.flags().clawEvents !== true) return ok({ ok: false, off: true, error: 'Claw events are turned off.' });
      const yes = await sovConfirm({ yes: 'Add reminder', title: 'Re-verify reminder', message: 'Ask SovereignClaw to remind you to re-verify "' + String(project).slice(0, 48) + '" ' + (every === 'weekly' ? 'every week' : 'every day') + '?', detail: 'SovereignClaw will raise a reminder on that schedule while it is running. Each reminder makes the local model write one short sentence. The app then shows a request; nothing is re-verified until you click it. Re-verifying refreshes the project\'s evidence files, generated README and delivery folder (not the source code). You can remove the reminder in Settings.' });
      if (!yes) return ok({ ok: false, cancelled: true });
      return ok(await builder.schedule({ project: String(project), every: String(every) }));
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('builder:unschedule', async (_e, id) => { try { return ok(await builder.unschedule(String(id))); } catch (e) { return fail(e); } });
  ipcMain.handle('builder:audit', async () => { try { return ok({ rows: builder.audit(50) }); } catch (e) { return fail(e); } });
  ipcMain.handle('sovereign:cancel', async (_e, n, id) => { try { return ok(await sovereign.cancel(sovName(n), id)); } catch (e) { return fail(e); } });
  ipcMain.handle('hermes:status', async (_e, key) => {
    try { return ok(await hermesManager.getStatus({ key: hermesKey(key) })); } catch (e) { return fail(e); }
  });
  ipcMain.handle('hermes:install', async () => {
    try {
      const c = hermesManager.installCommand();
      const r = await dialog.showMessageBox(win, {
        type: 'warning', noLink: true,
        title: 'Install Hermes Agent?',
        message: 'Download and run the official Hermes Agent installer?',
        detail: 'This runs the vendor\'s documented installer, which downloads a script from ' + c.url + ' and runs it with your account\'s permissions:\n\n    ' + c.shown + '\n\nIt installs Hermes Agent (Nous Research, open source) and the tools it needs under your user profile. Review the script first if you want to: open that address in a browser.\n\nNothing is installed system-wide and nothing starts automatically.',
        buttons: ['Download and install', 'Open the download page instead', 'Cancel'], defaultId: 2, cancelId: 2
      });
      if (r.response === 1) { await shell.openExternal(hermesManager.DOWNLOAD_PAGE); return { ok: false, error: 'opened the download page' }; }
      if (r.response !== 0) return { ok: false, error: 'declined' };
      trust.audit({ kind: 'hermes-install', cmd: c.shown, cwd: workspace.getRoot() || '' });
      return await hermesManager.install(hermesStream);
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('hermes:openSetup', async () => {
    try {
      // opens a terminal running Hermes' interactive setup (provider, model, credentials): ask first, like the other Hermes steps
      const r = await dialog.showMessageBox(win, {
        type: 'question', noLink: true,
        title: 'Open Hermes setup?',
        message: 'Open a terminal window and run `hermes setup`?',
        detail: 'Hermes\' own interactive setup asks for your model provider and credentials. It runs in a separate terminal window with your account\'s permissions; CodeSovereign does not see what you type there.',
        buttons: ['Open setup', 'Cancel'], defaultId: 1, cancelId: 1
      });
      if (r.response !== 0) return { ok: false, error: 'declined' };
      trust.audit({ kind: 'hermes-setup', cmd: 'hermes setup', cwd: workspace.getRoot() || '' });
      return hermesManager.openSetup();
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('hermes:setupApiServer', async () => {
    try {
      const r = await dialog.showMessageBox(win, {
        type: 'warning', noLink: true,
        title: 'Enable the Hermes API server?',
        message: 'Let CodeSovereign use your Hermes Agent through its local API server?',
        detail: 'This runs `hermes config set API_SERVER_ENABLED true` and sets a random API key. The server listens on 127.0.0.1:8642 only and requires that key; CodeSovereign keeps the key in your operating system\'s credential store.\n\nThe API server gives Hermes Agent its full toolset, including running terminal commands, to anything that holds the key.',
        buttons: ['Enable', 'Cancel'], defaultId: 1, cancelId: 1
      });
      if (r.response !== 0) return { ok: false, error: 'declined' };
      trust.audit({ kind: 'hermes-api-server', cmd: 'hermes config set API_SERVER_ENABLED/API_SERVER_KEY', cwd: workspace.getRoot() || '' });
      return await hermesManager.setupApiServer();
    } catch (e) { return fail(e); }
  });
  let _hermesGatewayOkd = false;
  ipcMain.handle('hermes:startGateway', async (_e, key) => {
    try {
      if (!_hermesGatewayOkd) {
        const r = await dialog.showMessageBox(win, {
          type: 'info', noLink: true,
          title: 'Start the Hermes gateway?',
          message: 'Start `hermes gateway` in the background?',
          detail: 'This starts the Hermes Agent gateway as a process owned by CodeSovereign. It serves the API on 127.0.0.1:8642 and stops when you stop it here or quit the app.',
          buttons: ['Start', 'Cancel'], defaultId: 0, cancelId: 1
        });
        if (r.response !== 0) return { ok: false, error: 'declined' };
        _hermesGatewayOkd = true;
      }
      return await hermesManager.startGateway(hermesStream, { key: hermesKey(key) });
    } catch (e) { return fail(e); }
  });
  ipcMain.handle('hermes:stopGateway', async () => {
    try { return await hermesManager.stopGateway(); } catch (e) { return fail(e); }
  });
  ipcMain.handle('hermes:openDownloadPage', async () => {
    try { await shell.openExternal(hermesManager.DOWNLOAD_PAGE); return { ok: true }; } catch (e) { return fail(e); }
  });

  ipcMain.handle('terminal:listShells', async () => {
    try { return ok({ shells: await terminalManager.detectShells() }); } catch (e) { return fail(e); }
  });
  ipcMain.handle('terminal:create', async (event, opts) => {
    try {
      if (!terminalManager.ptyAvailable()) return { ok: false, error: 'terminal engine unavailable (node-pty failed to load)' };
      const id = crypto.randomUUID();
      const sender = event.sender;
      // output goes through the relay: when the window closes, crashes or reloads the shell is killed instead of
      // running on with nobody listening, and a send to a disposed frame cannot throw
      const relay = streamRelay.create(sender, 'terminal:data', id, () => { try { terminalManager.kill(id); } catch (_) {} });
      const res = await terminalManager.create(id, opts || {},
        (data) => { relay.push(data); },
        (info) => {
          relay.done();
          try { if (!sender.isDestroyed()) sender.send('terminal:exit', Object.assign({ id }, info)); } catch (_) {}
        });
      if (res && res.ok === false) { relay.done(); return res; }
      // the window may have closed, crashed or reloaded while the shell was starting (the first create waits for shell
      // detection): the relay already fired its kill before the shell existed, so kill it now that it does
      if (relay.dead) { try { terminalManager.kill(id); } catch (_) {} return { ok: false, error: 'the window closed while the terminal was starting' }; }
      return res;
    } catch (e) { return fail(e); }
  });
  ipcMain.on('terminal:input', (_e, { id, data } = {}) => { if (id) terminalManager.write(id, data); });
  ipcMain.on('terminal:resize', (_e, { id, cols, rows } = {}) => { if (id) terminalManager.resize(id, cols, rows); });
  ipcMain.on('terminal:kill', (_e, { id } = {}) => { if (id) terminalManager.kill(id); });
  // Streaming variant of ai:request for the chat panel: same host allow-list,
  // but each chunk is pushed to the sender as it arrives ('ai:stream-chunk'),
  // and ai:stream-abort cancels the in-flight request by streamId.
  ipcMain.handle('ai:stream', async (event, opts) => {
    const o = opts || {};
    const id = String(o.streamId || '');
    if (!id || typeof o.url !== 'string') return fail('streamId and url required');
    if (aiStreams.has(id)) return fail('streamId already in use');
    let abortFn = null; let stoppedEarly = false;
    const relay = streamRelay.create(event.sender, 'ai:stream-chunk', id, () => { if (abortFn) abortFn(); });
    aiStreams.set(id, () => { stoppedEarly = true; if (abortFn) abortFn(); });          // Stop also works while the request waits for the compute lease
    try {
      const r = await nativeLease.run({ url: o.url, method: o.method }, () => aihost.request({
        url: o.url, method: o.method, headers: o.headers, body: o.body, timeoutMs: o.timeoutMs,
        partialOnTimeout: true,
        onData: (data) => { relay.push(data); },
        onAbort: (fn) => { abortFn = fn; aiStreams.set(id, fn); if (relay.dead || stoppedEarly) fn(); }
      }), { cancelled: () => relay.dead || stoppedEarly });
      return r;
    } catch (e) { return fail(e); }
    finally { relay.done(); aiStreams.delete(id); }
  });
  ipcMain.handle('ai:stream-abort', async (_e, id) => {
    const fn = aiStreams.get(String(id));
    if (fn) { try { fn(); } catch (_) {} return { ok: true }; }
    return { ok: false, error: 'no such stream' };
  });
  // Locked-down HTTP: loopback only, or an LLM API host the CSP already allows.
  ipcMain.handle('ai:request', async (_e, opts) => {
    try {
      const o = opts || {};
      if (typeof o.url !== 'string') return fail('url required');
      const r = await nativeLease.run({ url: o.url, method: o.method }, () => aihost.request({ url: o.url, method: o.method, headers: o.headers, body: o.body, timeoutMs: o.timeoutMs, partialOnTimeout: !!o.partialOnTimeout }));
      return r;
    } catch (e) { return fail(e); }
  });
}

/* ------------------------------------------------------------ workspace open */

async function openWorkspace(dir) {
  try {
    const res = await workspace.open(dir);
    afterOpen(res.root, res.name);
    return ok(res);
  } catch (e) {
    store.removeRecent(path.resolve(dir));
    return fail(e);
  }
}

function afterOpen(root, name) {
  store.addRecent({ path: root, name, at: Date.now() });
  rebuildMenu();
  if (win) win.setTitle('CodeSovereign — ' + name);
  // first snapshot of the freshly opened project
  snapshots.create('opened').catch(() => {});
  startSnapshotTimer();
}

function rebuildMenu() { applyMenu(sendMenu); }

function startSnapshotTimer() {
  if (snapshotTimer) clearInterval(snapshotTimer);
  snapshotTimer = setInterval(() => {
    if (workspace.getRoot()) snapshots.create('auto').catch(() => {});
  }, 5 * 60 * 1000);
}

/* -------------------------------------------------------------- app startup */

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  app.whenReady().then(() => {
    // Deny every permission request — this is a local tool, not a web page.
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

    registerIpc();
    rebuildMenu();

    if (SMOKE_OBSERVER) { runObserverSmoke(); return; }
    if (ACCEPTANCE) { require('./acceptance').run(); return; }
    if (ACCEPTANCE_BUILD) { require('./acceptance-build').run(); return; }
    if (ACCEPTANCE_AGENT) { require('./acceptance-agent').run(); return; }
    if (ACCEPTANCE_BUILDER_WS) { require('./acceptance-builder-ws').run(); return; }
    if (AUDIT_SOVEREIGN_UI) { require('./audit-sovereign-ui').run(); return; }
    if (ACCEPTANCE_SOVEREIGN) { require('./acceptance-sovereign').run(); return; }

    createWindow();

    if (SMOKE) {
      setTimeout(() => { console.log('[smoke] window created OK'); app.exit(0); }, 7000);
    }

    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });

  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', () => { for (const fn of Array.from(aiStreams.values())) { try { fn(); } catch (_) {} } proc.killAllSync(); observer.stop(); terminalManager.killAll(); try { hermesManager.stopGateway(); } catch (_) {} });
}

/* -------- observer integration check: serve a fixture page, crawl it -------- */
async function runObserverSmoke() {
  const http = require('http');
  const os = require('os');
  const fsp = require('fs/promises');
  const PAGE = `<!doctype html><html><body>
    <button id="real" onclick="fetch('/api').then(()=>{document.body.appendChild(document.createElement('p'))})">Load data</button>
    <a id="dead" href="#">Nowhere</a>
    <button id="boom" onclick="throw new Error('kaboom')">Break</button>
    <button id="danger" onclick="window.__deleted=true">Delete account</button>
    <img id="ext" src="https://evil.example.com/tracker.gif">
  </body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/api') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":1}'); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = 'http://localhost:' + port + '/';

  // observer's file:// policy needs a workspace root; give it a temp one
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'cs-obs-'));
  workspace.setRoot(tmp);

  let exit = 0;
  try {
    // URL policy
    let blocked = false;
    try { observer.assertAllowedUrl('https://evil.example.com/'); } catch { blocked = true; }
    console.log('[obs-smoke] external URL blocked:', blocked);
    if (!blocked) exit = 1;

    const loaded = await observer.load(base);
    console.log('[obs-smoke] loaded:', JSON.stringify(loaded));

    const trace = await observer.crawl({ max: 10, mode: 'observe' });
    const byId = {};
    (trace.trace || []).forEach((t) => { byId[t.control.name.toLowerCase()] = t.status; });
    console.log('[obs-smoke] byStatus:', JSON.stringify(trace.byStatus));
    console.log('[obs-smoke] per-control:', JSON.stringify(byId));
    console.log('[obs-smoke] console errors captured:', (trace.consoleErrors || []).length);
    console.log('[obs-smoke] network calls seen:', (trace.network || []).length);
    console.log('[obs-smoke] blocked requests:', JSON.stringify((trace.blockedRequests || []).map((b) => b.kind)));
    console.log('[obs-smoke] actionLog kinds:', JSON.stringify((trace.actionLog || []).map((a) => a.kind)));

    const pass =
      byId['load data'] === 'REAL' &&
      byId['nowhere'] === 'MOCK' &&
      byId['break'] === 'BROKEN' &&
      byId['delete account'] === 'SKIPPED' &&              // destructive control not activated
      (trace.network || []).some((n) => /\/api$/.test(n.url)) &&
      (trace.blockedRequests || []).some((b) => b.kind === 'blocked-request');  // the external <img> was blocked
    console.log('[obs-smoke] ' + (pass ? 'PASS' : 'FAIL'));
    if (!pass) exit = 1;
  } catch (e) {
    console.error('[obs-smoke] error:', e && e.stack || e);
    exit = 1;
  } finally {
    observer.stop();
    server.close();
    try { await fsp.rm(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
    app.exit(exit);
  }
}

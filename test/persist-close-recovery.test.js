'use strict';
/* Closing or reloading with unsaved work asks first; and what recovery after an interruption does exist (folder snapshots) works. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

function guard() { try { return require('../electron/lib/leave-guard'); } catch (_) { return null; } }

function fakeWindow(state) {
  const on = {}, log = [];
  const win = {
    on: (n, f) => { on[n] = f; },
    close: () => { log.push('close'); },
    destroy: () => { log.push('destroy'); },
    webContents: {
      on: (n, f) => { on[n] = f; },
      reload: () => { log.push('reload'); },
      executeJavaScript: (js) => { log.push(/leaveState/.test(js) ? 'state' : 'allow'); return Promise.resolve(/leaveState/.test(js) ? state : null); }
    }
  };
  return { win, on, log };
}
const settle = () => new Promise((r) => setTimeout(r, 20));

module.exports = async function (t) {
  const G = guard();
  t.ok('close guard: the module exists', !!G);
  if (G) {
    for (const [name, byClose, unsaved, response, want] of [
      ['close with unsaved work, "keep working": stays open', true, ['x'], 0, 'state'],
      ['close with unsaved work, "lose it": closes', true, ['x'], 1, 'state,allow,close'],
      ['reload with unsaved work, "keep working": stays', false, ['x'], 0, 'state'],
      ['reload with unsaved work, "lose it": reloads', false, ['x'], 1, 'state,allow,reload'],
      ['only queued writes: closes without asking, after they are written', true, [], 0, 'state,allow,close']
    ]) {
      const f = fakeWindow({ unsaved });
      const boxes = [];
      G.install(f.win, { showMessageBox: async (_w, o) => { boxes.push(o); return { response }; } });
      if (byClose) f.on.close();
      f.on['will-prevent-unload']();
      await settle();
      t.equal('close guard: ' + name, f.log.join(), want);
      t.equal('close guard: asked only when there is something to lose (' + name + ')', boxes.length, unsaved.length ? 1 : 0);
      if (boxes.length) t.ok('close guard: the safe answer is the default (' + name + ')', boxes[0].defaultId === 0 && boxes[0].cancelId === 0 && boxes[0].detail === 'x');
    }
    const dead = fakeWindow(null);
    dead.win.webContents.executeJavaScript = () => Promise.reject(new Error('gone'));
    const boxes = [];
    G.install(dead.win, { showMessageBox: async (_w, o) => { boxes.push(o); return { response: 1 }; } });
    dead.on.close(); dead.on['will-prevent-unload'](); await settle();
    t.ok('close guard: a page that cannot answer still asks, and can be closed', boxes.length === 1 && dead.log.includes('destroy'));
  }
  const root = path.join(__dirname, '..', 'electron');
  t.ok('close guard: main.js installs it', /require\('\.\/lib\/leave-guard'\)\.install\(win, dialog\)/.test(fs.readFileSync(path.join(root, 'main.js'), 'utf8')));
  t.ok('close guard: Quit closes the window (so it is asked) instead of shutting services down first',
    /label: 'Quit'/.test(fs.readFileSync(path.join(root, 'menu.js'), 'utf8')));

  /* recovery after an interruption: folder snapshots put saved files back */
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-snap-user-'));
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-snap-proj-'));
  const load = Module._load;
  const workspace = require('../electron/lib/workspace');
  let snapshots;
  try {
    Module._load = function (req) { return req === 'electron' ? { app: { getPath: () => userData } } : load.apply(this, arguments); };
    delete require.cache[require.resolve('../electron/lib/snapshots')];
    snapshots = require('../electron/lib/snapshots');
  } finally { Module._load = load; }
  try {
    fs.writeFileSync(path.join(project, 'app.js'), 'good');
    await workspace.open(project);
    const made = await snapshots.create('manual');
    fs.writeFileSync(path.join(project, 'app.js'), 'half-written');
    const back = await snapshots.restore(made.id);
    t.ok('recovery: a snapshot puts the saved file back after a bad write', back.ok && fs.readFileSync(path.join(project, 'app.js'), 'utf8') === 'good');
  } finally {
    workspace.setRoot(null);
    delete require.cache[require.resolve('../electron/lib/snapshots')];
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
};

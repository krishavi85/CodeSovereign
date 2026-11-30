'use strict';
/* The desktop persistence contract (docs/PROJECT_PERSISTENCE.md): a scratch project is memory only and says so; Save Project puts it on
 * disk; nothing leaves memory without a warning; a real folder's writes reach the disk before the window goes. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const workspace = require('../electron/lib/workspace');

const dist = path.join(__dirname, '..', 'dist');
const read = (f) => { const p = path.join(dist, f); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''; };
const tick = () => new Promise((r) => setTimeout(r, 5));

function load(opts) {
  opts = opts || {};
  const disk = {}, toasts = [], prompts = [], listeners = {}, applied = [];
  const answers = { name: 'my-app', confirm: true, parent: 'P' };
  const FS = {
    _data: {},
    isFile(p) { return !!this._data[p] && this._data[p].type === 'file'; },
    exists(p) { return !!this._data[p]; },
    read(p) { return this._data[p] ? this._data[p].content : null; },
    write() {}, mkdir() {}, remove() {},
    count() { return Object.keys(this._data).filter((k) => this.isFile(k)).length; }
  };
  const win = {
    console: { info() {}, error() {} }, setTimeout, localStorage: { removeItem() {} },
    S: { ideFile: null, ideBuffer: '', ideDirty: false },
    Engine: { FS, Proj: { create() { FS._data = {}; FS.write('/index.html', 'sample'); return {}; } } },
    desktop: {
      isDesktop: true,
      fs: { write: (p, c) => tick().then(() => { disk[p] = c; return { ok: true }; }) },
      workspace: {
        pickParentDir: () => Promise.resolve(answers.parent),
        createProject: opts.createProject || ((o) => Promise.resolve({ ok: true, root: 'P/' + o.folderName, name: o.folderName, files: o.files }))
      }
    },
    CSDesktop: { applyTree: (res) => { applied.push(res); FS.__loadFromDisk(res.files); return true; } },
    toast: (m) => toasts.push(m),
    showPromptModal: (o) => { prompts.push(o); return Promise.resolve(o.showInput === false ? (answers.confirm ? true : null) : answers.name); },
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); }
  };
  win.window = win;
  const ctx = vm.createContext(win);
  for (const f of ['app.drafts.js', 'desktop/desktop-fs.js', 'desktop/desktop-persist.js']) vm.runInContext(read(f), ctx, { filename: f });
  return { win, FS: win.Engine.FS, P: win.CSPersist, disk, toasts, prompts, listeners, applied, answers };
}
const unload = (h) => { const e = { prevented: false, preventDefault() { this.prevented = true; } }; (h.listeners.beforeunload || []).forEach((f) => f(e)); return e.prevented; };

module.exports = async function (t) {
  let h = load();
  t.ok('persist: the module exists', !!h.P);
  if (!h.P) return;
  h.win.Engine.Proj.create();

  t.ok('scratch: an untouched sample project is not "unsaved work"', h.P.unsaved().length === 0 && !unload(h));
  h.FS.write('/server.js', 'generated');
  await h.FS.__flush();
  t.equal('scratch: files stay in memory only (the contract)', Object.keys(h.disk).length, 0);
  t.match('scratch: generated files count as unsaved work', h.P.unsaved().join(' | '), /scratch project \(2 files\)/i);
  t.ok('scratch: closing or reloading is stopped to ask', unload(h) === true);

  h.answers.confirm = false;
  t.equal('scratch: New Project / Open Folder do not discard it when you say no', await h.P.confirmDiscard(), false);
  t.match('scratch: the question says what would be lost', JSON.stringify(h.prompts[h.prompts.length - 1]), /discard/i);
  h.answers.confirm = true;
  t.equal('scratch: and go on when you say yes', await h.P.confirmDiscard(), true);

  // Save Project: the latest revision, including text not yet saved in the editor
  h.win.S.ideFile = '/server.js'; h.win.S.ideBuffer = 'generated + my typing'; h.win.S.ideDirty = true;
  t.equal('save project: succeeds', await h.P.saveProject(), true);
  const sent = h.applied[0] ? h.applied[0].files : [];
  t.equal('save project: writes every file with its latest text', (sent.find((f) => f.path === '/server.js') || {}).content, 'generated + my typing');
  t.ok('save project: the sample files go too, and the project is now a real folder', sent.length === 2 && h.FS.__hasWorkspace() === true);
  t.ok('save project: nothing is unsaved afterwards', h.P.unsaved().length === 0 && !unload(h));

  // writes queued behind a real folder reach the disk before the window may go
  for (let i = 0; i < 20; i++) h.FS.write('/f' + i + '.txt', 'x');
  t.ok('folder: closing while writes are queued is held back', unload(h) === true);
  const state = await h.P.leaveState();
  t.ok('folder: leaveState waits until every write is on disk', Object.keys(h.disk).length === 20 && state.unsaved.length === 0);
  h.P.allowLeave();
  t.ok('folder: once allowed the window goes', unload(h) === false);

  // unsaved editor text in a real folder
  h = load(); h.FS.__loadFromDisk([{ path: '/n.txt', content: 'n' }]);
  h.win.CSDrafts.select('/n.txt'); h.win.S.ideBuffer = 'n typed'; h.win.S.ideDirty = true;
  t.match('folder: unsaved editor text is named', h.P.unsaved().join(' | '), /\/n\.txt/);
  t.ok('folder: and holds the window', unload(h) === true);

  // a Save Project that did not write everything keeps the scratch project
  h = load({ createProject: (o) => Promise.resolve({ ok: true, root: 'P/x', name: 'x', files: o.files.slice(1) }) });
  h.win.Engine.Proj.create(); h.FS.write('/server.js', 'generated');
  t.equal('save project: a missing file is a failure', await h.P.saveProject(), false);
  t.ok('save project: the files stay in memory and nothing is switched', h.applied.length === 0 && h.FS.read('/server.js') === 'generated' && !h.FS.__hasWorkspace());
  t.match('save project: and says so', h.toasts.join(' | '), /not saved/i);
  h = load(); h.win.Engine.Proj.create(); h.FS.write('/a', '1'); h.answers.parent = null;
  t.ok('save project: cancelling the folder choice changes nothing', (await h.P.saveProject()) === false && h.applied.length === 0 && h.FS.read('/a') === '1');

  // the real folder creation never writes into an existing folder
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-persist-'));
  try {
    fs.mkdirSync(path.join(parent, 'my-app'));
    fs.writeFileSync(path.join(parent, 'my-app', 'keep.txt'), 'mine');
    const res = await workspace.createProject({ parentDir: parent, folderName: 'my-app', files: [{ path: '/keep.txt', content: 'new' }] });
    t.ok('save project: an existing folder is left alone and a new one is used',
      path.basename(res.root) === 'my-app-2' && fs.readFileSync(path.join(parent, 'my-app', 'keep.txt'), 'utf8') === 'mine');
    t.equal('reopen: the saved files are read back from disk', (await workspace.open(res.root)).files.find((f) => f.path === '/keep.txt').content, 'new');
  } finally { workspace.setRoot(null); fs.rmSync(parent, { recursive: true, force: true }); }

  // Save Project against the real folder code: its listing leaves out .github/ and .gitignore, which are there all the same
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-persist-save-'));
  try {
    h = load({ createProject: (o) => workspace.createProject({ parentDir: dest, folderName: o.folderName, files: o.files }).then((r) => Object.assign({ ok: true }, r)) });
    h.win.desktop.fs.read = (p) => workspace.readFile(p).then((content) => ({ ok: true, content }));
    h.win.Engine.Proj.create();
    h.FS.write('/.gitignore', 'node_modules');
    h.FS.write('/.github/workflows/ci.yml', 'on: push');
    t.equal('save project: files the folder listing leaves out do not make it fail', await h.P.saveProject(), true);
    t.equal('save project: and they are on disk', fs.readFileSync(path.join(dest, 'my-app', '.github', 'workflows', 'ci.yml'), 'utf8'), 'on: push');
  } finally { workspace.setRoot(null); fs.rmSync(dest, { recursive: true, force: true }); }

  // wiring
  const desk = read('desktop/desktop-app.js');
  const html = read('index.html');
  t.ok('wiring: the page loads desktop-persist.js after desktop-app.js', html.indexOf('desktop-persist.js') > html.indexOf('desktop-app.js'));
  t.ok('wiring: the banner says scratch work is temporary and offers Save Project', /Temporary scratch project/.test(desk) && /Save Project/.test(desk));
  t.ok('wiring: New Project, Open Folder and open recent ask before discarding', (desk.match(/unlessDiscardRefused\(/g) || []).length >= 4);
  t.ok('wiring: Save All no longer rewrites every file over the disk', !/FS\.write\(p, FS\._data\[p\]\.content\)/.test(desk));
  t.ok('wiring: a scratch Save does not claim the file was saved to disk', /Kept in the scratch project only/.test(read('app.js')));
  t.ok('wiring: terminals are only ended when the page really unloads', /addEventListener\('pagehide'/.test(read('desktop/desktop-terminal.js')) && !/addEventListener\('beforeunload'/.test(read('desktop/desktop-terminal.js')));
};

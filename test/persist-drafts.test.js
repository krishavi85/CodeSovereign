'use strict';
/* Unsaved editor text is never thrown away, and Save never silently overwrites a newer version of the file.
 * Both happened in the real app: switching files dropped typed text, and Save replaced a change made by another program. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load() {
  const files = { '/a.txt': 'a1', '/b.txt': 'b1' };
  const FS = {
    exists: (p) => p in files, read: (p) => (p in files ? files[p] : null), write: (p, c) => { files[p] = c; }
  };
  const win = { S: { ideFile: null, ideBuffer: '', ideDirty: false }, Engine: { FS } };
  win.window = win;
  const file = path.join(__dirname, '..', 'dist', 'app.drafts.js');
  vm.runInContext(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '', vm.createContext(win));
  return { S: win.S, D: win.CSDrafts, files };
}
const type = (S, text) => { S.ideBuffer = text; S.ideDirty = true; };

module.exports = async function (t) {
  const { S, D, files } = load();
  t.ok('drafts: the module exists', !!D);
  if (!D) return;

  D.select('/a.txt'); type(S, 'a typed');
  D.select('/b.txt');
  t.ok('drafts: switching shows the other file', S.ideFile === '/b.txt' && S.ideBuffer === 'b1' && !S.ideDirty);
  t.deepEqual('drafts: the unsaved file is remembered by name', D.names(), ['/a.txt']);
  D.select('/a.txt');
  t.ok('drafts: coming back brings the typed text, still unsaved', S.ideBuffer === 'a typed' && S.ideDirty === true);
  D.select('/a.txt');
  t.equal('drafts: selecting the same file again keeps it', S.ideBuffer, 'a typed');

  // saving
  const written = [], asked = [];
  const write = (p, text) => { written.push([p, text]); files[p] = text; };
  const yes = (m) => { asked.push(m); return Promise.resolve(true); };
  const no = (m) => { asked.push(m); return Promise.resolve(false); };
  const r = D.save({ path: '/a.txt', text: 'a typed', write, confirm: no });
  t.ok('save: with nothing changed underneath it writes at once, without asking', r === true && written.length === 1 && asked.length === 0);

  D.clear(); D.select('/a.txt'); type(S, 'mine');
  files['/a.txt'] = 'written by a run';
  written.length = 0;
  t.equal('save: a file rewritten since you started typing is not overwritten when you say no',
    await D.save({ path: '/a.txt', text: 'mine', write, confirm: no }), false);
  t.ok('save: it asked, and wrote nothing', asked.length === 1 && written.length === 0 && files['/a.txt'] === 'written by a run');
  t.equal('save: it overwrites when you say yes', await D.save({ path: '/a.txt', text: 'mine', write, confirm: yes }), true);
  t.equal('save: the latest revision is what is written', files['/a.txt'], 'mine');

  // a change made on disk by another program (a real folder)
  D.clear(); D.select('/b.txt'); type(S, 'b mine'); asked.length = 0; written.length = 0;
  const outside = () => Promise.resolve('changed outside');
  t.equal('save: an outside change is not overwritten when you say no', await D.save({ path: '/b.txt', text: 'b mine', write, confirm: no, disk: outside }), false);
  t.ok('save: and it said why', written.length === 0 && /another program/.test(asked[0] || ''));
  t.equal('save: an unchanged disk needs no question', await D.save({ path: '/b.txt', text: 'b mine', write, confirm: no, disk: () => Promise.resolve('b1') }), true);
  asked.length = 0;
  t.equal('save: when the disk cannot be read it asks instead of guessing',
    await D.save({ path: '/b.txt', text: 'b2', write, confirm: no, disk: () => Promise.reject(new Error('locked')) }), false);
  t.equal('save: asked once', asked.length, 1);

  // app wiring
  const dist = path.join(__dirname, '..', 'dist');
  const app = fs.readFileSync(path.join(dist, 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  t.ok('wiring: the page loads app.drafts.js before app.js', html.indexOf('src="app.drafts.js"') > 0 && html.indexOf('src="app.drafts.js"') < html.indexOf('src="app.js"'));
  t.ok('wiring: opening a file goes through the drafts', /function openFile\(p\) \{\s*window\.CSDrafts\.select\(p\);/.test(app));
  t.ok('wiring: Save goes through the guarded write', /window\.CSDrafts\.save\(\{/.test(app));
};

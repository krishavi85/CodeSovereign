'use strict';
/* The IDE keeps its own copy of the open file. Found by running the packaged app: after a run rewrote README.md the editor still showed the
 * old text, and Save wrote that old text back over the new file. A copy without unsaved edits must follow the file. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

module.exports = async function (t) {
  const app = fs.readFileSync(path.join(__dirname, '..', 'dist', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  const fn = (/^function syncIdeBuffer\(\) \{[\s\S]*?^\}/m.exec(app) || [''])[0];
  t.ok('ide: syncIdeBuffer() exists', !!fn);

  const files = { '/README.md': 'old text' };
  const ctx = vm.createContext({
    S: { ideFile: '/README.md', ideBuffer: 'old text', ideDirty: false },
    Engine: { FS: { exists: (p) => p in files, read: (p) => (p in files ? files[p] : null) } }
  });
  vm.runInContext(fn || 'function syncIdeBuffer() {}', ctx);
  const run = () => vm.runInContext('syncIdeBuffer()', ctx);

  files['/README.md'] = 'new text from the run';
  run();
  t.equal('ide: a copy without unsaved edits follows the file', ctx.S.ideBuffer, 'new text from the run');

  ctx.S.ideBuffer = 'my unsaved edit'; ctx.S.ideDirty = true;
  files['/README.md'] = 'rewritten again';
  run();
  t.equal('ide: unsaved edits are never thrown away', ctx.S.ideBuffer, 'my unsaved edit');

  ctx.S.ideDirty = false;
  delete files['/README.md'];
  run();
  t.ok('ide: a removed file is closed, so Save cannot bring it back', ctx.S.ideFile === null && ctx.S.ideBuffer === '');

  const render = app.slice(app.indexOf('\nfunction renderIDE() {'), app.indexOf('const openTabs', app.indexOf('\nfunction renderIDE() {')));
  t.ok('ide: the IDE syncs before it draws the editor', render.includes('syncIdeBuffer();'));
  const save = app.slice(app.indexOf('\nfunction saveFile() {'), app.indexOf('Engine.FS.write', app.indexOf('\nfunction saveFile() {')));
  t.ok('ide: Save syncs first, so a stale copy is never written', save.includes('syncIdeBuffer();'));
};

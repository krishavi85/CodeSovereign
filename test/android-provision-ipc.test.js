'use strict';
/* A2: the IPC surface of the toolchain provisioner: schema-validated, item names from a closed list, no path in or out, nothing the page can approve. */
const fs = require('fs');
const path = require('path');

const APP = path.join(__dirname, '..');
const ipc = require(path.join(APP, 'electron', 'lib', 'android-provision', 'ipc'));

module.exports = async (t) => {
  const calls = []; const root = path.join(require('os').tmpdir(), 'would-be-secret-root', 'android');
  const prov = {
    plan: () => ({ status: 'ok', root, items: [{ id: 'jdk', destination: 'jdk-17', state: 'missing' }], ready: false }),
    install: async (item) => { calls.push(['install', item]); return { status: 'declined', item, outcome: 'timeout' }; },
    licencePrepare: async () => ({ status: 'prepared', text: 'T', sha256: 'a'.repeat(64) }), packagesInstall: async () => ({ status: 'declined' }),
    remove: async () => ({ status: 'declined', root }), adopt: async () => ({ status: 'blocked', code: 'NOTHING_TO_ADOPT' })
  };
  const handlers = {}; const channels = ipc.register((c, fn) => { handlers[c] = fn; }, prov);
  const call = (name, p) => handlers['androidtoolchain:' + name]({}, p);

  t.ok('ipc: six channels, all under androidtoolchain:, none that downloads or deletes by URL/path', channels.length === 6 && channels.every((c) => /^androidtoolchain:[A-Za-z]+$/.test(c)) && !channels.some((c) => /url|path|file|run|exec|shell|download/i.test(c)));
  const bad = [];
  for (const [name, payload] of [['install', {}], ['install', { item: 'java' }], ['install', { item: '__proto__' }], ['install', { item: 'jdk', url: 'https://evil.example/x.zip' }], ['install', { item: 'jdk', sha256: 'a'.repeat(64) }], ['install', { item: ['jdk'] }],
    ['plan', { root: 'C:/x' }], ['plan', { path: 'C:/x' }], ['remove', { folder: 'C:/Users' }], ['remove', { all: true }], ['licencePrepare', { sha256: 'a'.repeat(64) }], ['packagesInstall', { accept: true }], ['packagesInstall', { text: 'accepted' }], ['packagesInstall', { packages: ['evil'] }], ['adopt', { folders: ['C:/'] }], ['install', 'jdk'], ['plan', null], ['plan', []]]) {
    const r = await call(name, payload); if (!(r && r.ok === false && r.code === 'BAD_REQUEST')) bad.push(name + ' ' + JSON.stringify(payload));
  }
  t.ok('ipc: unknown items, extra fields (url, sha256, path, folder, packages, accepted text), non-objects and arrays are refused before the provisioner is reached' + (bad.length ? ' (not refused: ' + bad.join('; ') + ')' : ''), bad.length === 0 && calls.length === 0);
  { const r = await call('install', { item: 'jdk' }); t.ok('ipc: install takes only an item name and returns the provisioner status (here a declined approval)', r.ok === true && r.status === 'declined' && r.outcome === 'timeout' && calls.length === 1 && calls[0][1] === 'jdk'); }
  { const r = await call('plan'); t.ok('ipc: the plan reaches the page WITHOUT the absolute toolchain folder (it is shown in the native dialog only)', r.ok === true && !('root' in r) && !JSON.stringify(r).includes('would-be-secret-root')); }
  { const r = await call('remove'); t.ok('ipc: no response carries a root/path field (a stray one makes the whole response BAD_RESPONSE)', r.ok === true && !('root' in r)); }
  { const leaky = { plan: () => ({ status: 'ok', items: [{ path: 'C:/x' }] }) }; const h = {}; ipc.register((c, fn) => { h[c] = fn; }, Object.assign({}, prov, leaky)); const r = await h['androidtoolchain:plan']({}, {});
    t.ok('ipc: a response that names a path is replaced by BAD_RESPONSE', r.ok === false && r.code === 'BAD_RESPONSE'); }
  { const h = {}; ipc.register((c, fn) => { h[c] = fn; }, Object.assign({}, prov, { remove: async () => { const e = new Error('disk said no at C:\\Users\\someone\\x'); e.code = 'EBUSY_THING'; throw e; } })); const r = await h['androidtoolchain:remove']({}, {});
    t.ok('ipc: a thrown error becomes {ok:false, code, error} and does not leak a user path', r.ok === false && r.code === 'EBUSY_THING' && !/someone/.test(r.error || '')); }
  // the bridge and the main wiring
  const pre = fs.readFileSync(path.join(APP, 'electron', 'preload.js'), 'utf8'); const block = /androidToolchain:\s*\{[\s\S]*?\n  \},/.exec(pre);
  t.ok('preload: androidToolchain has exactly the six methods, each a fixed channel, none takes a path, URL or content', !!block && (block[0].match(/invoke\('androidtoolchain:/g) || []).length === 6 && !/path|url|content|sha|folder/i.test(block[0].replace(/\/\*[\s\S]*?\*\//g, '')));
  const mainSrc = fs.readFileSync(path.join(APP, 'electron', 'main.js'), 'utf8');
  t.ok('main: the provisioner is wired with the native confirmation and the fixed owned folder (the CODESOVEREIGN_TOOLCHAIN_DIR override is not passed)', /android-provision'\)\.create\(\{[\s\S]{0,400}android-doctor'\)\.fixedRoot\(\)[\s\S]{0,300}createNativeConfirm/.test(mainSrc) && !/android-provision'\)\.create\(\{[\s\S]{0,400}(process\.env|TOOLCHAIN_DIR=)/.test(mainSrc.replace(/\/\*[\s\S]*?\*\//g, '')) && /android-provision'\)\.ipc\.register\(\(channel, fn\) => ipcMain\.handle\(channel, fn\)/.test(mainSrc));
};

'use strict';
/* The preview shows the page the workspace's app serves. Found by running the packaged app: a generated full-stack app puts its page in
 * public/ (served by server.js), while the preview kept showing the sample dashboard's old /index.html. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load() {
  const store = {};
  const win = {
    console: { log() {}, info() {}, warn() {}, error() {} },
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    addEventListener() {}, setTimeout, clearTimeout, setInterval, clearInterval, navigator: {}, Event: function Event() {},
    document: { createElement: () => ({ style: {}, appendChild() {}, addEventListener() {} }), body: { appendChild() {} }, readyState: 'complete', addEventListener() {} }
  };
  win.window = win;
  const ctx = vm.createContext(win);
  for (const f of ['vendor/acorn.js', 'engine.js', 'engine.schema.js', 'engine.auth.js', 'engine.jobs.js', 'engine.backend.js', 'engine.scaffold.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'dist', f), 'utf8'), ctx, { filename: f });
  }
  return win.Engine;
}

module.exports = async function (t) {
  const E = load();
  const FS = E.FS;

  E.Proj.create('Sovereign Starter', 'saas-dashboard');
  t.equal('preview: a sample or single-page project shows /index.html', E.Preview.entry(), '/index.html');
  t.match('preview: the sample page is what it shows', E.Preview.build(), /Pulse/);

  // the generator's real output, written over the sample the way a first "Generate App" does it
  const files = E.Scaffold.generate({ name: 'todolist', entities: [{ name: 'task', fields: [{ name: 'title', type: 'text', required: true }] }] });
  files.forEach((f) => FS.write(f.path, f.content));
  t.equal('preview: after a full app is generated it shows the page server.js serves', E.Preview.entry(), '/public/index.html');
  const html = E.Preview.build() || '';
  t.ok('preview: the generated app is shown, not the sample', html.includes('todolist') && !html.includes('Pulse'));
  t.ok('preview: the page\'s stylesheets are inlined from public/', html.includes('--color-accent') && !/<link[^>]+href=["']app\.css["']/.test(html));
  t.ok('preview: the page\'s scripts are inlined from public/', html.includes('const ENTITIES =') && !/<script[^>]+src=["']app\.js["']/.test(html));
  t.ok('preview: the nested CSP is still applied', /Content-Security-Policy/.test(html) && /connect-src 'none'/.test(html));

  // The preview's policy blocks loading, so the page's translation files travel with it; without them the generated runtime
  // replaced the English headings with key names such as "app.title" (seen in the real app).
  FS.write('/public/i18n/en.json', JSON.stringify({ 'app.title': 'My tasks', evil: '</script><script>window.BROKE_OUT = 1;</script>' }));
  const translated = E.Preview.build();
  const shim = (/<script data-cs-preview-files>([\s\S]*?)<\/script>/.exec(translated) || ['', ''])[1];
  t.ok('preview: the translation files travel with the page, ahead of its scripts', !!shim && translated.indexOf('data-cs-preview-files') < translated.indexOf('const ENTITIES ='));
  t.ok('preview: and behind the CSP', translated.indexOf('Content-Security-Policy') < translated.indexOf('data-cs-preview-files'));
  const passed = [];
  const page = { Response, Promise, fetch: (u) => { passed.push(u); return Promise.reject(new Error('blocked')); } };
  page.window = page;
  vm.runInContext(shim, vm.createContext(page));
  let catalogue = null;
  try { catalogue = await (await page.fetch('i18n/en.json')).json(); } catch (_) { /* reported below */ }
  t.equal('preview: the page can read its English text', catalogue && catalogue['app.title'], 'My tasks');
  try { await page.fetch('/api/task'); } catch (_) { /* blocked, as before */ }
  t.ok('preview: every other request still goes to the browser (and its policy)', passed.length === 1 && passed[0] === '/api/task');
  t.ok('preview: a translation cannot break out of the script', !translated.includes('<script>window.BROKE_OUT'));

  // web-root paths ("/app.js") resolve inside public/, never against the sample's files of the same name
  FS.write('/app.js', 'window.ROOT_FILE = 1;');
  FS.write('/public/app.js', 'window.PUBLIC_FILE = 1;');
  FS.write('/public/index.html', '<!doctype html><html><head><title>x</title></head><body><script src="/app.js"></script></body></html>');
  const rooted = E.Preview.build();
  t.ok('preview: a web-root path is served from public/', rooted.includes('PUBLIC_FILE') && !rooted.includes('ROOT_FILE'));

  // an express app that serves public/ counts too
  FS.write('/server.js', "const express = require('express');\nconst app = express();\napp.use(express.static('public'));\n");
  t.equal('preview: an express.static("public") server counts', E.Preview.entry(), '/public/index.html');

  // without a server that serves public/, a user's own root page stays the preview
  FS.write('/server.js', "console.log('not a web server');\n");
  t.equal('preview: public/index.html alone does not take over the root page', E.Preview.entry(), '/index.html');
  FS.remove('/server.js');
  FS.remove('/index.html');
  t.equal('preview: nothing to show without a root page or a server', E.Preview.entry(), null);
  t.equal('preview: and build() says so', E.Preview.build(), null);

  // what the IDE panel says about it
  const app = fs.readFileSync(path.join(__dirname, '..', 'dist', 'app.js'), 'utf8');
  t.ok('preview panel: names the page it shows', app.includes('preview:/${esc(previewEntry)}') && !app.includes('preview://index.html'));
  t.ok('preview panel: says when only the page is shown and the server is not running', app.includes('page only — the server is not running'));
  t.ok('preview window: the Run Preview title says it too', /— preview' \+ \(Engine\.Preview\.entry\(\) === '\/public\/index\.html' \? ' \(page only — the server is not running\)'/.test(app));
};

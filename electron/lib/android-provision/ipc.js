'use strict';
/* IPC surface of the Android toolchain provisioner (A2). Same rules as the other privileged surfaces: the module never touches ipcMain (main.js passes the
 * sender-guarded `handle`), requests AND responses are schema-validated, unknown properties are rejected, and nothing carries a path.
 * The page can ASK for a step (an item name from a closed list); it cannot approve it (a native dialog built in the main process from the pinned manifest),
 * cannot name a URL, a checksum, a folder or a package, and cannot see the toolchain folder's absolute path. */
const { validate } = require('../modelstudio/schema');
const { clean } = require('../modelstudio/ipc');

const S = { type: 'string' };
const OBJ = (properties, required) => ({ type: 'object', additionalProperties: false, properties, required: required || [] });
const ITEMS = ['jdk', 'cmdline-tools', 'gradle'];
const SETS = ['build', 'emulator'];                       // which group of SDK packages: a word from this list, never a package id
const REQ = { plan: OBJ({}), install: OBJ({ item: { enum: ITEMS } }, ['item']), licencePrepare: OBJ({ set: { enum: SETS } }), packagesInstall: OBJ({ set: { enum: SETS } }), remove: OBJ({}), adopt: OBJ({}) };
const RES = Object.fromEntries(Object.keys(REQ).map((k) => [k, { type: 'object', required: ['ok', 'status'], properties: { ok: { const: true }, status: S } }]));
const TABLE = Object.keys(REQ).map((k) => ['androidtoolchain:' + k, k]);
const CHANNELS = TABLE.map((t) => t[0]);

const PATHY = /^(path|artifact_rel|rel|rel_path|dir|folder|file|files|cwd|root)$/i;
const leaks = (v, d) => (d > 8 || v === null || typeof v !== 'object' ? false : Array.isArray(v) ? v.some((x) => leaks(x, d + 1)) : Object.keys(v).some((k) => PATHY.test(k) || leaks(v[k], d + 1)));

function makeHandler(name, prov) {
  return async function (_event, payload) {
    const p = payload === undefined ? {} : payload;
    if (p === null || typeof p !== 'object' || Array.isArray(p)) return { ok: false, code: 'BAD_REQUEST', error: 'the request must be an object' };
    const errs = validate(REQ[name], p); if (errs.length) return { ok: false, code: 'BAD_REQUEST', error: clean(errs[0]) };
    try {
      const raw = name === 'install' ? await prov.install(p.item) : (name === 'licencePrepare' || name === 'packagesInstall') ? await prov[name](p.set) : await prov[name]();
      const out = Object.assign({}, raw); delete out.root;                         // the absolute folder is shown in the native dialog only
      const res = Object.assign({ ok: true }, out);
      if (validate(RES[name], res).length) return { ok: false, code: 'BAD_RESPONSE', error: 'the response did not match its schema' };
      if (leaks(res, 0)) return { ok: false, code: 'BAD_RESPONSE', error: 'the response named a path' };
      return res;
    } catch (e) { return { ok: false, code: e && e.code && /^[A-Z_]{3,40}$/.test(e.code) ? e.code : 'ERROR', error: clean(e && e.message) }; }
  };
}
function register(handle, prov) { for (const [channel, name] of TABLE) handle(channel, makeHandler(name, prov)); return CHANNELS.slice(); }

module.exports = { register, makeHandler, CHANNELS, REQ, RES, ITEMS, SETS };

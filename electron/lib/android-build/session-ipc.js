'use strict';
/* IPC surface of the Android build session (A7). Same rules as the other privileged surfaces: the module never touches ipcMain (main.js passes the
 * sender-guarded `handle`), requests AND responses are schema-validated, unknown properties are rejected, and nothing carries a path. The page can ASK
 * for a build (one boolean: also run the emulator); it cannot approve it (a native dialog does), cannot name a folder, task or flag. */
const { validate } = require('../modelstudio/schema');
const { clean } = require('../modelstudio/ipc');

const OBJ = (properties, required) => ({ type: 'object', additionalProperties: false, properties, required: required || [] });
const REQ = { status: OBJ({}), start: OBJ({ emulator: { type: 'boolean' }, sandbox: { type: 'boolean' }, offline: { type: 'boolean' } }), preparecache: OBJ({}), cancel: OBJ({}) };
const RES = { status: { type: 'object', required: ['ok', 'state'] }, start: { type: 'object', required: ['ok', 'status'] }, preparecache: { type: 'object', required: ['ok', 'status'] }, cancel: { type: 'object', required: ['ok', 'status'] } };
const TABLE = Object.keys(REQ).map((k) => ['androidbuild:' + k, k]);
const CHANNELS = TABLE.map((t) => t[0]);

const PATHY = /^(path|artifact_rel|rel|rel_path|dir|folder|file|files|cwd|root|apkPath)$/i;
const leaks = (v, d) => (d > 8 || v === null || typeof v !== 'object' ? false : Array.isArray(v) ? v.some((x) => leaks(x, d + 1)) : Object.keys(v).some((k) => PATHY.test(k) || leaks(v[k], d + 1)));
const ABS = /[A-Za-z]:\\|\\\\[A-Za-z]|AppData/;

function makeHandler(name, sess) {
  return async function (_event, payload) {
    const p = payload === undefined ? {} : payload;
    if (p === null || typeof p !== 'object' || Array.isArray(p)) return { ok: false, code: 'BAD_REQUEST', error: 'the request must be an object' };
    const errs = validate(REQ[name], p); if (errs.length) return { ok: false, code: 'BAD_REQUEST', error: clean(errs[0]) };
    try {
      const raw = name === 'start' ? await sess.start({ emulator: p.emulator === true, sandbox: p.sandbox === true, offline: p.offline === true }) : name === 'preparecache' ? await sess.prepareCache() : name === 'status' ? sess.status() : sess.cancel();
      const out = Object.assign({ ok: true }, raw);
      if (validate(RES[name], out).length) return { ok: false, code: 'BAD_RESPONSE', error: 'the response did not match its schema' };
      if (leaks(out, 0) || ABS.test(JSON.stringify(out))) return { ok: false, code: 'BAD_RESPONSE', error: 'the response named a path' };
      return out;
    } catch (e) { return { ok: false, code: e && e.code && /^[A-Z_]{3,40}$/.test(e.code) ? e.code : 'ERROR', error: clean(e && e.message) }; }
  };
}
function register(handle, sess) { for (const [channel, name] of TABLE) handle(channel, makeHandler(name, sess)); return CHANNELS.slice(); }

module.exports = { register, makeHandler, CHANNELS, REQ, RES };

'use strict';
/* IPC surface of Hosted GPU. Same rules as Model Studio and Dual-Brain: main.js passes the sender-guarded `handle`, requests AND responses
 * are schema-validated, unknown properties are rejected, nothing carries a file path in either direction, and every channel except
 * status/setEnabled refuses while the flag is off. The page can ask for an upload; only the native dialog can approve it. */
const { validate } = require('../modelstudio/schema');
const { clean } = require('../modelstudio/ipc');

const S = { type: 'string' };
const OBJ = (properties, required) => ({ type: 'object', additionalProperties: false, properties, required: required || [] });
const NONE = OBJ({});
const JOB = OBJ({ jobId: { type: 'string', pattern: '^gjob_[0-9a-f]{16}$' } }, ['jobId']);

const REQ = {
  status: NONE, setEnabled: OBJ({ enabled: { type: 'boolean' } }, ['enabled']), refreshAccount: NONE, pickCli: NONE, pickPrompts: NONE,
  prepare: OBJ({ sourceId: { type: 'string', pattern: '^gsrc_[0-9a-f]{16}$' }, model: { type: 'string', pattern: '^[a-z0-9][a-z0-9._:-]{0,59}$' }, minutes: { type: 'integer', minimum: 15, maximum: 120 }, maxOutputTokens: { type: 'integer', minimum: 1, maximum: 1024 } }, ['sourceId', 'model']),
  approveAndSubmit: OBJ({ jobId: JOB.properties.jobId, decision: { enum: ['granted', 'denied'] } }, ['jobId', 'decision']),
  runLocal: JOB, cancelLocal: JOB, discard: JOB, resolveUnknown: JOB, deleteRemote: JOB, jobs: NONE, job: JOB, results: JOB, exportResults: JOB, openOnKaggle: JOB
};
const OK = (required, properties) => ({ type: 'object', required: ['ok'].concat(required || []), properties: Object.assign({ ok: { const: true } }, properties || {}) });
const STATE = OK(['jobId', 'state'], { jobId: S, state: S });
const STATUS = OK(['enabled', 'signIn', 'models'], { enabled: { type: 'boolean' }, signIn: S, models: { type: 'array' } });
const RES = {
  status: STATUS, setEnabled: OK(['enabled'], { enabled: { type: 'boolean' } }), refreshAccount: STATUS,
  pickCli: OK([], { chosen: { type: 'boolean' }, cancelled: { type: 'boolean' } }),
  pickPrompts: OK([], { sourceId: S, sourceName: S, prompts: { type: 'array' }, cancelled: { type: 'boolean' } }),
  prepare: OK(['jobId'], { jobId: S }), approveAndSubmit: OK(['decided', 'state'], { decided: { enum: ['granted', 'denied', 'declined'] }, state: S }),
  runLocal: OK(['jobId'], { jobId: S }), cancelLocal: OK(['jobId']), discard: STATE, resolveUnknown: STATE,
  deleteRemote: OK(['jobId', 'deleted'], { deleted: { type: 'boolean' } }), jobs: OK(['jobs'], { jobs: { type: 'array' } }), job: OK(['job'], { job: { type: 'object' } }),
  results: OK(['jobId', 'partial'], { partial: { type: 'boolean' } }), exportResults: OK(['saved'], { saved: { type: 'boolean' } }), openOnKaggle: OK(['opened'], { opened: { type: 'boolean' } })
};

const TABLE = Object.keys(REQ).map((name) => ['hostedgpu:' + name, name]);
const CHANNELS = TABLE.map((t) => t[0]);
const ARGS = {
  setEnabled: (p) => [p.enabled], prepare: (p) => [p], approveAndSubmit: (p) => [p.jobId, p.decision]
};
const argsFor = (name, p) => (ARGS[name] ? ARGS[name](p) : (REQ[name] === JOB ? [p.jobId] : []));
const WHILE_OFF = ['status', 'setEnabled'];
const PATHY = /^(path|artifact_rel|rel|rel_path|dir|folder|file|files|cwd)$/i;
const leaks = (v, d) => (d > 8 || v === null || typeof v !== 'object' ? false : Array.isArray(v) ? v.some((x) => leaks(x, d + 1)) : Object.keys(v).some((k) => PATHY.test(k) || leaks(v[k], d + 1)));

function makeHandler(name, controller) {
  return async function (_event, payload) {
    const p = payload === undefined ? {} : payload;
    if (p === null || typeof p !== 'object' || Array.isArray(p)) return { ok: false, code: 'BAD_REQUEST', error: 'the request must be an object' };
    const errs = validate(REQ[name], p); if (errs.length) return { ok: false, code: 'BAD_REQUEST', error: clean(errs[0]) };
    if (!WHILE_OFF.includes(name) && !controller.enabled()) return { ok: false, code: 'HOSTED_GPU_DISABLED', error: 'Hosted GPU is turned off' };
    try {
      const res = Object.assign({ ok: true }, await controller[name](...argsFor(name, p)));
      if (validate(RES[name], res).length) return { ok: false, code: 'BAD_RESPONSE', error: 'the response did not match its schema' };
      if (leaks(res, 0)) return { ok: false, code: 'BAD_RESPONSE', error: 'the response named a file path' };
      return res;
    } catch (e) { return { ok: false, code: e && e.code && /^[A-Z_]{3,40}$/.test(e.code) ? e.code : 'ERROR', error: clean(e && e.message) }; }
  };
}
function register(handle, controller) { for (const [channel, name] of TABLE) handle(channel, makeHandler(name, controller)); return CHANNELS.slice(); }

module.exports = { register, makeHandler, CHANNELS, REQ, RES };

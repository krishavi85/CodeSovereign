'use strict';
/* IPC surface of the learning engine (SALE-1). Same rules as Model Studio's: the module never touches ipcMain (main.js passes the
 * sender-guarded `handle`), every request AND response is schema-validated, unknown properties are rejected, nothing carries a file path,
 * and every channel except status/setEnabled refuses while the flag is off. The page can propose and request; it cannot approve (approval
 * is a native dialog), cannot name a file, a program or a header, and cannot enable training or execution for a source. */
const { validate } = require('../modelstudio/schema');
const { clean } = require('../modelstudio/ipc');
const { TOPICS, KINDS } = require('./sources');

const S = { type: 'string' };
const OBJ = (properties, required) => ({ type: 'object', additionalProperties: false, properties, required: required || [] });
const SRC = { type: 'string', pattern: '^lsrc_[0-9a-f]{16}$' };
const JOB = { type: 'string', pattern: '^fjob_[0-9a-f]{16}$' };
const DOCID = { type: 'string', pattern: '^doc_[0-9a-f]{24}$' };
const URLS = { type: 'string', maxLength: 2048, pattern: '^https?://' };

const REQ = {
  status: OBJ({}),
  setEnabled: OBJ({ enabled: { type: 'boolean' } }, ['enabled']),
  schedule: OBJ({}),
  setSchedule: OBJ({
    enabled: { type: 'boolean' }, paused: { type: 'boolean' }, cron: { type: 'string', pattern: '^[0-9*/,\\- ]{1,60}$' }, timezone: { type: 'string', maxLength: 64, pattern: '^[A-Za-z_]+(/[A-Za-z0-9_+-]+){0,2}$' },
    missedRun: { enum: ['once_on_next_start', 'skip'] }, overlapPolicy: { const: 'skip_if_active' }, lookbackDays: { type: 'integer', minimum: 1, maximum: 31 },
    maxRuntimeMinutes: { type: 'integer', minimum: 1, maximum: 240 }, maxNewDocuments: { type: 'integer', minimum: 1, maximum: 500 }, maxDownloadMegabytes: { type: 'integer', minimum: 1, maximum: 500 },
    autoFineTune: { const: false }, autoDeployModel: { const: false }, validateAfterSync: { type: 'boolean' }, publishAfterValidate: { type: 'boolean' }
  }),
  sources: OBJ({}),
  proposeSource: OBJ({
    name: { type: 'string', maxLength: 80 }, topic: { enum: TOPICS }, kind: { enum: KINDS }, urls: { type: 'array', minItems: 1, maxItems: 20, items: URLS }, urlPrefix: URLS,
    license: OBJ({ id: { type: 'string', maxLength: 60 }, termsUrl: URLS }, ['id', 'termsUrl']),
    permissions: OBJ({ discover: { type: 'boolean' }, fetch: { type: 'boolean' }, index: { type: 'boolean' }, summarize: { type: 'boolean' }, cite: { type: 'boolean' }, train: { type: 'boolean' } }),
    limits: OBJ({ maxBytesPerDoc: { type: 'integer', minimum: 1024, maximum: 2097152 }, maxDocsPerRun: { type: 'integer', minimum: 1, maximum: 120 }, minIntervalMs: { type: 'integer', minimum: 0, maximum: 60000 } })
  }, ['name', 'topic', 'kind', 'urls', 'license', 'permissions']),
  approveSource: OBJ({ sourceId: SRC, decision: { enum: ['granted', 'denied'] } }, ['sourceId', 'decision']),
  setSourceState: OBJ({ sourceId: SRC, action: { enum: ['pause', 'resume', 'revoke'] } }, ['sourceId', 'action']),
  setEgress: OBJ({ decision: { enum: ['granted', 'denied', 'revoked'] } }, ['decision']),
  startSync: OBJ({ sourceIds: { type: 'array', maxItems: 20, items: SRC }, topics: { type: 'array', maxItems: 6, items: { enum: TOPICS } } }),
  retrySource: OBJ({ sourceId: SRC }, ['sourceId']),
  cancelSync: OBJ({ jobId: JOB }, ['jobId']),
  jobs: OBJ({}),
  job: OBJ({ jobId: JOB }, ['jobId']),
  documents: OBJ({ sourceId: SRC, limit: { type: 'integer', minimum: 1, maximum: 500 } }),
  validate: OBJ({ limit: { type: 'integer', minimum: 1, maximum: 500 } }),
  reviewDocument: OBJ({ documentId: DOCID, decision: { enum: ['granted', 'denied'] } }, ['documentId', 'decision']),
  setSourceAuthority: OBJ({ sourceId: SRC, rank: { enum: ['primary', 'secondary'] } }, ['sourceId', 'rank']),
  publish: OBJ({}), rollback: OBJ({}), knowledge: OBJ({}),
  search: OBJ({ query: { type: 'string', minLength: 1, maxLength: 200 }, limit: { type: 'integer', minimum: 1, maximum: 20 } }, ['query']),
  claims: OBJ({ status: { enum: ['pending', 'accepted', 'disputed', 'superseded'] }, subject: { type: 'string', maxLength: 80 }, limit: { type: 'integer', minimum: 1, maximum: 200 } }),
  document: OBJ({ documentId: DOCID }, ['documentId'])
};
const OK = (required, properties) => ({ type: 'object', required: ['ok'].concat(required || []), properties: Object.assign({ ok: { const: true } }, properties || {}) });
const RES = {
  status: OK(['enabled', 'phase', 'egress'], { enabled: { type: 'boolean' }, phase: S, egress: { type: 'object' } }),
  setEnabled: OK(['enabled']), schedule: OK(['schedule'], { schedule: { type: 'object' } }), setSchedule: OK(['schedule'], { schedule: { type: 'object' } }),
  sources: OK(['sources'], { sources: { type: 'array' } }), proposeSource: OK(['proposalId'], { proposalId: S }),
  approveSource: OK(['decided', 'status'], { decided: { enum: ['granted', 'denied', 'declined'] }, status: S }), setSourceState: OK(['status'], { status: S }),
  setEgress: OK(['decided'], { decided: { enum: ['granted', 'denied', 'declined', 'revoked'] } }),
  startSync: OK(['status'], { status: S }), retrySource: OK(['status'], { status: S }), cancelSync: OK(['jobId'], { jobId: S }),
  jobs: OK(['jobs'], { jobs: { type: 'array' } }), job: OK(['job'], { job: { type: 'object' } }), documents: OK(['documents'], { documents: { type: 'array' } }),
  validate: OK(['result'], { result: { type: 'object' } }),
  reviewDocument: OK(['decided', 'status'], { decided: { enum: ['granted', 'denied', 'declined'] }, status: S }),
  setSourceAuthority: OK(['decided'], { decided: { enum: ['granted', 'denied', 'declined'] } }),
  publish: OK(['status'], { status: S }), rollback: OK(['version'], { version: { type: 'integer' } }), knowledge: OK(['knowledge'], { knowledge: { type: 'object' } }),
  search: OK(['results'], { results: { type: 'array' } }), claims: OK(['claims'], { claims: { type: 'array' } }), document: OK(['provenance'], { provenance: { type: 'object' } })
};
const TABLE = [['learning:status', 'status', true], ['learning:setEnabled', 'setEnabled', true], ['learning:schedule', 'schedule'], ['learning:setSchedule', 'setSchedule'], ['learning:sources', 'sources'], ['learning:proposeSource', 'proposeSource'],
  ['learning:approveSource', 'approveSource'], ['learning:setSourceState', 'setSourceState'], ['learning:setEgress', 'setEgress'], ['learning:startSync', 'startSync'], ['learning:retrySource', 'retrySource'], ['learning:cancelSync', 'cancelSync'],
  ['learning:jobs', 'jobs'], ['learning:job', 'job'], ['learning:documents', 'documents'],
  ['learning:validate', 'validate'], ['learning:reviewDocument', 'reviewDocument'], ['learning:setSourceAuthority', 'setSourceAuthority'], ['learning:publish', 'publish'], ['learning:rollback', 'rollback'], ['learning:knowledge', 'knowledge'], ['learning:search', 'search'], ['learning:claims', 'claims'], ['learning:document', 'document']];
const CHANNELS = TABLE.map((t) => t[0]);
const ARGS = { status: () => [], setEnabled: (p) => [p.enabled], schedule: () => [], setSchedule: (p) => [p], sources: () => [], proposeSource: (p) => [p], approveSource: (p) => [p.sourceId, p.decision], setSourceState: (p) => [p.sourceId, p.action], setEgress: (p) => [p.decision], startSync: (p) => [p], retrySource: (p) => [p.sourceId], cancelSync: (p) => [p.jobId], jobs: () => [], job: (p) => [p.jobId], documents: (p) => [p],
  validate: (p) => [p], reviewDocument: (p) => [p.documentId, p.decision], setSourceAuthority: (p) => [p.sourceId, p.rank], publish: () => [], rollback: () => [], knowledge: () => [], search: (p) => [p], claims: (p) => [p], document: (p) => [p.documentId] };
const PATHY = /^(path|artifact_rel|rel_path|dir|folder|file|cwd)$/i;
const leaks = (v, d) => (d > 6 || v === null || typeof v !== 'object' ? false : Array.isArray(v) ? v.some((x) => leaks(x, d + 1)) : Object.keys(v).some((k) => PATHY.test(k) || leaks(v[k], d + 1)));

function makeHandler(name, controller, runsDisabled) {
  return async function (_event, payload) {
    const p = payload === undefined ? {} : payload;
    if (p === null || typeof p !== 'object' || Array.isArray(p)) return { ok: false, code: 'BAD_REQUEST', error: 'the request must be an object' };
    const errs = validate(REQ[name], p); if (errs.length) return { ok: false, code: 'BAD_REQUEST', error: clean(errs[0]) };
    if (!runsDisabled && !controller.enabled()) return { ok: false, code: 'LEARNING_DISABLED', error: 'the learning engine is turned off' };
    try {
      const res = Object.assign({ ok: true }, await controller[name](...ARGS[name](p)));
      if (validate(RES[name], res).length) return { ok: false, code: 'BAD_RESPONSE', error: 'the response did not match its schema' };
      if (leaks(res, 0)) return { ok: false, code: 'BAD_RESPONSE', error: 'the response named a file path' };
      return res;
    } catch (e) { return { ok: false, code: e && e.code && /^[A-Z_]{3,40}$/.test(e.code) ? e.code : 'ERROR', error: clean(e && e.message) }; }
  };
}
function register(handle, controller) { for (const [channel, name, rd] of TABLE) handle(channel, makeHandler(name, controller, rd === true)); return CHANNELS.slice(); }

module.exports = { register, makeHandler, CHANNELS, REQ, RES };

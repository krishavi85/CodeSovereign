'use strict';
/* IPC surface of Model Studio: one table of channels, each with a REQUEST schema and a RESPONSE schema. The main process validates
 * the request before the handler runs (unknown properties are rejected, so a page cannot smuggle in an output path, an executable or
 * trust_remote_code) and validates the response before it leaves (a handler bug cannot leak a field the schema does not allow).
 *
 * This file never touches ipcMain: main.js passes in `handle`, which is ipcMain.handle AFTER the sender guard (lib/ipc-guard.js)
 * wrapped it, so every channel below is answered to the application window only. The renderer cannot name a path: folders are
 * chosen in a native dialog by the main process and referred to by an opaque id (src_...). */
const { validate } = require('./schema');

const S = { type: 'string' };
const ID = (prefix) => ({ type: 'string', pattern: '^' + prefix + '_[0-9a-f]{16}$' });
const NAME = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$' };
const DEVICE = { enum: ['auto', 'cpu', 'gpu'] };
const OBJ = (properties, required) => ({ type: 'object', additionalProperties: false, properties, required: required || [] });

const SOURCE_SEL = OBJ({
  sourceId: ID('src'), ownership: { enum: ['owned', 'third_party'] }, attested: { type: 'boolean' },
  declaredLicense: { type: 'string', maxLength: 60, pattern: '^[A-Za-z0-9.+() -]*$' }, permissionScope: { enum: ['train_and_eval', 'eval_only'] }
}, ['sourceId', 'ownership', 'attested']);

const BUDGET = OBJ({ maxSteps: { type: 'integer', minimum: 1, maximum: 100000 }, maxMinutes: { type: 'integer', minimum: 1, maximum: 1440 }, maxDiskMB: { type: 'integer', minimum: 1, maximum: 512000 }, maxRamGB: { type: 'number', minimum: 0.1, maximum: 1024 } });
const JOB = {
  experimentName: NAME, baseModelId: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{1,63}$' }, datasetId: ID('ds'), device: DEVICE,
  adapter: { enum: ['mock', 'lora-bf16'] }, outputLabel: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,39}$' },
  workload: OBJ({ steps: { type: 'integer', minimum: 1, maximum: 1000 } }), budget: BUDGET
};
const REQ = {
  status: OBJ({}),
  setEnabled: OBJ({ enabled: { type: 'boolean' } }, ['enabled']),
  capability: OBJ({ device: DEVICE }),
  baseModels: OBJ({}),
  jobCreate: OBJ(JOB, ['experimentName', 'baseModelId', 'datasetId']),
  jobPrepare: OBJ(JOB, ['experimentName', 'baseModelId', 'datasetId']),
  approvalDecide: OBJ({ paramsHash: { type: 'string', pattern: '^[0-9a-f]{64}$' }, decision: { enum: ['granted', 'denied'] } }, ['paramsHash', 'decision']),
  approvalList: OBJ({}),
  jobCancel: OBJ({ jobId: ID('job') }, ['jobId']),
  jobResume: OBJ({ jobId: ID('job') }, ['jobId']),
  jobVerify: OBJ({ jobId: ID('job') }, ['jobId']),
  jobLogs: OBJ({ jobId: ID('job'), limit: { type: 'integer', minimum: 1, maximum: 500 } }, ['jobId']),
  resources: OBJ({}),
  jobs: OBJ({}),
  jobGet: OBJ({ jobId: ID('job') }, ['jobId']),
  audit: OBJ({ limit: { type: 'integer', minimum: 1, maximum: 500 } }),
  datasetPickSource: OBJ({}),
  datasetSources: OBJ({}),
  datasetImport: OBJ({
    name: NAME, role: { enum: ['train', 'sealed_eval'] },
    sources: { type: 'array', minItems: 1, maxItems: 20, items: SOURCE_SEL },
    split: OBJ({ seed: { type: 'string', maxLength: 64, pattern: '^[A-Za-z0-9._-]*$' }, ratios: OBJ({ train: { type: 'number', minimum: 0, maximum: 1 }, validation: { type: 'number', minimum: 0, maximum: 1 }, test: { type: 'number', minimum: 0, maximum: 1 } }), chronological: OBJ({ enabled: { type: 'boolean' } }, ['enabled']) }),
    options: OBJ({ maxTokens: { type: 'integer', minimum: 128, maximum: 32768 }, minQuality: { type: 'number', minimum: 0, maximum: 1 } })
  }, ['name', 'role', 'sources']),
  datasets: OBJ({}),
  datasetGet: OBJ({ datasetId: ID('ds') }, ['datasetId']),
  datasetVerify: OBJ({ datasetId: ID('ds') }, ['datasetId'])
};

const RES_OK = (required, properties) => ({ type: 'object', required: ['ok'].concat(required || []), properties: Object.assign({ ok: { const: true } }, properties || {}) });
const RES = {
  status: RES_OK(['enabled', 'phase', 'capabilities'], { enabled: { type: 'boolean' }, phase: S, capabilities: { type: 'object' } }),
  setEnabled: RES_OK(['enabled'], { enabled: { type: 'boolean' } }),
  capability: RES_OK(['allowed', 'classification', 'remediation'], { allowed: { type: 'boolean' }, remediation: { type: 'array', items: S } }),
  baseModels: RES_OK(['models'], { models: { type: 'array' } }),
  jobCreate: RES_OK(['jobId', 'state', 'code', 'reason', 'remediation'], { jobId: S, state: S, remediation: { type: 'array', items: S } }),
  jobPrepare: RES_OK(['paramsHash', 'adapter', 'params', 'estimate', 'resource', 'required', 'approvals'], { paramsHash: S, approvals: { type: 'array' }, required: { type: 'array', items: S } }),
  approvalDecide: RES_OK(['decided', 'scopes'], { decided: { enum: ['granted', 'denied', 'declined'] }, scopes: { type: 'array', items: S } }),
  approvalList: RES_OK(['approvals', 'decisions'], { approvals: { type: 'array' }, decisions: { type: 'array' } }),
  jobCancel: RES_OK(['jobId', 'state'], { jobId: S, state: S }),
  jobResume: RES_OK(['jobId', 'state'], { jobId: S, state: S }),
  jobVerify: RES_OK(['intact', 'problems', 'checked'], { intact: { type: 'boolean' }, problems: { type: 'array', items: S } }),
  jobLogs: RES_OK(['logs'], { logs: { type: 'array' } }),
  resources: RES_OK(['host', 'limits', 'adapters'], { host: { type: 'object' }, limits: { type: 'object' }, adapters: { type: 'array' } }),
  jobs: RES_OK(['jobs'], { jobs: { type: 'array' } }),
  jobGet: RES_OK(['job'], { job: { type: 'object' } }),
  audit: RES_OK(['events', 'chain'], { events: { type: 'array' }, chain: { type: 'object' } }),
  datasetPickSource: RES_OK([], {}),
  datasetSources: RES_OK(['sources'], { sources: { type: 'array' } }),
  datasetImport: RES_OK(['created', 'outcome'], { created: { type: 'boolean' }, outcome: { enum: ['CREATED', 'EMPTY', 'BLOCKED', 'ALREADY_EXISTS'] } }),
  datasets: RES_OK(['datasets'], { datasets: { type: 'array' } }),
  datasetGet: RES_OK(['dataset'], { dataset: { type: 'object' } }),
  datasetVerify: RES_OK(['problems'], { problems: { type: 'array', items: S } })
};

// [channel, controller method, runs when disabled]
const TABLE = [
  ['modelstudio:status', 'status', true], ['modelstudio:setEnabled', 'setEnabled', true],
  ['modelstudio:capability', 'capability'], ['modelstudio:baseModels', 'baseModels'],
  ['modelstudio:jobCreate', 'jobCreate'], ['modelstudio:jobPrepare', 'jobPrepare'], ['modelstudio:approvalDecide', 'approvalDecide'], ['modelstudio:approvalList', 'approvalList'], ['modelstudio:jobCancel', 'jobCancel'], ['modelstudio:jobResume', 'jobResume'], ['modelstudio:jobVerify', 'jobVerify'], ['modelstudio:jobLogs', 'jobLogs'], ['modelstudio:resources', 'resources'], ['modelstudio:jobs', 'jobs'], ['modelstudio:jobGet', 'jobGet'], ['modelstudio:audit', 'audit'],
  ['modelstudio:datasetPickSource', 'datasetPickSource'], ['modelstudio:datasetSources', 'datasetSources'], ['modelstudio:datasetImport', 'datasetImport'],
  ['modelstudio:datasets', 'datasets'], ['modelstudio:datasetGet', 'datasetGet'], ['modelstudio:datasetVerify', 'datasetVerify']
];
const CHANNELS = TABLE.map((t) => t[0]);

// the page may be told what failed, never where on disk
const clean = (m) => String(m || 'error').replace(/[A-Za-z]:[\\/][^\s"'`)]*/g, '[path]').replace(/(?:\/(?:home|Users|tmp|var)\/)[^\s"'`)]*/g, '[path]').slice(0, 240);
const PATHY = /^(path|approved_path|manifest_rel_path|rel_path|artifact_rel_path|dir|folder|file|cwd)$/i;
function leaksPath(v, depth) {
  if (depth > 6 || v === null || typeof v !== 'object') return false;
  if (Array.isArray(v)) return v.some((x) => leaksPath(x, depth + 1));
  return Object.keys(v).some((k) => PATHY.test(k) || leaksPath(v[k], depth + 1));
}
const argsFor = {
  status: () => [], setEnabled: (p) => [p.enabled], capability: (p) => [p], baseModels: () => [], jobCreate: (p) => [p], jobPrepare: (p) => [p], approvalDecide: (p) => [p.paramsHash, p.decision], approvalList: () => [], jobCancel: (p) => [p.jobId], jobResume: (p) => [p.jobId], jobVerify: (p) => [p.jobId], jobLogs: (p) => [p.jobId, p.limit], resources: () => [], jobs: () => [], jobGet: (p) => [p.jobId], audit: (p) => [p.limit],
  datasetPickSource: () => [], datasetSources: () => [], datasetImport: (p) => [p], datasets: () => [], datasetGet: (p) => [p.datasetId], datasetVerify: (p) => [p.datasetId]
};

function makeHandler(name, controller, runsDisabled) {
  return async function (_event, payload) {
    const p = payload === undefined ? {} : payload;
    if (p === null || typeof p !== 'object' || Array.isArray(p)) return { ok: false, code: 'BAD_REQUEST', error: 'the request must be an object' };
    const errs = validate(REQ[name], p);
    if (errs.length) return { ok: false, code: 'BAD_REQUEST', error: clean(errs[0]) };
    if (!runsDisabled && !controller.enabled()) return { ok: false, code: 'MODEL_STUDIO_DISABLED', error: 'Model Studio is turned off' };
    try {
      const r = await controller[name](...argsFor[name](p));
      const res = Object.assign({ ok: true }, r);
      const bad = validate(RES[name], res);
      if (bad.length) return { ok: false, code: 'BAD_RESPONSE', error: 'the response did not match its schema' };
      if (leaksPath(res, 0)) return { ok: false, code: 'BAD_RESPONSE', error: 'the response named a file path' };
      return res;
    } catch (e) { return { ok: false, code: e && e.code && /^[A-Z_]{3,40}$/.test(e.code) ? e.code : 'ERROR', error: clean(e && e.message) }; }
  };
}

// handle: ipcMain.handle as already wrapped by the sender guard
function register(handle, controller) {
  for (const [channel, name, runsDisabled] of TABLE) handle(channel, makeHandler(name, controller, runsDisabled === true));
  return CHANNELS.slice();
}

module.exports = { register, CHANNELS, REQ, RES, TABLE, makeHandler, clean };

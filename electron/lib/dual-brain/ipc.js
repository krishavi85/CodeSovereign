'use strict';
/* IPC surface of Dual-Brain (DB-1). Same rules as Model Studio and the learning engine: the module never touches ipcMain (main.js passes the
 * sender-guarded `handle`), requests AND responses are schema-validated, unknown properties are rejected, nothing carries a file path, and every
 * channel except status/setEnabled refuses while the flag is off. The page can propose a run and ask for it; it cannot approve it (native dialog),
 * choose a verdict, name a tool, or supply a permission. */
const { validate } = require('../modelstudio/schema');
const { clean } = require('../modelstudio/ipc');

const S = { type: 'string' };
const OBJ = (properties, required) => ({ type: 'object', additionalProperties: false, properties, required: required || [] });
const RUN = { type: 'string', pattern: '^drun_[0-9a-f]{16}$' };
const ART = { type: 'string', pattern: '^dart_[0-9a-f]{16}$' };
const HAND = { type: 'string', pattern: '^dhand_[0-9a-f]{16}$' };
const COMMAND = { type: 'array', minItems: 2, maxItems: 9, items: { type: 'string', minLength: 1, maxLength: 120 } };
const MODEL = { type: 'string', pattern: '^[a-z0-9][a-z0-9._:-]{0,59}$' };

const REQ = {
  status: OBJ({}), setEnabled: OBJ({ enabled: { type: 'boolean' } }, ['enabled']),
  createRun: OBJ({
    title: { type: 'string', minLength: 1, maxLength: 120 }, goal: { type: 'string', minLength: 1, maxLength: 4000 }, brainA: MODEL, brainB: MODEL, repairLimit: { type: 'integer', minimum: 0, maximum: 3 },
    acceptance: { type: 'array', maxItems: 6, items: OBJ({ path: { type: 'string', maxLength: 200 }, mustContain: { type: 'string', minLength: 1, maxLength: 120 } }, ['path', 'mustContain']) }
  }, ['title', 'goal']),
  approveRun: OBJ({ runId: RUN, decision: { enum: ['granted', 'denied'] } }, ['runId', 'decision']),
  startRun: OBJ({ runId: RUN }, ['runId']), cancelRun: OBJ({ runId: RUN }, ['runId']),
  runs: OBJ({}), run: OBJ({ runId: RUN }, ['runId']),
  events: OBJ({ runId: RUN, after: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 500 } }, ['runId']),
  artifact: OBJ({ artifactId: ART }, ['artifactId']), resources: OBJ({}), models: OBJ({}), probe: OBJ({}), checkProposal: OBJ({ artifactId: ART }, ['artifactId']),
  setHandoffEnabled: OBJ({ enabled: { type: 'boolean' } }, ['enabled']),
  handoffPrepare: OBJ({ artifactId: ART, commands: { type: 'array', maxItems: 4, items: COMMAND } }, ['artifactId']),
  handoffApprove: OBJ({ handoffId: HAND, decision: { enum: ['granted', 'denied'] } }, ['handoffId', 'decision']),
  handoffTake: OBJ({ handoffId: HAND }, ['handoffId']), handoffAssess: OBJ({ handoffId: HAND }, ['handoffId']), handoffCancel: OBJ({ handoffId: HAND }, ['handoffId']),
  handoffs: OBJ({}), handoff: OBJ({ handoffId: HAND }, ['handoffId'])
};
const OK = (required, properties) => ({ type: 'object', required: ['ok'].concat(required || []), properties: Object.assign({ ok: { const: true } }, properties || {}) });
const RES = {
  status: OK(['enabled', 'phase'], { enabled: { type: 'boolean' }, phase: S }), setEnabled: OK(['enabled']),
  createRun: OK(['runId', 'status'], { runId: S, status: S }), approveRun: OK(['decided', 'status'], { decided: { enum: ['granted', 'denied', 'declined'] }, status: S }),
  startRun: OK(['runId', 'status']), cancelRun: OK(['runId', 'status']), runs: OK(['runs'], { runs: { type: 'array' } }), run: OK(['run'], { run: { type: 'object' } }),
  events: OK(['events'], { events: { type: 'array' } }), artifact: OK(['artifact'], { artifact: { type: 'object' } }), resources: OK(['resources'], { resources: { type: 'object' } }),
  models: OK(['models'], { models: { type: 'array' } }), probe: OK(['server', 'models'], { server: { type: 'object' }, models: { type: 'array' } }),
  checkProposal: OK(['artifactId', 'workspaceOpen', 'clean', 'verdicts'], { artifactId: S, workspaceOpen: { type: 'boolean' }, clean: { type: 'boolean' }, verdicts: { type: 'array' } }),
  setHandoffEnabled: OK(['enabled']),
  handoffPrepare: OK(['handoffId', 'status', 'changes', 'commands', 'isolation'], { handoffId: S, status: S, changes: { type: 'array' }, commands: { type: 'array' }, isolation: { type: 'object' } }),
  handoffApprove: OK(['decided', 'status'], { decided: { enum: ['granted', 'denied', 'declined'] }, status: S }),
  handoffTake: OK(['handoffId', 'changes'], { handoffId: S, changes: { type: 'array' } }),
  handoffAssess: OK(['handoffId', 'application', 'tests', 'verified', 'label', 'labelCode'], { handoffId: S, application: S, tests: { type: 'object' }, verified: { type: 'boolean' }, label: S, labelCode: S }),
  handoffCancel: OK(['handoffId', 'status'], { handoffId: S, status: S }),
  handoffs: OK(['handoffs'], { handoffs: { type: 'array' } }), handoff: OK(['handoffId', 'status'], { handoffId: S, status: S })
};
const TABLE = [['dualbrain:status', 'status', true], ['dualbrain:setEnabled', 'setEnabled', true], ['dualbrain:createRun', 'createRun'], ['dualbrain:approveRun', 'approveRun'], ['dualbrain:startRun', 'startRun'], ['dualbrain:cancelRun', 'cancelRun'],
  ['dualbrain:runs', 'runs'], ['dualbrain:run', 'run'], ['dualbrain:events', 'events'], ['dualbrain:artifact', 'artifact'], ['dualbrain:resources', 'resources'], ['dualbrain:models', 'models'], ['dualbrain:probe', 'probe'], ['dualbrain:checkProposal', 'checkProposal'],
  ['dualbrain:setHandoffEnabled', 'setHandoffEnabled'], ['dualbrain:handoffPrepare', 'handoffPrepare'], ['dualbrain:handoffApprove', 'handoffApprove'], ['dualbrain:handoffTake', 'handoffTake'], ['dualbrain:handoffAssess', 'handoffAssess'],
  ['dualbrain:handoffCancel', 'handoffCancel'], ['dualbrain:handoffs', 'handoffs'], ['dualbrain:handoff', 'handoff']];
const CHANNELS = TABLE.map((t) => t[0]);
const ARGS = { status: () => [], setEnabled: (p) => [p.enabled], createRun: (p) => [p], approveRun: (p) => [p.runId, p.decision], startRun: (p) => [p.runId], cancelRun: (p) => [p.runId], runs: () => [], run: (p) => [p.runId], events: (p) => [p], artifact: (p) => [p.artifactId], resources: () => [], models: () => [], probe: () => [], checkProposal: (p) => [p.artifactId], setHandoffEnabled: (p) => [p.enabled], handoffPrepare: (p) => [p], handoffApprove: (p) => [p.handoffId, p.decision], handoffTake: (p) => [p.handoffId], handoffAssess: (p) => [p.handoffId], handoffCancel: (p) => [p.handoffId], handoffs: () => [], handoff: (p) => [p.handoffId] };
const PATHY = /^(path|artifact_rel|rel|rel_path|dir|folder|file|files|cwd)$/i;
const leaks = (v, d) => (d > 8 || v === null || typeof v !== 'object' ? false : Array.isArray(v) ? v.some((x) => leaks(x, d + 1)) : Object.keys(v).some((k) => PATHY.test(k) || leaks(v[k], d + 1)));

function makeHandler(name, controller, runsDisabled) {
  return async function (_event, payload) {
    const p = payload === undefined ? {} : payload;
    if (p === null || typeof p !== 'object' || Array.isArray(p)) return { ok: false, code: 'BAD_REQUEST', error: 'the request must be an object' };
    const errs = validate(REQ[name], p); if (errs.length) return { ok: false, code: 'BAD_REQUEST', error: clean(errs[0]) };
    if (!runsDisabled && !controller.enabled()) return { ok: false, code: 'DUAL_BRAIN_DISABLED', error: 'Dual-Brain mode is turned off' };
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

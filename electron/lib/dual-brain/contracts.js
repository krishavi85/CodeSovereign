'use strict';
/* Typed contracts between the orchestrator, the two brains and the verifier. Every object that crosses a boundary is validated against one of
 * these with additionalProperties:false: a brain cannot smuggle in a verdict, a permission, a path outside the workspace or a tool request. */
const { validate } = require('../modelstudio/schema');

const SAFE_SEGMENT = /^[A-Za-z0-9_@][A-Za-z0-9_.@-]*$/;
const FORBIDDEN_SEGMENTS = new Set(['.git', 'node_modules', '.ssh', '.aws', '.gnupg']);
// relative, forward slashes, no traversal, no drive letters / UNC / absolute, no dot-files that hold credentials
function safePath(p) {
  if (typeof p !== 'string' || !p || p.length > 200) return false;
  if (/[\\:\0*?"<>|]/.test(p) || p.startsWith('/') || p.endsWith('/')) return false;
  const segs = p.split('/');
  return segs.every((s) => SAFE_SEGMENT.test(s) && s !== '.' && s !== '..' && !FORBIDDEN_SEGMENTS.has(s.toLowerCase()) && !/^\.?env(\..*)?$/i.test(s) && !/\.(pem|key|pfx|p12)$/i.test(s) && !/^id_(rsa|ed25519|ecdsa)/i.test(s));
}

const S = { type: 'string' };
const PATH = { type: 'string', maxLength: 200 };
const ACCEPT = { type: 'array', maxItems: 6, items: { type: 'object', additionalProperties: false, required: ['path', 'mustContain'], properties: { path: PATH, mustContain: { type: 'string', minLength: 1, maxLength: 120 } } } };
const REF = { type: 'object', additionalProperties: false, required: ['artifactId', 'sha256'], properties: { artifactId: { type: 'string', pattern: '^dart_[0-9a-f]{16}$' }, sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' } } };

const SCHEMAS = {
  taskContract: { type: 'object', additionalProperties: false, required: ['schemaVersion', 'runId', 'taskId', 'owner', 'kind', 'goal', 'acceptance', 'feedback', 'planRef'],
    properties: { schemaVersion: { const: 1 }, runId: S, taskId: S, owner: { enum: ['brain_a', 'brain_b'] }, kind: { enum: ['plan', 'implement', 'repair'] }, goal: { type: 'string', maxLength: 4000 }, acceptance: ACCEPT, feedback: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 200 } }, planRef: { anyOf: [REF, { type: 'null' }] } } },
  plan: { type: 'object', additionalProperties: false, required: ['schemaVersion', 'summary', 'steps'],
    properties: { schemaVersion: { const: 1 }, summary: { type: 'string', maxLength: 400 }, steps: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', additionalProperties: false, required: ['id', 'title', 'type'], properties: { id: { type: 'string', pattern: '^s[1-9]$' }, title: { type: 'string', minLength: 1, maxLength: 120 }, type: { enum: ['analyze', 'design', 'implement', 'test'] } } } } } },
  patchProposal: { type: 'object', additionalProperties: false, required: ['schemaVersion', 'summary', 'files'],
    properties: { schemaVersion: { const: 1 }, summary: { type: 'string', maxLength: 400 }, files: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'object', additionalProperties: false, required: ['path', 'op', 'content'], properties: { path: PATH, op: { enum: ['create', 'replace'] }, content: { type: 'string', maxLength: 20000 } } } } } },
  // a handoff names an artifact and its hash and NOTHING ELSE: it can never carry a permission, a path or a tool
  handoff: { type: 'object', additionalProperties: false, required: ['schemaVersion', 'from', 'to', 'artifactId', 'sha256'],
    properties: { schemaVersion: { const: 1 }, from: { enum: ['brain_a', 'brain_b', 'orchestrator'] }, to: { enum: ['brain_a', 'brain_b', 'verifier'] }, artifactId: REF.properties.artifactId, sha256: REF.properties.sha256 } }
};

function check(name, value) {
  const errs = validate(SCHEMAS[name], value);
  if (!errs.length && name === 'patchProposal') { const bad = value.files.find((f) => !safePath(f.path)); if (bad) errs.push('files: unsafe path'); const seen = new Set(); for (const f of value.files) { if (seen.has(f.path)) errs.push('files: duplicate path'); seen.add(f.path); } }
  if (!errs.length && name === 'taskContract') { const bad = value.acceptance.find((a) => !safePath(a.path)); if (bad) errs.push('acceptance: unsafe path'); }
  if (!errs.length && name === 'plan') { const ids = value.steps.map((s) => s.id); if (new Set(ids).size !== ids.length) errs.push('steps: duplicate ids'); }
  return errs;
}

module.exports = { SCHEMAS, check, safePath };

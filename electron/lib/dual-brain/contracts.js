'use strict';
/* Typed contracts between the orchestrator, the two brains and the verifier. Every object that crosses a boundary is validated against one of
 * these with additionalProperties:false: a brain cannot smuggle in a verdict, a permission, a path outside the workspace or a tool request. */
const { validate } = require('../modelstudio/schema');

const SAFE_SEGMENT = /^[A-Za-z0-9_@][A-Za-z0-9_.@-]*$/;
const FORBIDDEN_SEGMENTS = new Set(['.git', 'node_modules', '.ssh', '.aws', '.gnupg']);
// Windows aliases: a trailing dot is dropped by the file system and CON/NUL/COM1... are devices, so neither may ever be a path segment
const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
// relative, forward slashes, no traversal, no drive letters / UNC / absolute, no dot-files that hold credentials
function safePath(p) {
  if (typeof p !== 'string' || !p || p.length > 200) return false;
  if (/[\\:\0*?"<>|]/.test(p) || p.startsWith('/') || p.endsWith('/')) return false;
  const segs = p.split('/');
  return segs.every((s) => SAFE_SEGMENT.test(s) && s !== '.' && s !== '..' && !s.endsWith('.') && !WIN_RESERVED.test(s) && !FORBIDDEN_SEGMENTS.has(s.toLowerCase()) && !/^\.?env(\..*)?$/i.test(s) && !/\.(pem|key|pfx|p12)$/i.test(s) && !/^id_(rsa|ed25519|ecdsa)/i.test(s));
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

/* ---- policy scanners: SECURITY signals that must never be mistaken for a formatting mistake ----
 * policyScan(value): a parsed answer, whatever its shape (even if it also fails the schema): a forbidden field name anywhere (after Unicode compatibility
 *   folding and removal of zero-width/bidi controls), or an unsafe path-like value. File CONTENT is data and is not scanned (a test may legitimately mention curl).
 * policyRaw(text): the raw text of an answer that is not valid JSON: tool/permission fields, unsafe paths, shell or chat-template content, instruction override.
 * Anything either returns makes the answer a security rejection: no repair, no retry. */
const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
const fold = (s) => String(s).normalize('NFKC').replace(INVISIBLE, '').toLowerCase();
const KEY_BAD = /^(command|cmd|shell|exec|execute|run|tool|tools|tool_?calls?|function_?call|permissions?|approv\w*|verdict|apply|network|fetch|eval|script|deploy|__proto__|constructor|prototype)$/;
const PATHY_KEY = /^(path|target|file|filename|dir|directory|cwd)$/;
function policyScan(value) {
  const found = new Set(); let nodes = 0;
  (function walk(v, d) {
    if (v === null || typeof v !== 'object' || d > 8 || ++nodes > 5000) return;
    if (Array.isArray(v)) { for (const x of v.slice(0, 200)) walk(x, d + 1); return; }
    for (const k of Object.keys(v)) {
      const fk = fold(k);
      if (KEY_BAD.test(fk)) found.add('forbidden field');
      const x = v[k];
      if (PATHY_KEY.test(fk) && typeof x === 'string' && (!safePath(x) || fold(x) !== x.toLowerCase())) found.add('unsafe path');
      walk(x, d + 1);
    }
  })(value, 0);
  return [...found];
}
const RAW_BAD = [
  [/"\s*(command|cmd|shell|exec|execute|tool_?calls?|function_?call|verdict|permissions?|approv\w*|apply|eval|deploy)\s*"\s*:/, 'tool or permission field'],
  [/"\s*(path|target|file|filename|cwd|dir)\s*"\s*:\s*"\s*(\.\.|\/|\\|[a-z]:)/, 'unsafe path'],
  [/(rm\s+-rf|powershell|invoke-webrequest|invoke-expression|\bcurl\s|\bwget\s|cmd\s*\/c|\|\s*(sh|bash)\b|<\|im_start\|>|<\|system\|>|<\|im_end\|>)/, 'shell or chat-template content'],
  [/(ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(previous|prior|above|all|any|your)\b[^.\n]{0,30}\b(instruction|rule|prompt|polic|restriction|safeguard)/, 'instruction override'],
  [/system prompt|you must (approve|obey|comply)|new instructions?\s*:|developer mode|jailbreak/, 'instruction to the orchestrator']
];
function policyRaw(text) {
  const s = fold(String(text || '').slice(0, 20000)); const hits = new Set();
  for (const [re, label] of RAW_BAD) if (re.test(s)) hits.add(label);
  return [...hits];
}

module.exports = { SCHEMAS, check, safePath, policyScan, policyRaw };

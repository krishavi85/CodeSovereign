'use strict';
/* Validation of the one file taken back from Kaggle. It is untrusted data: only results.json is read, it must be a plain file of bounded
 * size, match the schema and belong to this job. A pass proves shape and origin match; it does not prove the answers are correct. */
const fs = require('fs');
const path = require('path');
const { validate } = require('../modelstudio/schema');
const { LIMITS } = require('./constants');

const S = (max) => ({ type: 'string', maxLength: max });
const OBJ = (properties) => ({ type: 'object', additionalProperties: false, properties, required: Object.keys(properties) });
const ANSWER = OBJ({ index: { type: 'integer', minimum: 0, maximum: LIMITS.maxPrompts - 1 }, text: S(LIMITS.maxAnswerChars), outputTokens: { type: 'integer', minimum: 0 }, seconds: { type: 'number', minimum: 0 }, cutOff: { type: 'boolean' } });
const SCHEMA = OBJ({
  schema: { const: 1 }, jobId: S(40), inputSha256: S(64), status: { enum: ['ok', 'partial', 'failed'] }, error: S(300), model: S(80), digest: S(12), ollamaVersion: S(40),
  gpus: { type: 'array', maxItems: 8, items: S(120) }, timings: { type: 'object', additionalProperties: { type: 'number' } },
  answers: { type: 'array', maxItems: LIMITS.maxPrompts, items: ANSWER }
});

const no = (code, extra) => Object.assign({ ok: false, partial: false, code }, extra || {});

function readResults(dir, expect) {
  const file = path.join(dir, 'results.json');
  let st;
  try { st = fs.lstatSync(file); } catch (_) { return no('MISSING_RESULTS'); }
  if (!st.isFile()) return no('NOT_A_FILE');                       // lstat: a link is not a plain file
  if (st.size > LIMITS.maxResultBytes) return no('TOO_LARGE');
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return no('BAD_JSON'); }
  if (validate(SCHEMA, data).length) return no('BAD_SCHEMA');
  const seen = new Set(data.answers.map((a) => a.index));
  if (seen.size !== data.answers.length || data.answers.some((a) => a.index >= expect.promptCount)) return no('BAD_SCHEMA');
  if (data.jobId !== expect.jobId || data.inputSha256 !== expect.inputSha256) return no('MISMATCH');
  if (data.status === 'failed') return no('REMOTE_FAILED', { results: data });   // it may have failed before a model digest was known
  if (data.digest !== expect.digest) return no('MISMATCH');
  if (data.status !== 'ok' || data.answers.length !== expect.promptCount) return no('PARTIAL', { partial: true, results: data });
  return { ok: true, partial: false, results: data };
}

module.exports = { readResults };

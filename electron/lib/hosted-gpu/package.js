'use strict';
/* Turns a user-picked prompts file into the exact bytes that would be uploaded. Pure: no file or network access. Prompt text only ever
 * travels as one base64 literal, never as code. The secret check catches known key shapes only; it is not a guarantee. */
const crypto = require('crypto');
const { redact } = require('../builder-bridge');
const C = require('./constants');

const err = (code, msg) => { const e = new Error(msg); e.code = code; return e; };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const PLACEHOLDER = '__PAYLOAD_B64__';

function parsePrompts(buf) {
  if (!Buffer.isBuffer(buf)) throw err('BAD_PROMPTS', 'the prompts file could not be read');
  if (buf.length > C.LIMITS.maxTotalBytes * 7) throw err('TOO_LARGE', 'the prompts file is too large');   // JSON escapes can inflate a file up to six-fold
  let list;
  try { list = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf)); }        // the decoder drops a BOM
  catch (_) { throw err('BAD_PROMPTS', 'the file is not UTF-8 JSON'); }
  if (!Array.isArray(list) || !list.length) throw err('BAD_PROMPTS', 'the file must be a JSON list of text prompts, with at least one');
  if (list.length > C.LIMITS.maxPrompts) throw err('TOO_LARGE', 'more than ' + C.LIMITS.maxPrompts + ' prompts');
  let total = 0;
  list.forEach((p, i) => {
    const n = 'prompt ' + (i + 1);
    if (typeof p !== 'string' || !p.trim()) throw err('BAD_PROMPTS', n + ' is not a non-empty text');
    if (p.length > C.LIMITS.maxPromptChars) throw err('TOO_LARGE', n + ' is longer than ' + C.LIMITS.maxPromptChars + ' characters');
    total += Buffer.byteLength(p, 'utf8');
    if (total > C.LIMITS.maxTotalBytes) throw err('TOO_LARGE', 'the prompts are larger than ' + C.LIMITS.maxTotalBytes / 1024 + ' KB in total');
    if (redact(p) !== p) throw err('SECRET_IN_PROMPT', n + ' looks like it contains a key or password; nothing was prepared');
  });
  return list;
}

function buildPayload({ jobId, prompts, model, maxOutputTokens, minutes }) {
  const m = C.MODELS[model];
  if (!m) throw err('BAD_MODEL', 'unknown model');
  const body = {
    schema: 1, jobId, model, digest: m.digest, think: m.think,
    options: Object.assign({}, C.OPTIONS, { num_predict: maxOutputTokens }),
    ollamaVersion: C.OLLAMA_VERSION,
    budgetSeconds: minutes * 60 - 120,                 // the runner stops early enough to write its results before Kaggle's time cap
    prompts
  };
  const bytes = Buffer.from(JSON.stringify(body), 'utf8');
  return { bytes, sha256: sha(bytes) };
}

function buildPackage({ template, payload, owner, jobId }) {
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(String(owner))) throw err('BAD_OWNER', 'the Kaggle account name is not usable');
  const id = /^gjob_([0-9a-f]{8})[0-9a-f]{8}$/.exec(String(jobId));
  if (!id) throw err('NO_SUCH_JOB', 'bad job id');
  const parts = String(template).split(PLACEHOLDER);
  if (parts.length !== 2) throw err('BAD_TEMPLATE', 'the runner template is damaged');
  const slug = 'codesovereign-job-' + id[1];
  const script = parts[0] + payload.bytes.toString('base64') + parts[1];
  const metadata = JSON.stringify({
    id: owner + '/' + slug, title: slug, code_file: 'runner.py', language: 'python', kernel_type: 'script',
    is_private: 'true', enable_gpu: 'true', enable_internet: 'true', machine_shape: 'NvidiaTeslaT4',
    dataset_sources: [], competition_sources: [], kernel_sources: [], model_sources: []
  }, null, 2);
  return { slug, script, metadata, scriptSha256: sha(Buffer.from(script, 'utf8')), metadataSha256: sha(Buffer.from(metadata, 'utf8')) };
}

module.exports = { parsePrompts, buildPayload, buildPackage, PLACEHOLDER };

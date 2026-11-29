'use strict';
const { parsePrompts, buildPayload, buildPackage } = require('../electron/lib/hosted-gpu/package');

const code = (fn) => { try { fn(); return 'NONE'; } catch (e) { return e.code || e.message; } };
const msg = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
const buf = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v), 'utf8');

module.exports = async (t) => {
  t.deepEqual('hosted-gpu prompts: BOM and non-ASCII work', parsePrompts(buf('﻿["héllo 漢"]')), ['héllo 漢']);
  for (const [label, v] of [['an object', {}], ['an empty array', []], ['a number entry', [1]], ['a blank entry', ['  ']], ['broken JSON', '[']]) {
    t.equal('hosted-gpu prompts: ' + label + ' is refused', code(() => parsePrompts(buf(v))), 'BAD_PROMPTS');
  }
  t.match('hosted-gpu prompts: the bad entry is named', msg(() => parsePrompts(buf(['ok', 7]))), /prompt 2/);
  t.equal('hosted-gpu prompts: invalid UTF-8 is refused', code(() => parsePrompts(Buffer.from([0x5b, 0x22, 0xff, 0x22, 0x5d]))), 'BAD_PROMPTS');
  t.equal('hosted-gpu prompts: 200 prompts are accepted', parsePrompts(buf(Array(200).fill('a'))).length, 200);
  t.equal('hosted-gpu prompts: 201 prompts are too many', code(() => parsePrompts(buf(Array(201).fill('a')))), 'TOO_LARGE');
  t.equal('hosted-gpu prompts: 8001 characters are too many', code(() => parsePrompts(buf(['x'.repeat(8001)]))), 'TOO_LARGE');
  t.equal('hosted-gpu prompts: more than 200 KB in total is too much', code(() => parsePrompts(buf(Array(30).fill('x y '.repeat(2000))))), 'TOO_LARGE');
  const secret = ['fine', 'key sk-' + 'a'.repeat(40)];
  t.equal('hosted-gpu prompts: a secret-shaped prompt refuses the whole job', code(() => parsePrompts(buf(secret))), 'SECRET_IN_PROMPT');
  t.match('hosted-gpu prompts: the secret refusal gives the number', msg(() => parsePrompts(buf(secret))), /prompt 2/);
  t.doesNotMatch('hosted-gpu prompts: the secret refusal never repeats the secret', msg(() => parsePrompts(buf(secret))), /sk-/);

  const hostile = '"""\nimport os\n__PAYLOAD_B64__';
  const jobId = 'gjob_0123456789abcdef';
  const payload = buildPayload({ jobId, prompts: [hostile, 'héllo'], model: 'qwen3.5:9b', maxOutputTokens: 256, minutes: 30 });
  const body = JSON.parse(payload.bytes.toString('utf8'));
  t.deepEqual('hosted-gpu payload: fields', [body.schema, body.jobId, body.model, body.digest, body.think, body.budgetSeconds, body.ollamaVersion], [1, jobId, 'qwen3.5:9b', '56671c2ab938', false, 1680, '0.40.18']);
  t.deepEqual('hosted-gpu payload: generation options', body.options, { temperature: 0, seed: 7, num_ctx: 8192, num_predict: 256 });
  t.match('hosted-gpu payload: hash', payload.sha256, /^[0-9a-f]{64}$/);

  const template = 'X = 1\nPAYLOAD_B64 = "__PAYLOAD_B64__"\n';
  const pkg = buildPackage({ template, payload, owner: 'some_one', jobId });
  t.equal('hosted-gpu package: slug', pkg.slug, 'codesovereign-job-01234567');
  t.ok('hosted-gpu package: prompt text is never code', !pkg.script.includes('import os'));
  const literal = /PAYLOAD_B64 = "([A-Za-z0-9+/=]*)"/.exec(pkg.script);
  t.ok('hosted-gpu package: the payload is one base64 literal', !!literal && Buffer.from(literal[1], 'base64').equals(payload.bytes));
  t.deepEqual('hosted-gpu package: metadata', JSON.parse(pkg.metadata), {
    id: 'some_one/codesovereign-job-01234567', title: 'codesovereign-job-01234567', code_file: 'runner.py', language: 'python', kernel_type: 'script',
    is_private: 'true', enable_gpu: 'true', enable_internet: 'true', machine_shape: 'NvidiaTeslaT4', dataset_sources: [], competition_sources: [], kernel_sources: [], model_sources: []
  });
  t.ok('hosted-gpu package: both hashes', /^[0-9a-f]{64}$/.test(pkg.scriptSha256) && /^[0-9a-f]{64}$/.test(pkg.metadataSha256));
  t.equal('hosted-gpu package: a bad account name is refused', code(() => buildPackage({ template, payload, owner: 'a/b', jobId })), 'BAD_OWNER');
  t.equal('hosted-gpu package: a template needs exactly one placeholder', code(() => buildPackage({ template: template + template, payload, owner: 'x', jobId })), 'BAD_TEMPLATE');
};

'use strict';
/* "Run on this PC": the same prompts and settings against the local Ollama server, through Dual-Brain's loopback-only client and under
 * the shared compute lease. Nothing is downloaded or substituted: a missing or different model, or too little memory, is the answer. */
const { LIMITS, MODELS } = require('./constants');

const err = (code, msg) => { const e = new Error(msg); e.code = code; return e; };

async function runLocal({ ollama, leases, job, payload, signal, onAnswer, waitMs }) {
  const results = { schema: 1, jobId: job.jobId, inputSha256: job.inputSha256, status: 'failed', error: '', model: payload.model, digest: '', ollamaVersion: '', gpus: [], timings: {}, answers: [] };
  const stop = () => { if (signal && signal.aborted) throw err('CANCELLED', 'cancelled'); };
  const chat = (content, options) => ollama.chat({ model: payload.model, messages: [{ role: 'user', content }], options, think: payload.think, keepAlive: '10m' }, { signal, timeoutMs: 20 * 60 * 1000 });

  let lease = null;
  try {
    const found = (await ollama.tags()).find((m) => m.name === payload.model);
    if (!found) throw err('MODEL_NOT_INSTALLED', payload.model + ' is not installed in the local model server (nothing was downloaded)');
    results.digest = String(found.digest).slice(0, 12);
    if (results.digest !== payload.digest) throw err('MISMATCH', 'the installed model is not the expected version');
    if (typeof ollama.version === 'function') results.ollamaVersion = String(await ollama.version() || '').slice(0, 40);
    stop();
    lease = await leases.acquire({ kind: 'inference', ownerId: job.jobId, modelKey: payload.model, estMb: MODELS[payload.model].estMb, waitMs: waitMs || 0 });
    try {
      const began = Date.now();
      stop();
      await chat('Reply with the word OK.', Object.assign({}, payload.options, { num_predict: 8 }));   // warm-up, not part of the results
      results.timings.load = Math.round((Date.now() - began) / 100) / 10;
      for (let index = 0; index < payload.prompts.length; index++) {
        stop();
        const r = await chat(payload.prompts[index], payload.options);
        results.answers.push({ index, text: String(r.content || '').slice(0, LIMITS.maxAnswerChars), outputTokens: r.evalCount || 0, seconds: Math.round((r.totalMs || 0) / 10) / 100, cutOff: (r.evalCount || 0) >= payload.options.num_predict });
        if (onAnswer) onAnswer(results.answers.length);
      }
      results.status = 'ok';
      return results;
    } finally {
      try { await ollama.unload(payload.model); } catch (_) { /* the lease is released either way */ }
      leases.release(lease.leaseId);
    }
  } catch (e) {
    results.status = results.answers.length ? 'partial' : 'failed';
    e.results = results;
    throw e;
  }
}

module.exports = { runLocal };

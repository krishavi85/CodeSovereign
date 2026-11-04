'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* Turns an M2.1 evaluation evidence file into registry evidence. Only rows that actually measured the capability count:
 *   nativeToolCalls  tool scenarios (simple, sequential, reasoning): a trial passes when the run made at least one NATIVE call
 *   textRecovery     the same scenarios in text-fallback mode: passes when a call was recovered from text and the trial passed
 *   reasoning        the sum-of-numbers scenario answered correctly
 *   cancellation     the cancel scenario
 * Imported evidence carries the source file and its SHA-256, and re-importing the same file adds nothing. */
const TOOL_SECTIONS = ['simple', 'sequential', 'reasoning'];

function importM21(registry, file) {
  const raw = fs.readFileSync(file);
  const ev = JSON.parse(raw.toString('utf8'));
  const fileSha = crypto.createHash('sha256').update(raw).digest('hex');
  const m = ev.environment && ev.environment.model;
  if (!m || !m.digest || !ev.environment.ollamaVersion) throw new Error('evidence file has no model digest / Ollama version: ' + file);
  const identity = { provider: 'ollama', model: m.name, digest: m.digest, runtimeVersion: ev.environment.ollamaVersion, numCtx: ev.numCtx, family: m.family, parameterSize: m.parameterSize, quantization: m.quantization, modelContext: m.modelContext, advertised: m.capabilities };
  const rows = ev.trials || [];
  const rel = path.relative(process.cwd(), file).split(path.sep).join('/');
  const base = { source: rel, sourceSha256: fileSha, sourceDigest: ev.sourceDigest && ev.sourceDigest.sha256, imported: true, runtimeVersion: ev.environment.ollamaVersion };
  const out = [];
  const add = (cap, method, trials, passes, detail) => { if (!trials) return; registry.addEvidence(identity, cap, Object.assign({ id: cap + ':' + fileSha.slice(0, 16) + ':' + method, method, trials, passes, detail }, base)); out.push({ cap, trials, passes }); };
  const tools = rows.filter((r) => TOOL_SECTIONS.indexOf(r.section) >= 0 && r.agent);
  if (ev.toolCallMode === 'native') {
    add('nativeToolCalls', 'm21:' + ev.toolCallMode + ' tool scenarios', tools.length, tools.filter((r) => (r.native || 0) > 0 && r.errorCode !== 'TOOL_CALL_NOT_NATIVE').length, { agents: 'claw+mind', trialsPerScenario: ev.trialsPerScenario });
  } else if (ev.toolCallMode === 'text-fallback') {
    add('textRecovery', 'm21:text-fallback tool scenarios', tools.length, tools.filter((r) => (r.recovered || 0) > 0 && r.pass).length, { agents: 'claw+mind', trialsPerScenario: ev.trialsPerScenario });
  }
  const reas = rows.filter((r) => r.name === 'sum_numbers_from_file' && !r.errorCode);
  add('reasoning', 'm21:sum numbers read from a file (' + ev.toolCallMode + ')', reas.length, reas.filter((r) => r.pass).length, { note: 'arithmetic after a tool result' });
  const can = rows.filter((r) => r.name === 'cancel_long_generation');
  add('cancellation', 'm21:cancel during generation (' + ev.toolCallMode + ')', can.length, can.filter((r) => r.pass).length, {});
  return { identity, imported: out };
}

module.exports = { importM21 };

'use strict';
/* Turning accepted files into dataset examples, token-length checks and quality scoring.
 *
 * TOKEN LENGTH IS AN ESTIMATE. The real tokenizer of the base model is not available offline in this build, so lengths are
 * estimated at 3.0 characters per token (deliberately pessimistic for code). The manifest records tokenizer.exact = false;
 * the training PR must re-check lengths with the real tokenizer before any job starts. */
const crypto = require('crypto');
const { REDACTION_VERSION } = require('../constants');

const CHARS_PER_TOKEN = 3.0;
const estimateTokens = (s) => Math.ceil(String(s).length / CHARS_PER_TOKEN);
const SYSTEM_PROMPT = 'You are a careful coding assistant. Reply with code only unless asked otherwise.';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function canonicalJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonicalJson(v[k])).join(',') + '}';
}
// The hash covers the CONTENT a model would learn from, not ids, splits, timestamps or the file name: for a code file it is the
// whole file text (prompt part + target), so the same file at two paths, or cut at two places, has the same hash and is an exact duplicate.
// For a chat record it is the canonical messages + target.
const FENCE = /```[A-Za-z0-9+#.-]*\n([\s\S]*?)```$/;
function contentHashOf(taskType, messages, target) {
  if (taskType === 'code_completion') {
    const u = messages && messages[1] && typeof messages[1].content === 'string' ? messages[1].content : '';
    const m = FENCE.exec(u);
    if (m) return sha('code_completion\n' + m[1] + target.content);
  }
  return sha(canonicalJson({ task_type: taskType, messages, target }));
}

// A code file becomes ONE deterministic "complete the rest of this file" example: the first part (cut at a line boundary between
// 35% and 65% of the file, chosen from the content hash) is the prompt, the rest is the target. No model writes anything.
function codeCompletion(file, text) {
  const lines = text.split('\n'); if (lines[lines.length - 1] === '') lines.pop();
  if (lines.length < 8) return null;
  const frac = 0.35 + (parseInt(sha(file.rel + '\n' + text).slice(0, 8), 16) / 0xFFFFFFFF) * 0.30;
  const cut = Math.max(3, Math.min(lines.length - 3, Math.round(lines.length * frac)));
  const head = lines.slice(0, cut).join('\n') + '\n', tail = lines.slice(cut).join('\n') + '\n';
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: 'File: ' + file.rel + '\nLanguage: ' + file.language + '\n\nComplete the rest of this file.\n\n```' + file.language + '\n' + head + '```' }
  ];
  return { task_type: 'code_completion', messages, target: { role: 'assistant', kind: 'completion', content: tail } };
}

// a chat record from a .jsonl file: messages [..., assistant] with valid roles
function chatRecord(obj) {
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.messages)) return { error: 'bad_chat_record' };
  const m = obj.messages;
  if (m.length < 2 || m.length > 64) return { error: 'bad_chat_record' };
  for (const x of m) if (!x || typeof x !== 'object' || !['system', 'user', 'assistant'].includes(x.role) || typeof x.content !== 'string') return { error: 'bad_chat_record' };
  const last = m[m.length - 1];
  if (last.role !== 'assistant' || !last.content.trim()) return { error: 'no_assistant_target' };
  if (!m.slice(0, -1).some((x) => x.role === 'user')) return { error: 'no_user_turn' };
  return { task_type: 'chat_sft', messages: m.slice(0, -1).map((x) => ({ role: x.role, content: x.content })), target: { role: 'assistant', kind: 'chat_reply', content: last.content } };
}

// 0..1, a heuristic: sensible size, readable line lengths, not mostly symbols, syntax verified, few redactions
function qualityScore(example, extra) {
  const tgt = example.target.content;
  const toks = extra.tokens;
  let size = 1; if (toks < 64) size = toks / 64; else if (toks > 2500) size = Math.max(0.3, 2500 / toks);
  const lines = tgt.split('\n'); const avg = tgt.length / Math.max(1, lines.length); const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
  let shape = avg <= 80 ? 1 : Math.max(0.4, 80 / avg); if (longest > 400) shape *= 0.7;
  const alpha = (tgt.match(/[A-Za-z]/g) || []).length / Math.max(1, tgt.length); const ratio = alpha >= 0.35 ? 1 : Math.max(0.2, alpha / 0.35);
  const syntax = extra.syntax === 'syntax_ok' ? 1 : 0.75;
  const redactPenalty = Math.min(0.3, 0.1 * extra.redactions);
  const q = (0.3 * size + 0.25 * shape + 0.2 * ratio + 0.25 * syntax) - redactPenalty;
  return Math.round(Math.max(0, Math.min(1, q)) * 10000) / 10000;
}

module.exports = { CHARS_PER_TOKEN, estimateTokens, contentHashOf, canonicalJson, codeCompletion, chatRecord, qualityScore, REDACTION_VERSION, sha };

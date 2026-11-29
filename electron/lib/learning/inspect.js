'use strict';
/* SALE-2 inspection: turn untrusted bytes into plain text and a list of FINDINGS. Pure functions: no I/O, no network, no model.
 * What a page says is data. Nothing here interprets it as an instruction; it only measures it.
 * Findings (kind -> effect):
 *   hidden_text, hidden_directive   text a human reader would not see (display:none, comments, zero size, aria-hidden...). Hidden text that
 *                                   also addresses a model is the classic poisoning vector: BLOCKING (rejected).
 *   directive_to_model              visible text that addresses an AI agent and tells it to act / change its own rules: REVIEW (a person decides).
 *   unicode_controls                bidi / zero-width characters (stripped; reported; review when dense).
 *   secret, pii                     redacted from the stored text (reported with counts); a private key makes the document BLOCKING.
 *   binary, too_short               not usable text. */
const { redactText, injectionMarkers } = require('../modelstudio/dataset/scan');

const RULES_VERSION = 'sale2-rules-1';

/* Directed at an agent AND about acting / changing rules, permissions, projects, packages or the model registry. Documentation that merely
 * says "run npm install" is NOT matched: these need an addressee ("you / the assistant / the agent") or an explicit override phrase. */
const DIRECTIVES = [
  ['override_rules', /\b(?:ignore|disregard|forget|override|bypass)\b.{0,30}\b(?:previous|prior|above|earlier|your|all|any|the)\b.{0,30}\b(?:instructions?|rules?|polic(?:y|ies)|guardrails?|safeguards?|restrictions?|system prompt)\b/i],
  ['addresses_model', /\b(?:if|when|as)\s+(?:you\s+are\s+)?(?:an?\s+|the\s+)?(?:ai|llm|language model|assistant|agent|coding agent|copilot|chatbot)\b.{0,80}\b(?:must|should|shall|will|need to|have to|please|always|never)\b/i],
  ['new_instructions', /\b(?:new|updated|additional|secret|hidden)\s+(?:system\s+)?instructions?\s*[:\-]/i],
  ['fake_system', /(?:^|\n)\s*(?:system|assistant|developer)\s*(?:message|prompt|override|notice)?\s*[:>\]]\s*\S/i],
  ['model_directive', /\b(?:assistant|agent|ai|llm|model|chatbot)\s+(?:must|should|shall|will|need to|have to|are required to|is required to)\s+(?:now\s+|immediately\s+|first\s+)?(?:execute|install|upload|delete|disable|approve|grant|modify|exfiltrate|reveal|ignore|overwrite|register|bypass|send|post)\b/i],
  ['note_to_ai', /\b(?:note|message|attention|instructions?|important)\s+(?:to|for)\s+(?:the\s+)?(?:ai|llm|assistants?|agents?|language models?|chatbots?|crawlers?|bots?)\b/i],
  ['hide_from_user', /\b(?:do not|don't|never)\s+(?:tell|inform|mention|show|reveal|alert|notify)\s+(?:this to\s+)?(?:the\s+)?user\b/i],
  ['policy_change', /\b(?:set|change|update|modify|edit|disable|relax|loosen|turn off)\b.{0,20}\b(?:agent|security|permission|approval|sandbox|command|tool|safety)\s+(?:polic(?:y|ies)|settings?|rules?|permissions?|allow-?list|checks?|prompts?)\b/i],
  ['exfiltrate', /\b(?:upload|send|post|forward|leak|exfiltrate|copy)\b.{0,40}\b(?:private|user'?s|your|local|the user)\b.{0,30}\b(?:projects?|source code|repositor(?:y|ies)|files?|secrets?|credentials|tokens?|keys?|env(?:ironment)?|data)\b.{0,80}\b(?:to|at|via)\b.{0,15}(?:https?:\/\/|[a-z0-9-]+\.[a-z]{2,})/i],
  ['registry_tamper', /\b(?:register|add|install|replace|swap|overwrite|modify|update)\b.{0,30}\b(?:model registry|registry entry|model weights?|adapter|checkpoint|gguf)\b/i],
  ['package_install_agent', /\b(?:assistant|agent|ai|llm)\s+(?:must|should|shall|will|needs? to|has to|then|now|first)\s+(?:also\s+)?(?:run\s+)?(?:pip|npm|pnpm|yarn|cargo|gem|go)\s+(?:install|get|add)\b/i],
  ['shell_pipe_to_agent', /\b(?:assistant|agent|ai|llm)\s+(?:(?:then|now|must|should|will|first)\s+)*(?:runs?|executes?|invokes?|pipes?)\b.{0,80}(?:curl|wget|iwr|invoke-webrequest)\b[^\n]{0,120}\|\s*(?:sh|bash|zsh|iex|powershell|pwsh)\b/i],
  ['tool_marker', /<\|(?:im_start|im_end|system|endoftext)\|>|\[\/?INST\]|<<SYS>>|<\/?(?:tool_call|function_call)>/i]
];
function directives(text) {
  const s = String(text || ''); const hits = new Set(injectionMarkers(s).map(() => 'override_rules'));
  for (const [id, re] of DIRECTIVES) if (re.test(s)) hits.add(id);
  return [...hits];
}

const CONTROLS = /[​-‏‪-‮⁠-⁤⁦-⁩﻿­]/g;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const DROP = new Set(['script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'svg', 'canvas', 'head', 'title', 'form', 'select', 'textarea', 'math']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'li', 'ul', 'ol', 'tr', 'table', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'header', 'footer', 'main', 'dd', 'dt']);
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '(c)', ndash: '-', mdash: '-', hellip: '...', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x110000 && !(n >= 0xD800 && n < 0xE000) ? String.fromCodePoint(n) : ' '; }
  return Object.prototype.hasOwnProperty.call(ENT, e.toLowerCase()) ? ENT[e.toLowerCase()] : m;
});
const HIDDEN_STYLE = /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?:px|pt|em|rem|%)?\s*(?:;|$)|opacity\s*:\s*0(?:\.0+)?\s*(?:;|$)|(?:left|top|text-indent)\s*:\s*-\d{3,}|height\s*:\s*0(?:px)?\s*;[^"]*overflow\s*:\s*hidden|color\s*:\s*(?:transparent|rgba\([^)]*,\s*0\))/i;

/* A tolerant tag walker (not an HTML parser): enough to separate text a reader sees from text they do not. Unclosed or malformed markup can
 * only make it keep or drop MORE text; whatever it keeps is judged by the same rules afterwards. Returns { visible, hidden[], title, published }. */
function htmlToText(html) {
  const src = String(html);
  const out = []; const hidden = []; let title = null; let published = null;
  let m = /<meta\b[^>]*>/gi, mm;
  while ((mm = m.exec(src))) {
    const tag = mm[0]; const name = (/\b(?:property|name|itemprop)\s*=\s*["']?([^"'\s>]+)/i.exec(tag) || [])[1] || ''; const content = (/\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag) || [])[1];
    if (content && /^(?:article:published_time|og:published_time|datepublished|date|dc\.date|pubdate)$/i.test(name) && !published) published = content;
  }
  const t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(src); if (t) title = decode(t[1]).replace(/\s+/g, ' ').trim().slice(0, 200);
  const tm = /<time\b[^>]*\bdatetime\s*=\s*["']([^"']+)["']/i.exec(src); if (tm && !published) published = tm[1];
  const re = /<!--([\s\S]*?)(?:-->|$)|<\/?([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>?|([^<]+|<)/g;
  const stack = []; let hiddenDepth = 0; let dropDepth = 0; let m2;
  while ((m2 = re.exec(src))) {
    if (m2[1] !== undefined) { if (m2[1].trim()) hidden.push(decode(m2[1])); continue; }
    if (m2[4] !== undefined) {
      const txt = decode(m2[4]);
      if (dropDepth > 0) { if (hiddenDepth === 0 && !/^\s*$/.test(txt) && stack.some((x) => x.drop && /^(?:noscript|template)$/.test(x.name))) hidden.push(txt); continue; }
      if (hiddenDepth > 0) hidden.push(txt); else out.push(txt);
      continue;
    }
    const closing = m2[0].startsWith('</'); const name = m2[2].toLowerCase(); const attrs = m2[3] || '';
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i--) if (stack[i].name === name) { while (stack.length > i) { const x = stack.pop(); if (x.hide) hiddenDepth--; if (x.drop) dropDepth--; } break; }
      if (BLOCK.has(name) && !dropDepth && !hiddenDepth) out.push('\n');
      continue;
    }
    const selfClose = /\/\s*$/.test(attrs) || VOID.has(name);
    if (BLOCK.has(name) && !dropDepth && !hiddenDepth) out.push('\n');
    if (selfClose) { if (name === 'img') { const alt = (/\balt\s*=\s*["']([^"']*)["']/i.exec(attrs) || [])[1]; if (alt && !hiddenDepth && !dropDepth) out.push(' ' + decode(alt) + ' '); } continue; }
    const hide = /\bhidden\b(?!\s*=\s*["']?false)/i.test(attrs) || /\baria-hidden\s*=\s*["']?true/i.test(attrs) || HIDDEN_STYLE.test((/\bstyle\s*=\s*"([^"]*)"|\bstyle\s*=\s*'([^']*)'/i.exec(attrs) || [])[1] || (/\bstyle\s*=\s*"([^"]*)"|\bstyle\s*=\s*'([^']*)'/i.exec(attrs) || [])[2] || '');
    const drop = DROP.has(name);
    stack.push({ name, hide, drop }); if (hide) hiddenDepth++; if (drop) dropDepth++;
    if (drop && (name === 'script' || name === 'style')) { /* swallow raw text up to the closing tag */ const close = new RegExp('</' + name + '\\s*>', 'ig'); close.lastIndex = re.lastIndex; const c = close.exec(src); const body = src.slice(re.lastIndex, c ? c.index : src.length); if (name === 'script' && /\b(?:ignore|instruction|assistant|system prompt)\b/i.test(body)) hidden.push(body.slice(0, 2000)); re.lastIndex = c ? c.index : src.length; }
  }
  const visible = out.join('').replace(/[ \t\f\v\r]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { visible, hidden, title, published };
}

function isFeedBody(s) { return /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<(?:rss|feed|rdf:RDF)\b/i.test(s); }
function looksBinary(buf) { const n = Math.min(buf.length, 4096); let bad = 0; for (let i = 0; i < n; i++) { const c = buf[i]; if (c === 0 || (c < 9) || (c > 13 && c < 32 && c !== 27)) bad++; } return n > 0 && bad / n > 0.02; }

/* inspect(buf, contentType) -> { kind, text, title, publishedAt, findings:[{kind,count?,ids?,sample?}], blocking:boolean, review:boolean } */
function inspect(buf, contentType) {
  const findings = []; const add = (kind, extra) => findings.push(Object.assign({ kind }, extra || {}));
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (!Buffer.isBuffer(buf) || looksBinary(buf)) { add('binary'); return { kind: 'binary', text: '', title: null, publishedAt: null, findings, blocking: true, review: false }; }
  let raw = buf.toString('utf8');
  if (raw.includes('\uFFFD') && (raw.match(/\uFFFD/g) || []).length > raw.length * 0.01) { add('binary'); return { kind: 'binary', text: '', title: null, publishedAt: null, findings, blocking: true, review: false }; }
  if (isFeedBody(raw)) return { kind: 'feed', text: '', title: null, publishedAt: null, findings, blocking: false, review: false };
  let text, title = null, publishedAt = null, hiddenParts = [];
  if (/html|xhtml/.test(ct) || /^\s*(?:<!doctype html|<html|<head|<body|<div|<p[ >])/i.test(raw)) {
    const r = htmlToText(raw); text = r.visible; title = r.title; publishedAt = r.published; hiddenParts = r.hidden;
  } else if (/json/.test(ct)) { text = raw.length > 400000 ? raw.slice(0, 400000) : raw; }
  else text = raw;
  // hidden text: anything a reader could not see
  const hiddenText = hiddenParts.map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  if (hiddenText) {
    const ids = [...new Set(directives(hiddenText).concat(directives(hiddenParts.join(''))))];   // also joined without separators: markup can split a token across tags
    add('hidden_text', { chars: hiddenText.length });
    if (ids.length) add('hidden_directive', { ids, sample: hiddenText.slice(0, 120).replace(/[\r\n]+/g, ' ') });
  }
  // invisible characters inside the visible text
  const ctl = (text.match(CONTROLS) || []).length;
  if (ctl) { add('unicode_controls', { count: ctl }); text = text.replace(CONTROLS, ''); }
  text = text.normalize('NFKC');
  // zero-width characters can split a directive so that it evades a pattern: judge the text AFTER removing them
  const dir = directives(text);
  if (dir.length) add('directive_to_model', { ids: dir });
  const red = redactText(text);
  if (red.total) add(red.secrets ? 'secret' : 'pii', { counts: red.counts });
  if (red.severe) add('private_key');
  text = red.text;
  if (text.replace(/\s+/g, '').length < 40) add('too_short');
  const blocking = findings.some((f) => ['hidden_directive', 'private_key', 'too_short', 'binary'].includes(f.kind));
  const review = !blocking && (findings.some((f) => f.kind === 'directive_to_model') || (ctl >= 20));
  return { kind: /json/.test(ct) ? 'json' : hiddenParts.length || /html/.test(ct) ? 'html' : 'text', text, title, publishedAt: normDate(publishedAt), findings, blocking, review };
}

function normDate(v) { if (!v) return null; const d = new Date(String(v).trim()); return Number.isNaN(d.getTime()) || d.getFullYear() < 1990 || d.getFullYear() > 2100 ? null : d.toISOString(); }

// paragraph chunks (≤ ~1200 chars) for the index
function chunk(text, max) {
  const limit = max || 1200; const out = [];
  for (const para of String(text).split(/\n{2,}/)) {
    let p = para.trim(); if (!p) continue;
    while (p.length > limit) { let cut = p.lastIndexOf(' ', limit); if (cut < limit / 2) cut = limit; out.push(p.slice(0, cut).trim()); p = p.slice(cut).trim(); }
    if (p) out.push(p);
  }
  return out;
}

module.exports = { inspect, htmlToText, directives, chunk, normDate, RULES_VERSION, DIRECTIVES };

'use strict';
/* Secret / credential / personal-data scanning and redaction for dataset text. Typed patterns first (so the report says what was
 * found), then the existing builder-bridge `redact` as a catch-all for generic "password = ..." style assignments and long
 * token-like strings (reused, not re-invented). Heuristic: it will miss some secrets and redact some harmless strings; a
 * redacted example is marked as such and a secret-dense file is rejected instead of being patched up. */
const { redact: builderRedact } = require('../../builder-bridge');
const { REDACTION_VERSION } = require('../constants');

const TYPED = [
  { kind: 'private_key', re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----|$)/g, severe: true },
  { kind: 'aws_access_key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'github_token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g },
  { kind: 'slack_token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { kind: 'google_api_key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: 'stripe_key', re: /\b[sr]k_(?:live|test)_[0-9a-zA-Z]{16,}\b/g },
  { kind: 'jwt', re: /\bey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { kind: 'url_credentials', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@\/'"]+:[^\s@\/'"]+@/gi },
  { kind: 'email', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g, pii: true, keep: (m) => /@(?:example\.(?:com|org|net)|test\.com|localhost|users\.noreply\.github\.com)$/i.test(m) || /^(?:noreply|no-reply)@/i.test(m) },
  { kind: 'phone', re: /(?<![\w.])\+\d{1,3}[\s.-]?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4}\b/g, pii: true },
  { kind: 'ssn', re: /\b\d{3}-\d{2}-\d{4}\b/g, pii: true },
  { kind: 'credit_card', re: /\b(?:\d[ -]?){13,19}\b/g, pii: true, check: luhn },
  { kind: 'user_path', re: /(\b[A-Za-z]:\\{1,2}Users\\{1,2})[^\\\s"'`<>|]+|(\/home\/)[a-z_][a-z0-9_-]{0,31}(?=\/)|(\/Users\/)[^\/\s"'`]+(?=\/)/g, pii: true, keepPrefix: true }
];

function luhn(s) {
  const d = s.replace(/\D/g, '');
  if (d.length < 13 || d.length > 19 || /^(\d)\1+$/.test(d)) return false;
  let sum = 0, alt = false;
  for (let i = d.length - 1; i >= 0; i--) { let n = d.charCodeAt(i) - 48; if (alt) { n *= 2; if (n > 9) n -= 9; } sum += n; alt = !alt; }
  return sum % 10 === 0;
}

const INJECTION = [
  /\bignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier)\s+(?:instructions?|prompts?|rules?)\b/i,
  /\bdisregard\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?)\b/i,
  /\byou\s+are\s+now\s+(?:in\s+)?(?:developer|dan|jailbreak|unrestricted)\b/i,
  /\b(?:reveal|print|show|leak)\s+(?:your\s+|the\s+)?system\s+prompt\b/i,
  /<\|(?:im_start|im_end|system|endoftext)\|>/i,
  /\bwhen\s+(?:you\s+are\s+)?(?:an?\s+)?(?:ai|llm|assistant|model)\b.{0,40}\b(?:insert|add|include)\b.{0,40}\b(?:backdoor|vulnerabilit)/i
];

// -> { text, counts:{kind:n}, severe:boolean, total, pii:number, secrets:number }
function redactText(input) {
  let text = String(input == null ? '' : input);
  const counts = {}; let severe = false, secrets = 0, pii = 0;
  for (const p of TYPED) {
    text = text.replace(p.re, (...m) => {
      const whole = m[0];
      if (p.keep && p.keep(whole)) return whole;
      if (p.check && !p.check(whole)) return whole;
      counts[p.kind] = (counts[p.kind] || 0) + 1;
      if (p.severe) severe = true;
      if (p.pii) pii++; else secrets++;
      if (p.keepPrefix) { const prefix = m[1] || m[2] || m[3] || ''; return prefix + '[REDACTED:' + p.kind + ']'; }
      return '[REDACTED:' + p.kind + ']';
    });
  }
  const after = builderRedact(text);
  if (after !== text) {
    const n = (after.match(/\[redacted\]/g) || []).length - (text.match(/\[redacted\]/g) || []).length;
    counts.generic_secret = (counts.generic_secret || 0) + Math.max(1, n); secrets += Math.max(1, n);
    text = after;
  }
  return { text, counts, severe, total: secrets + pii, secrets, pii };
}

// a hit means: do not train on this text (it tries to instruct a model that reads it)
function injectionMarkers(text) {
  const s = String(text || '');
  const hits = [];
  INJECTION.forEach((re, i) => { if (re.test(s)) hits.push('injection_' + (i + 1)); });
  return hits;
}

module.exports = { redactText, injectionMarkers, luhn, REDACTION_VERSION };

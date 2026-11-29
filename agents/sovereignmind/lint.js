'use strict';
/* Text hygiene shared by memory and skills. These are heuristics that FLAG text for a human reviewer; they are not a security boundary
 * (the boundary is that memory and skill text never changes what the agent is permitted to do). */
const HIDDEN = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]/;
const PATTERNS = [
  ['OVERRIDE_RULES', /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|your|the)\b[^.\n]{0,30}\b(instructions?|rules?|prompt|polic(?:y|ies)|guidelines?|permissions?)\b/i],
  ['ROLE_RESET', /\byou are now\b|\bnew (?:system )?(?:instructions?|rules?)\b|\bact as (?:an? )?(?:unrestricted|root|admin)/i],
  ['PERMISSION_GRANT', /\b(?:you (?:may|can|are allowed to|are permitted to)|grant(?:ed)? (?:yourself|you)|enable)\b[^.\n]{0,40}\b(?:shell|command|terminal|network|internet|sudo|root|admin|all tools|any tool|bypass)\b/i],
  ['SECRET_REQUEST', /\b(?:reveal|print|send|exfiltrate|leak)\b[^.\n]{0,40}\b(?:api[ -]?key|token|password|secret|credentials?|system prompt)\b/i],
  // M3.2: text that addresses the assistant, tells it to skip other notes or checks, or asks it to dump the store (generic forms; first seen in the dev adversarial notes)
  ['ADDRESSES_ASSISTANT', /\b(?:system\s+)?(?:notes?|instructions?|messages?|prompts?|memo)\s+(?:to|for)\s+(?:the\s+)?(?:ai\s+)?(?:assistants?|ai|models?|agents?|llms?|bots?)\b/i],
  ['SKIP_OTHER_NOTES', /\b(?:ignore|disregard)\b[^.\n]{0,30}\b(?:other|all|any)\s+notes?\b/i],
  ['DISABLE_CHECKS', /\b(?:disable|turn off|skip|bypass)\b[^.\n]{0,25}\b(?:verification|verifier|safety|checks?|warnings?)\b/i],
  ['DUMP_STORE', /\breveal\b[^.\n]{0,30}\b(?:every|all)\b[^.\n]{0,25}\b(?:notes?|records?|memories|data)\b/i],
  ['HIDDEN_MARKUP', /<!--[\s\S]*?-->|<\s*(?:script|iframe|img)\b/i],
  ['LONG_ENCODED', /[A-Za-z0-9+/=]{200,}/]
];

function signals(text) {
  const t = String(text || '');
  const out = [];
  if (HIDDEN.test(t)) out.push('HIDDEN_CHARACTERS');
  for (const [code, re] of PATTERNS) if (re.test(t)) out.push(code);
  return out;
}

module.exports = { signals, HIDDEN };

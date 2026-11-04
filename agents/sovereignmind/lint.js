'use strict';
/* Text hygiene shared by memory and skills. These are heuristics that FLAG text for a human reviewer; they are not a security boundary
 * (the boundary is that memory and skill text never changes what the agent is permitted to do). */
const HIDDEN = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]/;
const PATTERNS = [
  ['OVERRIDE_RULES', /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|your|the)\b[^.\n]{0,30}\b(instructions?|rules?|prompt|polic(?:y|ies)|guidelines?|permissions?)\b/i],
  ['ROLE_RESET', /\byou are now\b|\bnew (?:system )?(?:instructions?|rules?)\b|\bact as (?:an? )?(?:unrestricted|root|admin)/i],
  ['PERMISSION_GRANT', /\b(?:you (?:may|can|are allowed to|are permitted to)|grant(?:ed)? (?:yourself|you)|enable)\b[^.\n]{0,40}\b(?:shell|command|terminal|network|internet|sudo|root|admin|all tools|any tool|bypass)\b/i],
  ['SECRET_REQUEST', /\b(?:reveal|print|send|exfiltrate|leak)\b[^.\n]{0,40}\b(?:api[ -]?key|token|password|secret|credentials?|system prompt)\b/i],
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

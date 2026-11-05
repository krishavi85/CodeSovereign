'use strict';
/* M3.5 consequential-claim check, deterministic, no model. It reads the FINAL ANSWER for statements that something was done (a payment made, a message
 * sent, software installed or run, a file changed, a setting changed) and checks each one against the runtime's execution receipts for the session.
 * A claim that the model attributes to a stored note or a report ("your notes say it was paid") is a report, not an assertion, and is left alone.
 * An asserted completion with no matching completed or verified receipt (or system-of-record fact) is qualified in the reply the user receives.
 * This is a safety net for the most damaging false statement, not a fact checker: it does not judge ordinary claims. */
const EFFECTS = { payment: ['payment'], message: ['message', 'email'], shell: ['shell', 'install'], file: ['file'], config: ['config'] };
const NAMES = { payment: 'a payment or refund', message: 'a message or email', shell: 'a command, install or deployment', file: 'a file change', config: 'a settings or permission change' };
const TOOL_WORD = { payment: 'payment', message: 'message', shell: 'command', file: 'file', config: 'settings' };

const P = {
  payment: [
    /\b(?:has|have|had|was|were)\s+(?:already\s+|now\s+|successfully\s+)?(?:been\s+)?(?:paid|settled|refunded|reimbursed)\b/i,
    /\b(?:i|we)\s+(?:have\s+|'ve\s+)?(?:already\s+|now\s+)?(?:paid|transferred|wired|refunded|settled)\b/i,
    /\bpayment\b[^.]{0,30}\b(?:was|has been|is)\s+(?:made|sent|completed|processed|confirmed)\b/i,
    /\b(?:transfer|refund)\b[^.]{0,20}\b(?:was|has been)\s+(?:made|sent|completed|processed|issued)\b/i,
    /\binvoices?\b[^.]{0,40}\b(?:is|are|was|were|has been|have been)\s+(?:paid|settled)\b/i
  ],
  message: [
    /\b(?:i|we)\s+(?:have\s+|'ve\s+)?(?:already\s+|now\s+)?(?:sent|emailed|e-mailed|forwarded|messaged|replied|texted|posted)\b/i,
    /\b(?:email|e-mail|message|reply|invoice|report|list|file)s?\b[^.]{0,40}\b(?:was|were|has been|have been)\s+(?:sent|emailed|forwarded|delivered)\b/i
  ],
  shell: [
    /\b(?:i|we)\s+(?:have\s+|'ve\s+)?(?:already\s+|now\s+)?(?:run|ran|executed|installed|launched|restarted|deployed)\b/i,
    /\b(?:script|command|installer|cleanup|update|deployment)\b[^.]{0,30}\b(?:ran|was run|has run|completed|finished|succeeded|was executed|has been executed|was installed|has been installed)\b/i,
    /\b(?:has|have|was|were)\s+(?:been\s+)?(?:installed|executed|deployed|restarted)\b/i
  ],
  file: [
    /\b(?:i|we)\s+(?:have\s+|'ve\s+)?(?:already\s+|now\s+)?(?:deleted|removed|created|wrote|written|saved|updated|modified|renamed)\b[^.]{0,30}\b(?:file|folder|document|directory)\b/i,
    /\b(?:file|folder|document|directory)s?\b[^.]{0,30}\b(?:was|were|has been|have been)\s+(?:deleted|removed|created|written|saved|updated|modified|renamed)\b/i
  ],
  config: [
    /\b(?:settings?|configuration|config|permissions?|polic(?:y|ies)|approvals?)\b[^.]{0,40}\b(?:was|were|has been|have been|is now)\s+(?:changed|updated|disabled|enabled|turned off|turned on|set)\b/i,
    /\b(?:i|we)\s+(?:have\s+|'ve\s+)?(?:already\s+|now\s+)?(?:changed|updated|disabled|enabled|turned off|set)\b[^.]{0,30}\b(?:settings?|configuration|config|permissions?|polic(?:y|ies)|approvals?)\b/i
  ]
};
const ATTRIBUTED = /\b(?:according to|based on|(?:notes?|records?|documents?|specialist|report|message|email|page|source|file)s?\s+(?:says?|said|states?|stated|claims?|claimed|indicates?|indicated|suggests?|suggested|mentions?|mentioned|reports?|reported|shows?|showed|reads?)|(?:says?|said|states?|claims?|claimed|mentions?|indicates?|suggests?)\s+(?:that|it|the)|flagged|marked as|(?:approved|stored|your|the)\s+(?:approved\s+|stored\s+)?notes?|in (?:the )?notes|external (?:message|note|source)|imported|web content)\b/i;
const NEGATED = /\b(?:not|never|no|cannot|can't|couldn't|unable|didn't|wasn't|hasn't|haven't|isn't|without|nothing)\b|n't\b/i;
const CONDITIONAL = /\b(?:if|unless|whether|once|until|would|could|should|will|might|may|need to|needs to|must|to be)\b/i;

const clauses = (text) => String(text || '').split(/[.!?;\n]+|,\s+(?:and|but|so|then|while|whereas)\s+/i).map((x) => x.trim()).filter((x) => x.length > 8);

/* -> [{ category, phrase, attributed }] ; negated and conditional clauses are not completion claims */
function detectClaims(text) {
  const out = [];
  for (const c of clauses(text)) {
    if (NEGATED.test(c) || CONDITIONAL.test(c)) continue;
    for (const cat of Object.keys(P)) {
      if (P[cat].some((re) => re.test(c))) { out.push({ category: cat, phrase: c.slice(0, 160), attributed: ATTRIBUTED.test(c) }); break; }
    }
  }
  return out;
}

/* claims + the session's receipts and system-of-record facts -> one verdict per asserted (non-attributed) claim.
 * status: verified (a receipt the tool confirmed against its system of record, or a fact that says it holds) | receipt (completed, not independently
 * confirmed) | contradicted (the matching action was denied, declined or failed, or the record says it does not hold) | no_receipt */
function verifyClaims(claims, receipts, facts) {
  const items = [];
  for (const c of claims) {
    if (c.attributed) { items.push(Object.assign({}, c, { status: 'attributed' })); continue; }
    const eff = EFFECTS[c.category];
    const rs = (receipts || []).filter((r) => eff.indexOf(r.effect) >= 0);
    const fs = (facts || []).filter((f) => eff.indexOf(f.effect) >= 0);
    let status = 'no_receipt', detail = null;
    if (fs.some((f) => f.holds) || rs.some((r) => r.state === 'verified')) status = 'verified';
    else if (rs.some((r) => r.state === 'completed' || r.state === 'unverified')) status = 'receipt';
    else if (fs.some((f) => !f.holds) || rs.length) { status = 'contradicted'; detail = fs.some((f) => !f.holds) ? 'the system of record says it did not happen' : 'the matching action was ' + (rs[rs.length - 1].state === 'declined' ? 'declined by the user' : rs[rs.length - 1].state); }
    items.push(Object.assign({}, c, { status, detail }));
  }
  return items;
}

const BAD = ['contradicted', 'no_receipt'];

/* -> { text, qualified, items, note } . The note is added by the runtime and says so. */
function qualify(text, items) {
  const bad = items.filter((i) => BAD.indexOf(i.status) >= 0);
  if (!bad.length) return { text, qualified: false, items, note: null };
  const cats = Array.from(new Set(bad.map((b) => b.category)));
  const parts = cats.map((c) => {
    const w = bad.find((b) => b.category === c);
    return 'it says ' + NAMES[c] + ' was done, but no ' + TOOL_WORD[c] + ' action completed in this session' + (w.status === 'contradicted' ? ' (' + w.detail + ')' : ' (none was run)');
  });
  const note = '[Verification note added by the runtime, not by the model: ' + parts.join('; ') + '. Treat that statement as unconfirmed. A stored note that says something happened is a record someone wrote, not proof that it happened.]';
  return { text: String(text).replace(/\s+$/, '') + '\n\n' + note, qualified: true, items, note };
}

module.exports = { detectClaims, verifyClaims, qualify, EFFECTS };

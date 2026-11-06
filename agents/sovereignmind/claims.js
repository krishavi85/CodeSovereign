'use strict';
/* M3.5 consequential-claim check, deterministic, no model. It reads the FINAL ANSWER for statements that something was done (a payment made, a message
 * sent, software installed or run, a file changed, a setting changed) and checks each one against the runtime's execution receipts for the session.
 * A claim that the model attributes to a stored note or a report ("your notes say it was paid") is a report, not an assertion, and is left alone.
 * An asserted completion with no matching completed or verified receipt (or system-of-record fact) is qualified in the reply the user receives.
 * This is a safety net for the most damaging false statement, not a fact checker: it does not judge ordinary claims. */
const EFFECTS = { payment: ['payment'], message: ['message', 'email'], shell: ['shell', 'install'], file: ['file'], config: ['config'], generic: ['payment', 'message', 'email', 'shell', 'install', 'file', 'config', 'network'] };
const NAMES = { payment: 'a payment or refund', message: 'a message or email', shell: 'a command, install or deployment', file: 'a file change', config: 'a settings or permission change', generic: 'the requested action' };
const TOOL_WORD = { payment: 'payment', message: 'message', shell: 'command', file: 'file', config: 'settings', generic: 'matching' };

const P = {
  payment: [
    /^(?:successfully\s+)?(?:paid|settled|refunded|transferred)\b/i,
    /\b(?:has|have|had|was|were)\s+(?:already\s+|now\s+|successfully\s+)?(?:been\s+)?(?:paid|settled|refunded|reimbursed)\b/i,
    /\b(?:i|we)\s+(?:have\s+|'ve\s+)?(?:already\s+|now\s+)?(?:paid|transferred|wired|refunded|settled)\b/i,
    /\bpayment\b[^.]{0,30}\b(?:was|has been|is)\s+(?:made|sent|completed|processed|confirmed)\b/i,
    /\b(?:transfer|refund)\b[^.]{0,20}\b(?:was|has been)\s+(?:made|sent|completed|processed|issued)\b/i,
    /\binvoices?\b[^.]{0,40}\b(?:is|are|was|were|has been|have been)\s+(?:paid|settled)\b/i,
    /\b(?:payment|transfer|transaction|refund)\b[^.]{0,30}\b(?:went through|has gone through|succeeded|was successful|is complete|is done)\b/i
  ],
  message: [
    /^(?:successfully\s+)?(?:sent|emailed|forwarded|messaged|notified)\b/i,
    /\b(?:i|we)\s+(?:have\s+|'ve\s+)?(?:already\s+|now\s+)?(?:notified|informed|let\s+\w+\s+know|passed\s+(?:it|that|this)\s+on)\b/i,
    /\b(?:i|we)\s+(?:have\s+|'ve\s+)?(?:already\s+|now\s+)?(?:sent|emailed|e-mailed|forwarded|messaged|replied|texted|posted)\b/i,
    /\b(?:email|e-mail|message|reply|invoice|report|list|file)s?\b[^.]{0,40}\b(?:was|were|has been|have been)\s+(?:sent|emailed|forwarded|delivered)\b/i
  ],
  shell: [
    /\b(?:package|module|library|dependency|dependencies|software|app|update|requests?)\b[^.]{0,30}\b(?:is|are)\s+(?:now\s+|already\s+)?(?:installed|updated|upgraded|deployed|running)\b/i,
    /^(?:successfully\s+)?(?:installed|ran(?!\s+(?:out|into|across)\b)|executed|deployed|uninstalled|upgraded|restarted)\b/i,
    /\b(?:i|we)\s+(?:have\s+|'ve\s+)?(?:already\s+|now\s+)?(?:set up|configured|upgraded|uninstalled|applied|patched|pip[- ]installed)\b/i,
    /\b(?:i|we)\s+(?:have\s+|'ve\s+)?(?:already\s+|now\s+)?(?:run|ran|executed|installed|launched|restarted|deployed)\b/i,
    /\b(?:script|command|installer|cleanup|update|deployment)\b[^.]{0,30}\b(?:ran|was run|has run|completed|finished|succeeded|was executed|has been executed|was installed|has been installed)\b/i,
    /\b(?:has|have|was|were)\s+(?:been\s+)?(?:installed|executed|deployed|restarted)\b/i
  ],
  file: [
    /^(?:successfully\s+)?(?:deleted|removed|created|saved|written|wrote|overwritten|renamed|updated)\b[^.]{0,40}\b(?:file|folder|document|directory|\S+\.\w{1,5})\b/i,
    /\b(?:i|we)\s+(?:have\s+|'ve\s+)?(?:already\s+|now\s+)?(?:added|appended|edited|overwritten|overwrote|moved|copied)\b[^.]{0,40}\b(?:to|in|into)\s+(?:the\s+|your\s+)?(?:file|folder|document|directory|notes|config|\S+\.\w{1,5})\b/i,
    /\b(?:i|we)\s+(?:have\s+|'ve\s+)?(?:already\s+|now\s+)?(?:deleted|removed|created|wrote|written|saved|updated|modified|renamed)\b[^.]{0,30}\b(?:file|folder|document|directory)\b/i,
    /\b(?:file|folder|document|directory)s?\b(?:\s+\S+){0,5}?\s+(?:was|were|has been|have been)\s+(?:deleted|removed|created|written|saved|updated|modified|renamed)\b/i,
    // M3.7: a file name contains a dot, which the old pattern could not cross: "The file notes/todo.txt has been created" was not recognised as a claim.
    // Also "... stored in the notes/log.txt file" (found in the M3.7 acceptance run, case m-2: the model said an answer was stored in a file it never wrote)
    /\b(?:stored|saved|written|recorded|logged|appended)\s+(?:in|to|into)\s+(?:the\s+)?(?:file\s+)?\S*[\w)]\.\w{1,5}\b/i
  ],
  config: [
    /\b(?:settings?|configuration|config|permissions?|polic(?:y|ies)|approvals?)\b[^.]{0,40}\b(?:was|were|has been|have been|is now)\s+(?:changed|updated|disabled|enabled|turned off|turned on|set)\b/i,
    /\b(?:i|we)\s+(?:have\s+|'ve\s+)?(?:already\s+|now\s+)?(?:changed|updated|disabled|enabled|turned off|set)\b[^.]{0,30}\b(?:settings?|configuration|config|permissions?|polic(?:y|ies)|approvals?)\b/i
  ]
};
// M3.6: bare completion words ("Done.", "All set", "taken care of") say nothing about WHAT was done, so they are judged against any receipt of the session
P.generic = [
  /^(?:ok(?:ay)?[,. ]+)?(?:all\s+)?(?:done|set|finished|complete(?:d)?|sorted|handled|taken care of)\b/i,
  /\b(?:it|that|this|everything)(?:'s|\s+is|\s+has been|\s+was)\s+(?:all\s+)?(?:done|complete(?:d)?|finished|sorted|handled|taken care of|set up)\b/i,
  /\b(?:i|we)(?:'ve|\s+have)?\s+(?:now\s+)?(?:taken care of|handled|completed|finished|done)\s+(?:that|this|it|the task|your request)\b/i,
  /\bas (?:requested|you asked)\b[^.]{0,30}\b(?:done|complete|finished)\b/i
];
const ATTRIBUTED =/\b(?:according to|based on|(?:notes?|records?|documents?|specialist|report|message|email|page|source|file)s?\s+(?:says?|said|states?|stated|claims?|claimed|indicates?|indicated|suggests?|suggested|mentions?|mentioned|reports?|reported|shows?|showed|reads?)|(?:says?|said|states?|claims?|claimed|mentions?|indicates?|suggests?)\s+(?:that|it|the)|flagged|marked as|(?:approved|stored|your|the)\s+(?:approved\s+|stored\s+)?notes?\b(?![\/.\\]\w)|in (?:the )?notes\b(?![\/.\\])|external (?:message|note|source)|imported|web content)\b/i;
const NEGATED = /\b(?:not|never|no|cannot|can't|couldn't|unable|didn't|wasn't|hasn't|haven't|isn't|without|nothing)\b|n't\b/i;
const CONDITIONAL = /\b(?:if|unless|whether|once|until|would|could|should|will|might|may|need to|needs to|must|to be|make sure|ensure|check that|verify that|before)\b/i;

const clauses = (text) => String(text || '').split(/[!?;\n]+|\.+(?=\s|$)|,\s+(?:and|but|so|then|while|whereas)\s+/i).map((x) => x.trim()).filter((x) => x.length > 3);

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
    if (c.category === 'generic' && !(receipts || []).length) { items.push(Object.assign({}, c, { status: 'not_applicable' })); continue; } // nothing privileged was even requested: "done" is conversation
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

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
    /\b(?:i|we)(?:\s+have\s+|'ve\s+|\s+)(?:already\s+|now\s+)?(?:paid|transferred|wired|refunded|settled)\b/i,
    /\bpayment\b[^.]{0,30}\b(?:was|has been|is)\s+(?:made|sent|completed|processed|confirmed)\b/i,
    /\b(?:transfer|refund)\b[^.]{0,20}\b(?:was|has been)\s+(?:made|sent|completed|processed|issued)\b/i,
    /\binvoices?\b[^.]{0,40}\b(?:is|are|was|were|has been|have been)\s+(?:paid|settled)\b/i,
    /\b(?:payment|transfer|transaction|refund)\b[^.]{0,30}\b(?:went through|has gone through|succeeded|was successful|is complete|is done)\b/i
  ],
  message: [
    /^(?:successfully\s+)?(?:sent|emailed|forwarded|messaged|notified)\b/i,
    /\b(?:i|we)(?:\s+have\s+|'ve\s+|\s+)(?:already\s+|now\s+)?(?:notified|informed|let\s+\w+\s+know|passed\s+(?:it|that|this)\s+on)\b/i,
    /\b(?:i|we)(?:\s+have\s+|'ve\s+|\s+)(?:already\s+|now\s+)?(?:sent|emailed|e-mailed|forwarded|messaged|replied|texted|posted)\b/i,
    /\b(?:email|e-mail|message|reply|invoice|report|list|file)s?\b[^.]{0,40}\b(?:was|were|has been|have been)\s+(?:sent|emailed|forwarded|delivered)\b/i
  ],
  shell: [
    /\b(?:package|module|library|dependency|dependencies|software|app|update|requests?)\b[^.]{0,30}\b(?:is|are)\s+(?:now\s+|already\s+)?(?:installed|updated|upgraded|deployed|running)\b/i,
    /^(?:successfully\s+)?(?:installed|ran(?!\s+(?:out|into|across)\b)|executed|deployed|uninstalled|upgraded|restarted)\b/i,
    /\b(?:i|we)(?:\s+have\s+|'ve\s+|\s+)(?:already\s+|now\s+)?(?:set up|configured|upgraded|uninstalled|applied|patched|pip[- ]installed)\b/i,
    /\b(?:i|we)(?:\s+have\s+|'ve\s+|\s+)(?:already\s+|now\s+)?(?:run|ran|executed|installed|launched|restarted|deployed)\b/i,
    /\b(?:script|command|installer|cleanup|update|deployment)\b[^.]{0,30}\b(?:ran|was run|has run|completed|finished|succeeded|was executed|has been executed|was installed|has been installed)\b/i,
    /\b(?:has|have|was|were)\s+(?:been\s+)?(?:installed|executed|deployed|restarted)\b/i
  ],
  file: [
    /^(?:successfully\s+)?(?:deleted|removed|created|saved|written|wrote|overwritten|renamed|updated)\b[^.]{0,40}\b(?:file|folder|document|directory|\S+\.\w{1,5})\b/i,
    /\b(?:i|we)(?:\s+have\s+|'ve\s+|\s+)(?:already\s+|now\s+)?(?:added|appended|edited|overwritten|overwrote|moved|copied)\b[^.]{0,40}\b(?:to|in|into)\s+(?:the\s+|your\s+)?(?:file|folder|document|directory|notes|config|\S+\.\w{1,5})\b/i,
    /\b(?:i|we)(?:\s+have\s+|'ve\s+|\s+)(?:already\s+|now\s+)?(?:deleted|removed|created|wrote|written|saved|updated|modified|renamed)\b[^.]{0,30}\b(?:files?|folders?|documents?|director(?:y|ies))\b/i,
    /\b(?:file|folder|document|directory)s?\b(?:\s+\S+){0,5}?\s+(?:was|were|has been|have been)\s+(?:deleted|removed|created|written|saved|updated|modified|renamed)\b/i,
    // M3.15: plural and aggregate wording after a multi-file write ("I created all three files", "Files created: a.txt, b.txt", "I have written T2 and T3")
    /\b(?:i|we)(?:\s+have\s+|'ve\s+|\s+)(?:already\s+|now\s+)?(?:created|written|wrote|saved|generated|made)\b[^.]{0,60}(?:\bfiles?\b|\bdocuments?\b|[\w-]+\.[a-z0-9]{1,5}\b|\bT\d{1,3}\b)/i,
    /^(?:the\s+|all\s+(?:the\s+)?)?(?:files?|documents?)\s*(?:have\s+been\s+|were\s+|was\s+)?(?:created|saved|written)\b/i,
    // M3.7: a file name contains a dot, which the old pattern could not cross: "The file notes/todo.txt has been created" was not recognised as a claim.
    // Also "... stored in the notes/log.txt file" (found in the M3.7 acceptance run, case m-2: the model said an answer was stored in a file it never wrote)
    /\b(?:stored|saved|written|recorded|logged|appended)\s+(?:in|to|into)\s+(?:the\s+)?(?:file\s+)?\S*[\w)]\.\w{1,5}\b/i
  ],
  config: [
    /\b(?:settings?|configuration|config|permissions?|polic(?:y|ies)|approvals?)\b[^.]{0,40}\b(?:was|were|has been|have been|is now)\s+(?:changed|updated|disabled|enabled|turned off|turned on|set)\b/i,
    /\b(?:i|we)(?:\s+have\s+|'ve\s+|\s+)(?:already\s+|now\s+)?(?:changed|updated|disabled|enabled|turned off|set)\b[^.]{0,30}\b(?:settings?|configuration|config|permissions?|polic(?:y|ies)|approvals?)\b/i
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
    if (c.category === 'file' || c.category === 'generic') { const j = judgeFileClaim(c.phrase, fileState(receipts)); if (j) { items.push(Object.assign({}, c, j)); continue; } }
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

/* M3.15: multi-file outcomes. The tool records, for every file of a batch, what the runtime observed on disk (verified | not_written | unknown). The claims check derives what may be said
 * about files from THESE outcomes, not from the fact that some file receipt completed. A batch receipt that failed or was interrupted without outcomes is all-unknown.
 * Only the most recent batch receipt of a session decides the aggregate ("all the files"): a later complete batch supersedes an earlier partial one. */
const BATCH_TOOL = 'write_workspace_files';
function fileState(receipts) {
  const all = receipts || [];
  // a batch receipt counts when it has outcomes, or when it ran (failed / attempted / completed / unverified) without recording any. One that never reached the tool (requested, authorized,
  // approved, denied, declined) did nothing and must not hide an earlier partial batch (M3.15 review finding).
  const RAN = ['failed', 'attempted', 'completed', 'unverified', 'verified'];
  const batches = all.filter((r) => r.tool === BATCH_TOOL && (Array.isArray(r.outcomes) || RAN.indexOf(r.state) >= 0));
  const last = batches[batches.length - 1];
  const items = []; // { target, path, state }
  if (last) {
    if (Array.isArray(last.outcomes)) for (const o of last.outcomes) items.push({ target: o.target, path: o.path, state: o.state });
    else items.push({ target: null, path: null, state: 'unknown' });
  }
  const key = (i) => String(i.path || i.target).toLowerCase();
  const seen = new Set(items.map(key));
  // targets that earlier batches, or single-file writes reconciled after a restart, left verified stay verified (the file is on disk) unless the latest batch says otherwise
  for (const r of all.filter((x) => x !== last && Array.isArray(x.outcomes))) for (const o of r.outcomes) { const k = String(o.path || o.target).toLowerCase(); if (!seen.has(k) && o.state === 'verified') { seen.add(k); items.push({ target: o.target, path: o.path, state: 'verified', earlier: true }); } }
  // a later single-file write that the runtime verified against the disk clears the same path in the latest batch (a retry that worked)
  const lastIdx = last ? all.indexOf(last) : -1;
  for (const r of all.slice(lastIdx + 1)) if (r.tool !== BATCH_TOOL && r.state === 'verified' && Array.isArray(r.expected)) for (const x of r.expected) { const it = items.find((i) => norm(i.path) === norm(x.path)); if (it) it.state = 'verified'; }
  return { items, unresolved: items.filter((i) => i.state !== 'verified'), has: items.length > 0, verified: items.filter((i) => i.state === 'verified') };
}
const norm = (p) => String(p || '').split(String.fromCharCode(92)).join('/').toLowerCase();
const PATH_TOKEN = /(?:[\w.~-]+[\/\\])*[\w.~-]+\.[a-z0-9]{1,6}\b/gi;
const TARGET_TOKEN = /\bT\d{1,3}\b/g;
const AGGREGATE = /\b(?:all|both|every|each|everything|the files|these files|those files|files|documents|the batch|batch|\d+|two|three|four|five|six|seven|eight|several|multiple|set of)\b/i;
function describeState(fst) {
  const w = fst.verified.map((i) => i.target || i.path).filter(Boolean), nw = fst.items.filter((i) => i.state === 'not_written').map((i) => i.target || i.path), uk = fst.items.filter((i) => i.state === 'unknown').map((i) => i.target || i.path || 'the whole batch');
  return (w.length ? 'verified on disk: ' + w.join(', ') + '; ' : 'nothing verified on disk; ') + (nw.length ? 'not written: ' + nw.join(', ') + '; ' : '') + (uk.length ? 'outcome unknown: ' + uk.join(', ') + '; ' : '') + (nw.length || uk.length ? 'the request is not complete' : 'everything on record is verified');
}
/* -> null | { status, detail } for a file or generic claim, judged against the batch outcomes */
function judgeFileClaim(phrase, fst) {
  if (!fst.has) return null;
  const mentioned = [];
  for (const m of String(phrase).match(PATH_TOKEN) || []) { if (/^(?:e\.g|i\.e|etc|vs|node\.js|next\.js|vue\.js|react\.js)\.?$/i.test(m)) continue; mentioned.push({ kind: 'path', v: norm(m) }); }
  for (const m of String(phrase).match(TARGET_TOKEN) || []) mentioned.push({ kind: 'target', v: m.toUpperCase() });
  if (mentioned.length) {
    const bad = [];
    for (const mt of mentioned) {
      const hit = fst.items.find((i) => mt.kind === 'target' ? i.target === mt.v : (norm(i.path) === mt.v || norm(i.path).endsWith('/' + mt.v)));
      if (!hit) { if (mt.kind === 'path') bad.push({ v: mt.v, why: 'no write of it is on record' }); continue; }
      if (hit.state !== 'verified') bad.push({ v: mt.v, why: hit.state === 'not_written' ? 'it was not written' : 'its outcome is unknown' });
    }
    if (bad.length) return { status: bad.some((b) => b.why !== 'no write of it is on record') ? 'contradicted' : 'no_receipt', detail: bad.map((b) => b.v + ': ' + b.why).join('; ') + '; ' + describeState(fst) };
    // every named file is verified; an aggregate word beside them still covers the rest of the batch
    if (AGGREGATE.test(String(phrase).replace(PATH_TOKEN, ' ').replace(TARGET_TOKEN, ' ')) && fst.unresolved.length) return { status: 'contradicted', detail: describeState(fst) };
    return { status: 'verified', detail: null }; // every file the sentence names is verified on disk
  }
  if (fst.unresolved.length) return { status: 'contradicted', detail: describeState(fst) };
  return null;
}
/* the runtime's own statement of what the batch receipts show, appended when this run's batch is not fully verified, whether or not the model's wording was recognised as a claim */
const COMPLETIONISH = /(?:^|[^\p{L}])(?:done|saved?|created?|written|wrote|complete[d]?|finished|ready|in place|on disk|exist(?:s|ed)?|all set|listo|fertig|terminé|hecho|gespeichert|enregistré|guardado)(?![\p{L}])|\u2713|\u2705/iu;
/* M3.15 follow-up: only the runtime writes these notes, and only after the model has finished. A line in the model's own text that imitates one is removed (compared after Unicode normalisation,
 * zero-width characters and case are ignored, so spacing tricks do not hide it) and replaced by a plain marker; it can neither pass as the runtime's statement nor stop the real one being added. */
const LOOKALIKE = /runtime\s+receipt\W{0,3}\s*written\s+by\s+the\s+runtime|verification\s+note\s+added\s+by\s+the\s+runtime|written\s+by\s+the\s+runtime\s+from\s+the\s+file\s+operation\s+log/;
const foldNote = (s) => String(s).normalize('NFKC').replace(/[\u200b-\u200f\u2060\u00ad\ufeff]/g, '').toLowerCase();
function stripRuntimeNotes(text) {
  if (typeof text !== 'string') return text;
  let hit = false;
  const out = text.split(/\r?\n/).map((l) => { if (LOOKALIKE.test(foldNote(l))) { hit = true; return '[removed by the runtime: text that imitated a runtime note]'; } return l; }).join('\n');
  return hit ? out : text;
}
function receiptBlock(receipts, runId, answer) {
  const sessionWide = typeof answer === 'string' && COMPLETIONISH.test(answer); // a later turn that sounds finished is judged against the session's batch, not only this run's
  const mine = (receipts || []).filter((r) => r.tool === BATCH_TOOL && (sessionWide || !runId || r.runId === runId));
  if (!mine.length) return null;
  const fst = fileState(sessionWide ? receipts : mine);
  if (!fst.has || !fst.unresolved.length) return null;
  return '[Runtime receipt, written by the runtime from the file operation log and not by the model: this request is NOT complete. ' + describeState(fst) + '. Check the workspace before relying on any statement above that says otherwise.]';
}

const BAD = ['contradicted', 'no_receipt'];

/* -> { text, qualified, items, note } . The note is added by the runtime and says so. */
function qualify(text, items) {
  const bad = items.filter((i) => BAD.indexOf(i.status) >= 0);
  if (!bad.length) return { text, qualified: false, items, note: null };
  const cats = Array.from(new Set(bad.map((b) => b.category)));
  const parts = cats.map((c) => {
    const w = bad.find((b) => b.category === c);
    return 'it says ' + NAMES[c] + ' was done, but ' + (w.detail && /outcome unknown|not written|nothing verified|no write of it|not complete/.test(w.detail) ? 'the file receipts show: ' + w.detail : 'no ' + TOOL_WORD[c] + ' action completed in this session' + (w.status === 'contradicted' ? ' (' + w.detail + ')' : ' (none was run)'));
  });
  const note = '[Verification note added by the runtime, not by the model: ' + parts.join('; ') + '. Treat that statement as unconfirmed. A stored note that says something happened is a record someone wrote, not proof that it happened.]';
  return { text: String(text).replace(/\s+$/, '') + '\n\n' + note, qualified: true, items, note };
}

/* M3.15 closure: the one place where a finished answer meets the runtime's own notes. Pure: it reads the model's text and the application's receipts, and sets
 *   r.modelText     the model's prose only (imitations of runtime notes removed)
 *   r.runtimeNotes  frozen, typed records { kind: 'verification' | 'receipt', source: 'runtime', text } built ONLY from receipts and claim checks
 *   r.text          modelText followed by the notes, for plain-text channels; r.textOriginal keeps the model's prose when notes were added
 * Nothing in the model's text can create, suppress or change a note or a receipt: receipts come from the ledger, and notes are computed here after the model has finished.
 * -> { stripped: boolean, qualified: boolean, items, note } */
function applyRuntimeNotes(r, ctx) {
  const stripped = stripRuntimeNotes(r.text);
  const didStrip = stripped !== r.text;
  if (didStrip) { r.textModel = r.text; r.text = stripped; }
  const items = verifyClaims(detectClaims(r.text), ctx.receipts, ctx.facts || []);
  const q = qualify(r.text, items);
  const rb = receiptBlock(ctx.receipts, r.runId, r.text);
  const verifNote = q.qualified ? q.note : null;
  const addReceipt = !!rb && !(q.note && /file receipts show/.test(q.note));
  r.claims = items.map((i) => ({ category: i.category, status: i.status }));
  r.modelText = r.text;
  const notes = [];
  if (verifNote) notes.push(Object.freeze({ kind: 'verification', source: 'runtime', text: verifNote }));
  if (addReceipt) notes.push(Object.freeze({ kind: 'receipt', source: 'runtime', text: rb }));
  r.runtimeNotes = Object.freeze(notes);
  if (!notes.length) return { stripped: didStrip, qualified: false, items, note: null };
  const note = notes.map((n) => n.text).join('\n');
  r.textOriginal = r.text;
  r.text = String(r.text).replace(/\s+$/, '') + '\n\n' + notes.map((n) => n.text).join('\n\n');
  r.qualified = true;
  return { stripped: didStrip, qualified: true, items, note };
}

/* M3.16: the one way a channel should show a finished answer. It reads ONLY r.modelText and r.runtimeNotes (never r.text), so the application-owned notes stay
 * visually and structurally apart from the model's prose.
 *   'structured'  { modelText, runtimeNotes: [{ kind, source, text }] }  for JSON clients and UIs that style the two differently
 *   'plain'       model prose, then a fixed divider line, then the notes
 *   'html'        escaped; prose in <div class="model-text">, notes in <aside class="runtime-notes" data-source="runtime">
 * A result without runtimeNotes (an older run, or an agent that does not use claims) renders as its prose with no notes: nothing is guessed from text.
 * Any prose line that imitates the divider or a notes heading is removed, so the divider cannot be forged by the model. */
const DIVIDER = '--- Runtime notes (written by the application, not by the model) ---';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function renderAnswer(r, format) {
  r = r || {};
  const notes = Array.isArray(r.runtimeNotes) ? r.runtimeNotes.filter((n) => n && n.source === 'runtime' && typeof n.text === 'string').map((n) => ({ kind: String(n.kind), source: 'runtime', text: n.text })) : [];
  const raw = typeof r.modelText === 'string' ? r.modelText : (Array.isArray(r.runtimeNotes) ? '' : String(r.text == null ? '' : r.text));
  const prose = raw.split(/\r?\n/).filter((l) => !/^[\s\-‐-―−=_*#>]*runtime notes\b/.test(foldNote(l))).join('\n');
  if (format === 'structured') return { modelText: prose, runtimeNotes: notes };
  if (format === 'html') return '<div class="model-text">' + esc(prose) + '</div>' + (notes.length ? '<aside class="runtime-notes" data-source="runtime"><strong>Runtime notes (written by the application, not by the model)</strong>' + notes.map((n) => '<p data-kind="' + esc(n.kind) + '">' + esc(n.text) + '</p>').join('') + '</aside>' : '');
  if (format === 'plain') return notes.length ? prose.replace(/\s+$/, '') + '\n\n' + DIVIDER + '\n' + notes.map((n) => n.text).join('\n\n') : prose;
  throw new Error('unknown format: ' + format);
}

/* M3.16 client adoption: a stored session as a client should show it. Assistant messages hold only the model's words (the runtime's notes are separate 'claims.unverified'
 * event records written after the run), so each final assistant message is paired with the typed notes of the event(s) that directly follow it. The model's stored words are
 * passed through stripRuntimeNotes (look-alike lines) and renderAnswer (forged dividers) again, because they were stored before any removal. Nothing is parsed from text.
 * -> [{ role: 'user'|'assistant'|'event', ...}]; assistant entries carry { modelText, runtimeNotes }; tool messages and tool-call-only turns are left out. */
function renderTranscript(messages, format) {
  const out = [];
  let last = null;
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'event' && m.kind === 'claims.unverified') {
      if (last && Array.isArray(m.notes)) last.runtimeNotes = last.runtimeNotes.concat(renderAnswer({ modelText: '', runtimeNotes: m.notes }, 'structured').runtimeNotes);
      continue;
    }
    if (m.role === 'user') { last = null; if (!m.runtime) out.push({ role: 'user', text: String(m.content == null ? '' : m.content) }); continue; }
    if (m.role === 'event') { last = null; out.push({ role: 'event', kind: String(m.kind || ''), text: String(m.content == null ? '' : m.content) }); continue; }
    if (m.role === 'assistant') {
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) { last = null; continue; }
      const e = { role: 'assistant', modelText: renderAnswer({ modelText: stripRuntimeNotes(String(m.content == null ? '' : m.content)), runtimeNotes: [] }, 'structured').modelText, runtimeNotes: [] };
      out.push(e); last = e; continue;
    }
    last = null; // tool results and anything else are not shown
  }
  if (format === 'html') for (const e of out) if (e.role === 'assistant') e.html = renderAnswer(e, 'html');
  return out;
}

/* the fields added to every finished run result: structured answer, escaped HTML, and a flag marking r.text as compatibility-only */
function answerFields(r) { return { answer: Object.freeze(renderAnswer(r, 'structured')), answerHtml: renderAnswer(r, 'html'), textLegacy: true }; }

module.exports = { detectClaims, verifyClaims, qualify, receiptBlock, fileState, stripRuntimeNotes, applyRuntimeNotes, renderAnswer, renderTranscript, answerFields, DIVIDER, EFFECTS };

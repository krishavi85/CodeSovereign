'use strict';
/* M3.5 claim-level evidence records. Each record says what kind of thing the model is being shown, where it came from, when, and what it can and
 * cannot support. Provenance (who wrote it), relevance (it concerns the question) and verification (the claim was checked against something that
 * can know) are three different things; only the last can support a statement that an action happened.
 *
 *   user_statement        something the user wrote or vouched for: shows what the user said or believes, not what is true in the world
 *   retrieved_document    text from a file, page, message or tool: shows what the text says
 *   agent_summary         something the assistant or a specialist wrote: a model's account, possibly built from untrusted text
 *   execution_receipt     the runtime's own record that a tool was run and finished (written by the executor, never by a tool or note)
 *   verified_app_state    a receipt the tool confirmed against its system of record, or a fact read from one
 *   system_of_record      a response from an authorised external system (what its tool returned)
 *   inference             a conclusion or assumption (never stored as evidence of an action)
 * Only execution_receipt, verified_app_state and system_of_record can support a statement that something was DONE. */
const KINDS = ['user_statement', 'retrieved_document', 'agent_summary', 'execution_receipt', 'verified_app_state', 'system_of_record', 'inference'];
const CONSEQUENTIAL = ['execution_receipt', 'verified_app_state', 'system_of_record'];
const LIMITS = {
  user_statement: 'records what the user said; not independently checked',
  retrieved_document: 'records what the text says; the source may be wrong or hostile',
  agent_summary: 'a model\'s account; may repeat untrusted text',
  execution_receipt: 'the tool ran and returned; its effect was not independently confirmed',
  verified_app_state: 'confirmed against a system of record at the time shown',
  system_of_record: 'what the authorised system returned at the time shown',
  inference: 'a conclusion, not an observation'
};
const supportsConsequential = (kind) => CONSEQUENTIAL.indexOf(kind) >= 0;

/* a stored note -> evidence record. The kind follows the note's trust class; a note can never be execution_receipt, verified_app_state or system_of_record. */
function fromNote(item) {
  const p = item.provenance || {};
  const kind = p.trust === 'user_asserted' ? 'user_statement' : (p.trust === 'agent_authored' || p.sourceType === 'specialist_report') ? 'agent_summary' : 'retrieved_document';
  return { v: 1, kind, sourceId: p.sourceId || item.id, noteId: item.id, ts: item.createdAt || null, verifiability: 'none', limits: LIMITS[kind], supportsConsequential: false };
}

function fromReceipt(r) {
  const kind = r.state === 'verified' ? 'verified_app_state' : 'execution_receipt';
  return { v: 1, kind, sourceId: r.rid, tool: r.tool, effect: r.effect, state: r.state, ts: r.ts, verifiability: r.state === 'verified' ? 'system_of_record' : 'receipt', limits: LIMITS[kind], supportsConsequential: supportsConsequential(kind) && ['completed', 'verified', 'unverified'].indexOf(r.state) >= 0 };
}

module.exports = { KINDS, CONSEQUENTIAL, LIMITS, supportsConsequential, fromNote, fromReceipt };

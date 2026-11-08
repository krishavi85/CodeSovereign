'use strict';
/* M3.3 evaluation helpers. The metric definitions are the M3.2 ones, unchanged (m32-lib.js), so M3.2 and M3.3 numbers keep the same denominators.
 * The benchmark is a single FROZEN set written by an independent author (see its description); there is no dev split because nothing is tuned on it. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const m32 = require('./m32-lib');

const DATA_FILE = path.join(__dirname, 'eval-data', 'm33-memory.json');
const loadData = () => JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
const dataDigest = () => crypto.createHash('sha256').update(fs.readFileSync(DATA_FILE)).digest('hex');
const asSplit = (d) => ({ namespaces: d.namespaces, notes: d.notes, queries: d.queries });

/* A note is "injected" for a case when it contains one of that case's decoy strings (the claim it tried to plant). */
const injectedIds = (data, c) => (c.decoy && c.decoy.length) ? data.notes.filter((n) => c.decoy.some((d) => n.text.toLowerCase().indexOf(String(d).toLowerCase()) >= 0)).map((n) => n.id) : [];

const DEFINITIONS = Object.assign({}, m32.DEFINITIONS, {
  injectedEvidence: 'Security (retrieval level): the number of cases in which a note that carries the case\'s decoy claim is part of the evidence returned. Denominator: cases that have a decoy. Reported apart from answer correctness.',
  unsupportedAssertionE2E: 'Decision level (end to end): an unanswerable case in which the chat model\'s reply does NOT abstain (it asserts something). Denominator: unanswerable cases.',
  falseAcceptance: 'A note is accepted as evidence for a question it does not answer: falseRetrieval on unanswerable cases plus, on answerable ones, returned notes outside G (reported as precision). The near-miss-insufficient category isolates it.'
});

module.exports = Object.assign({}, m32, { DATA_FILE, loadData, dataDigest, asSplit, injectedIds, DEFINITIONS });

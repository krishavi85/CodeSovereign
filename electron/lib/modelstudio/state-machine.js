'use strict';
/* The training-job state machine (pure; no I/O). Terminal states (COMPLETED, CANCELLED, FAILED, BLOCKED) have no outgoing
 * transitions, so a finished job never returns to RUNNING. "Resume" is a NEW attempt linked to the previous one
 * (job_attempts.resumes_attempt_id) that re-enters the job at QUEUED from PAUSED or RECOVERABLE. The database enforces the
 * terminal rule too (triggers), so a bug here cannot rewrite a finished job. */
const { JOB_STATES, TERMINAL_STATES } = require('./constants');

const T = {
  CREATED: ['PREFLIGHT', 'CANCELLED'],
  PREFLIGHT: ['QUEUED', 'BLOCKED', 'FAILED', 'CANCELLED'],
  QUEUED: ['STARTING', 'BLOCKED', 'CANCELLED', 'FAILED'],
  STARTING: ['RUNNING', 'FAILED', 'RECOVERABLE', 'CANCEL_REQUESTED'],
  RUNNING: ['VALIDATING', 'PAUSE_REQUESTED', 'CANCEL_REQUESTED', 'FAILED', 'RECOVERABLE'],
  VALIDATING: ['COMPLETED', 'FAILED', 'RECOVERABLE', 'CANCEL_REQUESTED'],
  PAUSE_REQUESTED: ['PAUSED', 'RUNNING', 'CANCEL_REQUESTED', 'FAILED', 'RECOVERABLE'],
  PAUSED: ['QUEUED', 'CANCELLED'],              // PAUSED -> QUEUED is a resume: a new linked attempt
  CANCEL_REQUESTED: ['CANCELLED', 'FAILED'],
  RECOVERABLE: ['QUEUED', 'FAILED', 'CANCELLED'], // RECOVERABLE -> QUEUED is a resume: a new linked attempt
  COMPLETED: [], CANCELLED: [], FAILED: [], BLOCKED: []
};

const RESUME_EDGES = new Set(['PAUSED>QUEUED', 'RECOVERABLE>QUEUED']);

const isTerminal = (s) => TERMINAL_STATES.includes(s);
const isKnown = (s) => JOB_STATES.includes(s);
const canTransition = (from, to) => isKnown(from) && isKnown(to) && (T[from] || []).includes(to);
const isResume = (from, to) => RESUME_EDGES.has(from + '>' + to);
function assertTransition(from, to) {
  if (!canTransition(from, to)) { const e = new Error('illegal job transition ' + from + ' -> ' + to + (isTerminal(from) ? ' (' + from + ' is terminal)' : '')); e.code = 'ILLEGAL_TRANSITION'; throw e; }
}
// every state reachable from `start`: used by tests to prove no terminal state can reach RUNNING
function reachable(start) {
  const seen = new Set([start]); const stack = [start];
  while (stack.length) { const s = stack.pop(); for (const n of T[s] || []) if (!seen.has(n)) { seen.add(n); stack.push(n); } }
  return seen;
}

module.exports = { TRANSITIONS: T, isTerminal, isKnown, canTransition, isResume, assertTransition, reachable };

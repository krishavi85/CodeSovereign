# ADR 0004: Job state machine with linked attempts

Status: accepted (PR 1/2).

## Decision

Jobs follow a fixed 14-state machine; terminal states never change; resuming creates a new attempt linked to the previous one.

## Details

See JOB_STATE_MACHINE.md. Enforced in code (`state-machine.js`) and in the database (triggers). In this build every job ends at BLOCKED because no worker exists.

## Trade-offs

Rejected: reopening a finished attempt (loses history, makes "terminal" meaningless).

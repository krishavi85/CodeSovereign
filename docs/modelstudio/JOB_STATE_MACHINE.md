# Training job state machine

States (14): `CREATED, PREFLIGHT, QUEUED, STARTING, RUNNING, VALIDATING, COMPLETED, PAUSE_REQUESTED, PAUSED, CANCEL_REQUESTED, CANCELLED, FAILED, BLOCKED, RECOVERABLE`.

Terminal: `COMPLETED, CANCELLED, FAILED, BLOCKED` (no outgoing transitions).

```
CREATED -> PREFLIGHT -> QUEUED -> STARTING -> RUNNING -> VALIDATING -> COMPLETED
              |           |          |           |  \-> PAUSE_REQUESTED -> PAUSED -> QUEUED (resume = NEW attempt)
              |           |          |           |  \-> CANCEL_REQUESTED -> CANCELLED / FAILED
              |           |          |           \----> RECOVERABLE -> QUEUED (resume = NEW attempt) | FAILED | CANCELLED
              \-> BLOCKED \-> BLOCKED/CANCELLED/FAILED  \-> FAILED / RECOVERABLE / CANCEL_REQUESTED
```

The authoritative table is `electron/lib/modelstudio/state-machine.js`; `test/modelstudio-foundation.test.js` checks it.

Rules:

* A terminal state never changes, so it can never return to `RUNNING`. This is enforced twice: by the pure machine (`reachable()`
  from any terminal state never contains `RUNNING`) and by SQLite triggers on `training_jobs.state` and `job_attempts.state`.
* **Resume = a new linked attempt.** `PAUSED -> QUEUED` and `RECOVERABLE -> QUEUED` insert a new `job_attempts` row with
  `resumes_attempt_id` pointing at the previous attempt and `attempt_no + 1`. The old attempt row is never reopened.
* A job is bound for life to one dataset manifest hash and one base model (triggers forbid changing them). To change either, create a
  new job (`parent_job_id` can link it to the old one). A failed or blocked job is retried by creating a new job.
* Every transition is written to the hash-chained audit trail.
* PR 3: with the mock adapter a job now runs the whole machine for real (`QUEUED -> STARTING -> RUNNING -> VALIDATING -> COMPLETED`, `CANCEL_REQUESTED -> CANCELLED`, `RECOVERABLE -> QUEUED` resume as a new linked attempt, restart recovery). `PAUSE_REQUESTED`/`PAUSED` exist in the machine but have no worker support yet. Real adapters still end at `BLOCKED` (see [TRAINING_JOBS.md](TRAINING_JOBS.md)).

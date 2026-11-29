# Training jobs: control plane (PR 3)

**Control plane only.** The only worker is a deterministic **mock** that writes tiny test files. No real training runs, no model
weights are downloaded, no framework is installed. The production release gate stays BLOCKED. Everything below is application-level
supervision, **not OS-level isolation**.

## Pieces (`electron/lib/modelstudio/`)

| File | Role |
|---|---|
| `training-manager.js` | submit / prepare / schedule / supervise / cancel / resume / recover; verifies and registers outputs; structured logs |
| `approvals.js` | per-scope, single-use approvals bound to the exact job parameters; native confirmation |
| `resources.js` | measure the host (RAM, free RAM, CPU threads, free disk, accelerator) and refuse requests that exceed it or the user's budget |
| `worker-adapters.js` | adapter descriptors: `mock` (available) and `lora-bf16` (declared, **unavailable**) |
| `worker-mock.js` | the mock worker process (no model, no network) |
| migration 3 | approvals columns + triggers, job columns, `job_logs` (append-only), attempt heartbeat/pid/start_step |

The manager imports no process or network API. Processes start through an injected `launch()`: `main.js` supplies Electron's
`utilityProcess` (empty environment, fixed script), the tests supply `child_process.fork`.

## Submission flow

1. `jobPrepare(request)`: dataset integrity is re-verified, parameters are normalised and hashed (`paramsHash`), the adapter estimates
   its needs, the resource check runs, and, if it passes, one **pending approval per required scope** is created.
2. `approvalDecide({paramsHash, decision})`: a denial is recorded directly; a **grant requires a native confirmation dialog** whose text
   the main process builds from the *stored* parameters (the page cannot choose it or skip it). A grant lasts 30 minutes.
3. `jobCreate(request)`: re-computes the hash and needs a granted, unexpired, unused approval for every scope **for exactly those
   parameters**. Otherwise the job is recorded as `BLOCKED` with a code. On success the approvals are consumed (single use) and the job is queued.

Scopes: `model_download` (real adapters only; the mock has no weights), `training_data_access`, `subprocess_execution`,
`resource_budget`, `output_location`. The page supplies only an output **label** (`[a-z0-9-]{1,40}`); the folder is
`outputs/<label>` chosen by the main process; an existing folder is never written into. The page cannot supply a path, program,
environment, working directory or URL (schema + a second forbidden-key check).

Nothing is inherited from SovereignMind or SovereignClaw: they have no route to this code (tested by scanning their files).

## Outcomes the UI distinguishes

| Outcome | State / code | Meaning |
|---|---|---|
| Blocked: not enough resources | `BLOCKED` / `BLOCKED_RESOURCE` | host or budget cannot support it; nothing started |
| Blocked: approval missing | `BLOCKED` / `BLOCKED_PERMISSION` | an approval is missing, denied, expired, used, or for different settings |
| Blocked: not allowed | `BLOCKED` / `BLOCKED_POLICY` | forbidden option, or the output location exists |
| Blocked: model / not implemented | `BLOCKED_MODEL`, `BLOCKED_NOT_IMPLEMENTED` | real adapter without an approved model / without an implementation |
| Failed | `FAILED` / `OUTPUT_INVALID`, `BUDGET_DISK`, `TIMEOUT`, `WORKER_CRASH` (after 3 attempts), `LAUNCH_FAILED` | ran and did not finish; not resumable |
| Interrupted | `RECOVERABLE` / `WORKER_CRASH`, `HEARTBEAT_LOST`, `APP_RESTART` | can be resumed as a new linked attempt from the last **verified** checkpoint |
| Completed | `COMPLETED` | worker said done **and** the supervisor verified every output |

When several blockers apply the primary code is chosen POLICY > RESOURCE > PERMISSION > MODEL > NOT_IMPLEMENTED and all are listed.

## Supervision

* One worker at a time; others wait in `QUEUED`.
* The worker's messages are untrusted data: step numbers are range-checked, log lines are redacted and truncated, checkpoint names must
  match `ckpt-<n>.safetensors`. For each checkpoint the **supervisor** re-reads the file, recomputes the sha256, parses the safetensors
  header, checks the declared tensor sizes against the file size, and applies the disk budget, before registering it (`checkpoints`).
* On `done` the output folder must contain exactly the verified checkpoints and the final step; anything else is `OUTPUT_INVALID`.
* Heartbeat limit (any message counts), start timeout, wall-clock budget, cancellation with a grace period then a kill.
* Crash evidence is kept: an `evidence` log row with exit code, signal, kill reason, last step, last heartbeat, verified checkpoint count.
* **Restart recovery**: on start, jobs left in `STARTING/RUNNING/VALIDATING/PAUSE_REQUESTED` get a `recovery` evidence row and become
  `RECOVERABLE` (`APP_RESTART`); `CANCEL_REQUESTED` becomes `CANCELLED`; `QUEUED` jobs are started. A stored process id is **not**
  trusted or killed (it may belong to another program now); the mock exits by itself when its parent disappears.
* A resume re-checks resources first.

## Worker isolation: what is and is not true

True: separate process; empty environment; fixed program chosen inside the app; output folder chosen by the main process; the worker's
own writes are confined to plain file names in that folder; the supervisor re-verifies everything; no network code exists in the control plane or the mock.

**Not true / not established:** an operating-system boundary. The worker runs as the signed-in Windows user; nothing prevents a
malicious worker from touching other files that user can reach, or using the network. A real worker (PR 4+) would need a verified OS
boundary before any claim of isolation, and default-deny network must then be enforced by something stronger than a convention.

## Adapters

`worker-adapters.js` is the seam for local training frameworks (Qwen, Llama, DeepSeek families are all just base-model records; the
adapter decides how to fine-tune): `{ id, available, real, script, requires[], needs, estimate(params) }`. `lora-bf16` is declared with
planning estimates (32 GB RAM, 40 GB disk, 24 GB GPU) consistent with `capability.js`, so a request for it is correctly refused on this
Ryzen 7 / 32 GB / integrated-graphics machine. Adding a real framework later means adding an adapter plus its worker, not changing the manager.

## Known limits

Single concurrency; no pause (the state exists in the machine but no UI/worker support); no remote training; resource estimates for the
real adapter are planning figures, not measurements; disk budget is checked on registered checkpoints (a hostile worker could write
unregistered bytes until the supervisor looks, then the job fails but the bytes were written); heartbeat/timeouts are wall-clock; a
resumed mock job restarts from the last checkpoint, not mid-step.

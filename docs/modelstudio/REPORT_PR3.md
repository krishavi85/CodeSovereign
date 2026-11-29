# Sovereign Model Studio, PR 3: training job control plane (report)

Control plane only. **No real training ran, no model weights were downloaded, no framework was installed.** The only worker is a
deterministic mock. Local commit only; nothing pushed or merged; PR #17, Windows security settings and the SovereignMind /
SovereignClaw boundaries were not touched. The production release gate stays BLOCKED. Design: [TRAINING_JOBS.md](TRAINING_JOBS.md).

Terms: **Demonstrated** = executed in the real (packaged) app on this machine; **Tested** = repository tests on throwaway fixtures
with a real separate worker process; **Not done** = stated plainly below.

## Verdict per phase

| Phase | Verdict | Evidence |
|---|---|---|
| 1 Control plane (persistent jobs, validation, scheduling, cancel, restart recovery, progress, structured logs, verified output registration) | **PASS (mock worker)** | Tested end to end with a real child process: queue, single concurrency, cancel (running and queued), progress, loss metrics, checkpoints verified and registered, crash -> RECOVERABLE -> linked resume, 3-attempt limit, heartbeat loss, time budget, restart recovery incl. a queued job started after restart and a CANCEL_REQUESTED job ending CANCELLED. Demonstrated in the packaged app: a job ran to COMPLETED. |
| 2 Resource management | **PASS** | Measured RAM / free RAM / threads / free disk / accelerator; refusals tested for RAM budget, step budget, low disk (statfs stub), low free memory, resume on a starved host. The real LoRA adapter is refused on this host (`BLOCKED_RESOURCE`: no CUDA GPU with 24 GB; "a Ryzen 7 CPU with 32 GB RAM is not a substitute"). Limit: real-adapter figures are planning estimates. |
| 3 Permission and approval system | **PASS (one caveat)** | Five scopes, bound to the exact parameter hash, single-use, 30-minute expiry, DB triggers keep them as evidence; grant only through a native dialog built from stored parameters (tested: declined = nothing granted, no dialog = impossible, page cannot add fields). Caveat: see "native dialog" below. |
| 4 Worker isolation | **CONDITIONAL PASS (design + supervision only)** | Separate process, empty environment, fixed program, main-chosen output folder, worker-side write confinement, supervisor re-verifies outputs. **No OS-level boundary exists or is claimed.** |
| 5 Backend architecture | **PASS** | Framework-neutral manager; adapter descriptors (`mock` available, `lora-bf16` declared, unavailable); launcher injected (no process/network import in the manager: tested). No weights, no download code. |
| 6 Application integration | **PASS (unit-tested view; partly demonstrated)** | Training Jobs panel: prepare, approvals, start, jobs table with distinct labels for Blocked: resources / Blocked: approval missing / Failed / Completed / Interrupted, progress bars, cancel/resume, details (settings, estimate, attempts, verified outputs, log). Escaping and "no path/program field" tested. In the packaged app the screen opened with the mock banner; its job list was stale in that run (see below), fixed afterwards and covered by a unit test only. |
| 7 Acceptance | **PASS** | targeted suites + full regression (below) |

## Demonstrated in the packaged app (unpacked build, throwaway profile seeded with a dataset)

* Submit without approval -> `BLOCKED_PERMISSION` (four scopes missing); nothing started.
* `jobPrepare` -> four pending approvals, resource check ok.
* `approvalDecide(granted)` opened the **native dialog**; the call stayed pending for about 12 s (it was not auto-granted) and then
  returned `granted`. **I did not click it**: my UI Automation attempt could not locate the dialog, so someone else (most likely you)
  answered it. I cannot independently prove who. The decline/no-dialog paths are covered only by tests.
* Submit with approval -> QUEUED -> COMPLETED, 20 mock steps, 4 verified checkpoints on disk, 1 attempt, logs readable; the mock ran as an
  Electron utility process started from inside `app.asar`.

## Tested (modelstudio-trainjobs, 127 checks; plus ipc/UI +14)

Prepare/approvals/blocks (missing, denied, declined, expired, changed parameters, single use, DB triggers); complete job with sha256-checked
outputs and valid safetensors headers; queue + cancel; crash + evidence + resume + give-up; hang (heartbeat), timeout, corrupt output, extra
file, disk overflow, escape attempt (worker confinement), forged worker messages (traversal name, absurd progress, secret in a log line);
restart recovery; resource exhaustion; invalid datasets (unknown, sealed, tampered), unauthorised destinations (nine bad labels by controller
and schema), forbidden options (`trust_remote_code`, executable, script, command, env, cwd, a program as adapter); IPC round trip; static
checks (no network/process code in the control plane, no reference from agent code).

Full suite (`node test/run.js`, final tree, nothing else running): **6032 passed, 0 failed** (5893 before PR 3). `modelstudio-trainjobs` was run 3 times in a row with the other Model Studio suites (505 checks at that point, all passed); the new job tests use real processes and timing, so treat them as the most likely to be load-sensitive.

## Not done / unresolved

* **Native folder picker** (PR 2): still no manual click-through; I cannot complete it myself.
* Real training, any framework adapter, any model download: not started, by design.
* **No OS-level isolation**; default-deny network is a design rule, not enforced for a worker process.
* Native approval dialog: not driven by me; who answered in the packaged run is unproven (see above).
* Packaged app: restart recovery and cancel were tested in Node only, not in the packaged build; a true version-to-version installer upgrade is still untested; the UI jobs list was not re-verified in the packaged app after the refresh fix.
* Pause/resume-from-pause: states exist, no worker support. One worker at a time. Wall-clock timeouts only.
* Disk budget is enforced on verified outputs; a hostile worker could write unregistered bytes before it is stopped.
* Future agent-to-Studio requests (SovereignMind/SovereignClaw asking for dataset preparation, jobs, evaluations) are not built; when built they need their own authenticated interface and approvals.

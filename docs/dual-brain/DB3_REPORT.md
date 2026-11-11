# DB-3: shared compute lease, bounded waiting, measured footprints, restart safety (report)

Branch `feat/dual-brain-db3` (from `feat/dual-brain-db2` @ `f39e08c`). Local only; nothing pushed or merged; PR #17 untouched.
**Scope note:** DB-0 listed "approval to start a managed Ollama process" for DB-3. I did not add one: the application still never starts, stops or configures the model server (no process spawn anywhere in Dual-Brain); it only asks the running server to unload a model it loaded itself and confirms it. Starting the server is a separate privilege I left unbuilt.

## What changed
| Part | Behaviour |
|---|---|
| One lease authority | `electron/lib/modelstudio/compute-lease.js` (moved out of Dual-Brain; `dual-brain/lease.js` re-exports it). **Model Studio's training manager now takes it** (`claimSync`, kind `training`) before a worker starts and releases it on completion, failure, cancel, kill and shutdown. A training job and a model generation can no longer overlap. |
| Queueing | A training job that cannot get the lease stays `QUEUED` (reason in its log) and starts by itself when the lease is free. A model generation may wait a bounded time (`leaseWaitMs`; 30 s in the application, 0 in tests unless set) instead of failing at once; after that it is `blocked (LEASE_BUSY)` and can be re-approved. |
| Restart safety | Only leases older than the current process are released at start-up; a lease of this process is never released by another component initialising mid-job (tested). |
| Measured footprints | While a model is loaded the server's own report (`/api/ps`) gives its size; the maximum seen is stored (`model_footprints`, migration 9). Admission then uses the measurement + 15 % instead of my registered guess; the lease event says `measured` or `registered`; the models list shows it. A measurement is an observation, not a permission. |
| Transient server failure | One retry per generation after a dropped connection or broken stream, only once the server answers `/api/version` again, never after a cancel; journaled as `brain.retry`. |

## Tests (new: 21 checks, `test/dualbrain-lease.test.js`; `dualbrain-*` total 231; `modelstudio-trainjobs` 127 and `modelstudio-foundation` 102 still pass)
A running mock training job (real separate process) holds a training lease and blocks a generation (no request to the model); the lease is released at completion and after cancel; a bounded wait lets a generation run after the job, and the lease log never overlaps; a queued job waits while a generation holds the lease and starts after the release; stale-lease recovery vs a live lease; measured footprint stored, shown, replaces the estimate and blocks a run that the guess would have admitted; one retry after a mid-stream drop, no retry after cancel.

## Not done / limits
* `gpt-oss:20b` is still unrun (blocked by admission on 14.7 GB free); its footprint therefore remains my estimate. The first time it runs it will be measured automatically.
* Training admission has no memory check (the only worker is the mock); a real worker will need one. No process control of the model server (see scope note). Proposals only, no OS isolation, no UI (DB-5). Release gate **BLOCKED**.

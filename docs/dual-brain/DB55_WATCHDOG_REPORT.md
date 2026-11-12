# DB-5.5: in-flight memory watchdog (closes condition C1 of the DB-5.4 review)

Branch `feat/db55-watchdog` (from `ab7eb6d`). Local only; nothing pushed or merged; PR #17 and Windows security settings untouched. **Production release gate: BLOCKED.**

## The problem (DB-5.4 finding C1)
Admission checks memory once, when a model is acquired (free >= estimate + 4096 MB floor). In the 32-run real evaluation free memory fell below the floor in 7 runs (lowest 2.76 GB) because other applications grew while a model was loading or generating. Nothing in the app could react.

## The change (`electron/lib/dual-brain/controller.js`, `callBrain`)
* Real-model calls only (mock brains are not watched). While the model loads and generates, free memory is sampled every second (same source as admission: `deps.measureFreeMb`, default `os.freemem`).
* **Sustained** below the floor (2 samples in a row, never a single blip) trips the watchdog: a `brain.watchdog` event is recorded (model, free MB, floor), the generation request is aborted, the existing `finally` unloads the model (confirmed by the server's own report) and releases the lease, and the run becomes **BLOCKED** with `BLOCKED_RESOURCE` and the reason. It is never a forced continuation and never "failed"; after approval the same run can be started again.
* A **user cancel stays a cancel** even if memory is low at that moment. Timer and abort listener are removed in every exit path.
* No new IPC, no new privilege; the watchdog can only abort, unload and block.
* Test-only knobs (`deps.watchdogMs`, `deps.watchdogSamples`, `deps.watchdog=false`) are not reachable from the page or main.js.

## Evidence
* Tests (fake Ollama, injectable free-memory source): memory sustained below the floor during generation -> BLOCKED with the reason, request aborted, model unloaded, lease released, nothing stored, no verdict; the same run is approved again and ends VERIFIED; two low samples with three required do not trip; healthy memory never fires it; a user cancel is not relabelled. Dual-Brain suites 361 passed. **Full repository suite: 7022 passed, 0 failed.**
* **Live, real model, real memory pressure** (`scripts/dual-brain/watchdog-live.js`, evidence `docs/dual-brain/evidence/db55-watchdog-live.json`): a real run (qwen2.5:7b-instruct planner, qwen3.5:9b coder) was started; while the coder was generating, a real 8.8 GB memory ballast pushed free memory from 12.1 GB to 3396 MB. The watchdog tripped **1.26 s** later, the generation was aborted, the model was unloaded (confirmed), the lease released, the run was BLOCKED with `free memory fell to 3396 MB, below the 4096 MB floor, while qwen3.5:9b was generating; the model was unloaded and nothing was forced`, no patch was stored. With the ballast released (free memory back to 18.9 GB) the same run was approved again and **completed VERIFIED**, nothing left loaded, no lease active, audit chain intact. The step approval is a stand-in for the native dialog (a script cannot press Approve).

## What the first two live attempts taught (kept as evidence)
* `db55-watchdog-live-attempt1.json` and `...attempt2-harness-held-memory.json`: the watchdog tripped correctly each time, but the resume step never ran. I first blamed other applications. That was wrong: **my own test script kept the ballast** (dropping the references does not return memory until a garbage collection), so free memory stayed near 10 GB and the admission check, correctly, kept refusing for 30 minutes. The script now forces a collection (`node --expose-gc`), which fixed the third attempt. The same flaw existed in the DB-5 ballast test; it passed there only because a collection happened to run.

## Limits (not closed)
* **Detection takes about 1-2 s**, and a model can take several GB in that time; the floor is defended by reaction, not prevention. A sudden allocation larger than the remaining headroom can still push free memory lower before the abort lands (lowest seen in the live test: 3396 MB).
* The margin on admission itself was **not** enlarged (+15% on the measured footprint). The evidence says outside growth dominates, which the watchdog handles; a configurable extra margin is still an option.
* Only Dual-Brain generations are watched. **The native agent's model use and Model Studio training are not** (condition C2 remains open: the native agent does not take the compute lease).
* Free memory is the OS's "available" figure on a shared machine; a legitimate heavy neighbour will block runs, by design.
* One machine, one model pair, one induced scenario.

## Effect on the DB-5.4 recommendation
C1 is **closed for Dual-Brain's own generations** (mechanism implemented, tested, and demonstrated with a real model). The DB-5.4 recommendation stays **CONDITIONAL PASS**; the remaining conditions are C2 (native agent and the compute lease), C3 (apply-time path re-validation), C4 (verifier labelling), C5 (OS isolation), C6 (independent review), C7 (gpt-oss:20b unproven), C8-C9 (natural malformed output, classification deny-list). The release gate stays BLOCKED.

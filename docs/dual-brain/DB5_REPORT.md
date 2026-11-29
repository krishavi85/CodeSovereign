# DB-5: resource-aware Dual-Brain acceptance on the real machine (report)

Branch `feat/db5` (from tag `db4-sale4-verified` = `67d121e`). Local only; nothing pushed or merged. No application code changed: this milestone is measurement and acceptance (`scripts/dual-brain/db5-acceptance.js`, evidence `docs/dual-brain/evidence/db5-acceptance.json`). Release gate: **BLOCKED**.

Machine: Ryzen 7 5700U, 16 threads, 32 GB, no GPU, Ollama 0.40.16. Real models, real memory, the app's own shared lease for admission. Planner `qwen2.5:7b-instruct`, coder `qwen3.5:9b`. The only stand-in is the human run approval (a script cannot press the native Approve button; the dialog itself is covered by the packaged checks). `gpt-oss:20b` was **not loaded** and no check was bypassed.

## S1. Three real end-to-end runs, one model in memory at a time
| Goal | Result | Time | Notes |
|---|---|---|---|
| hello file | **verified** (independent verifier pass), 0 repairs | 74 s | plan handed to coder, patch proposal hashed |
| add function | **failed: CONTRACT_VIOLATION**, 0 repairs | 69 s | a model output was rejected by the strict contract; the run ended without using its repair budget |
| slugify function | **verified**, 0 repairs | 99 s | |
| add function, rerun (db2-live harness) | verified | 163 s | same goal, same models: so the failure is intermittent |

* Handoffs: every run produced a plan artifact (Brain A) and a patch proposal (Brain B) with recorded hashes, then a verifier verdict; task rows show planner done, coder done/failed.
* Sequencing: the once-a-second sampler (382 samples over the whole script) never saw more than **one** model loaded; after every run nothing was left loaded and no lease was left active.
* Quality finding: **3 of 4 runs verified; one run died on a rejected model output.** The failure did not consume a repair, and nothing retries it. The reason text of that rejection was not captured (the evidence keeps event kinds, not details), so the cause is unknown; treat "malformed coder output is a hard failure" as an open defect (DB-5.1: capture the rejection reason and let a rejected output use the repair budget).
* Admission used the measured footprints it learned (qwen2.5 5218 MB, qwen3.5 6154 MB) times 1.15 after the first run, instead of the registered 5500/7000.

## S2. The second model cannot load (real memory pressure, then recovery)
A real 7168 MB memory ballast brought free memory to 10587 MB: enough for the planner (needs 9596) but not for the coder (needs about 7078 +4096). Result: the planner ran and finished (plan produced, model unloaded, lease released), the coder was refused, and the run went to **blocked** with `BLOCKED_RESOURCE: needs about 7078 MB but only 10569 MB is free (4096 MB are always kept for the rest of the computer)`. Not failed, nothing forced, no model loaded afterwards, no lease left. After the ballast was released the **same run was started again and verified**. Restarting a blocked run asks for approval again (`NOT_APPROVED`), by design.

## S3. Context size against real memory (qwen3.5:9b)
| num_ctx | Loaded size | Free memory while loaded |
|---|---|---|
| 2048 | 5835 MB | 4847 MB |
| 8192 (what Dual-Brain uses) | 6153 MB | 4683 MB |
| 16384 | 6425 MB | 4420 MB |
| 32768 | 6969 MB | **3966 MB (below the 4096 MB floor)** |

* The app pins `num_ctx` at 8192, so its admission figure (measured 6154 MB +15%) matches reality. Raising the context to 32k would breach the floor on this machine from 11.4 GB free; **do not raise it without recomputing admission.**
* My own harness breached the floor at the 32k step (its guard checked free memory before the load, not after). That was the only point at which free memory fell below 4096 MB (script minimum 3996 MB); it affected only the test, not the app, and was recovered (unload confirmed, 11.4 GB free again). The guard should project the load before doing it.

## S4. gpt-oss:20b
Not loaded. At the free memory measured at the end (11443 MB, other applications had grown) the check needs 18096 MB: short by 6653 MB. Earlier in the session it was short by only 151 MB, which shows how much the answer moves with whatever else is open. Its real footprint is still unmeasured, and a successful load would not prove stable inference. Sequential operation does not help, because this model alone is the constraint.

## Conclusions
* Supported by evidence: the two-model workflow runs **sequentially** on this machine with qwen2.5:7b-instruct + qwen3.5:9b, about 70-100 s per small task, one model resident at a time, with confirmed unloads, a correct BLOCKED state under memory pressure and a working restart.
* Not supported: any claim for gpt-oss:20b + qwen3.5:9b, response quality beyond three tiny single-file tasks, or reliability (1 of 4 runs failed on malformed output).
* Remaining before this configuration can be called acceptable: DB-5.1 (rejected-output reason + repair), a projected-load guard in the benchmark harness, closing applications until the gpt-oss check passes and then one supervised load with the floor watched, and everything on the release-blocker list (OS isolation, integration, signing).

## DB-5.1: a malformed coder answer is repairable (fix)
* Change (`electron/lib/dual-brain/controller.js`): when the coder's answer is rejected by the output contract **only for shape reasons** (missing field, wrong type, empty list) and repair budget is left, the reason is recorded (`brain.repair` event, `after: OUTPUT_REJECTED`), one repair is spent, and the coder is asked again with the reason as feedback; the retry passes the same contract and the independent verifier. Anything that looks like a policy violation (unknown property such as a verdict or tool request, unsafe path, oversize) is **never** retried: the run fails at once as before (an existing test caught a path-escape being briefly retried; the rule was narrowed).
* Tests (fake Ollama): malformed-once ends verified after one repair with the reason recorded; a coder that always answers malformed stops at the repair limit and fails; repair limit 0 means no retry; a hostile answer is not retried. Also fixed a flaky lease test (it checked for no leases the moment a job completed; it now waits for the release).
* Full suite: **6964 passed, 0 failed**.
* Real models, add-function goal, three more runs (`docs/dual-brain/evidence/db51-live-*.json`): **3 of 3 verified**, 0 repairs, nothing left loaded, no lease left. None of the three produced a rejected answer, so the new repair path was exercised only against the fake server, not against a real malformed answer; the original failure is intermittent and its reason text was never captured. From now on the reason is recorded in the event log.

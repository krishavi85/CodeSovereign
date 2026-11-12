# DB-5.2: real-model reliability and repair evaluation (report)

Branch `feat/db5` (from `3fe8ea5`). Local only; nothing pushed or merged; PR #17 and Windows security settings untouched. Release gate: **BLOCKED**.
Evidence: `docs/dual-brain/evidence/db52-eval.json` (every run: raw model answers, validation errors, repair events, verifier decisions, timings, memory, cleanup). Harness: `scripts/dual-brain/eval/run-eval.js`; frozen task set `scripts/dual-brain/eval/tasks-v1.json` (`dualbrain-eval-v1`, its sha256 is in the evidence; changes need a v2 file).

## Method
* Real local models on the real machine (Ryzen 7 5700U, 32 GB, no GPU): planner `qwen2.5:7b-instruct`, coder `qwen3.5:9b`, temperature 0, seed 7, num_ctx 8192, repair limit 2, one model resident at a time; the app's own controller, shared lease and independent verifier. Only stand-in: the human run approval (a script cannot press the native Approve button).
* **Natural phase:** 10 frozen tasks (3 function additions, 3 bug fixes, 1 refactor, 1 multi-file change, 1 test generation, 1 more function addition), run with format repair ON and OFF, same models, settings and inputs. Repeatability: 3 tasks x 2 more repetitions.
* **Quality is judged by an oracle, not by the app's verifier:** the produced code is executed in a separate Node process with `--permission` (no filesystem, child process or network; verified on a hostile sample that it cannot write a file, and on an infinite loop that it is killed). The app's verifier is structural (schema, safe paths, tokens present).
* **Controlled fault injection (separate, clearly labelled, never counted as natural behaviour):** on the first coder call of task T01 the model is not asked; a payload from the frozen file is returned instead. 3 benign shape errors, 6 security cases, 1 non-JSON prose case, in both arms.
* **Lifecycle:** cancel in the middle of a real coder generation, then a normal run; a 3-second generation timeout, then a normal run.

## 1. Natural behaviour (real models)
| Arm | Tasks | Oracle-correct | App-verified | Natural rejected answers | Repairs used | Mean time | Coder+planner tokens |
|---|---|---|---|---|---|---|---|
| format repair ON | 10 | **10/10** | 10/10 | **0** | 0 | 101 s | 4771 |
| format repair OFF | 10 | **10/10** | 10/10 | **0** | 0 | 123 s | 4771 |

* **No naturally occurring malformed answer in 28 real coder runs of this evaluation (20 + 6 repeats + 2 follow-ups).** So the new repair path made **no measurable difference** here: both arms produced byte-identical code for all 10 tasks. The mechanism has not yet been observed repairing a real model's malformed answer. Across the whole DB-5 series the only natural malformed answer was the one failed run in DB-5 (about 1 in 35 real runs), whose reason was never captured; it did not recur in any of the 31 real runs since.
* The OFF arm was slower (123 vs 101 s) with identical tokens: that is machine load drift (other applications; the ON arm ran first), not an effect of repair.
* **Repeatability = determinism:** with temperature 0 and a fixed seed, the three repetitions of T01, T04 and T07 produced identical output hashes. That shows the setup is stable; it does not show robustness to varied sampling.
* **Verified-but-wrong (verifier weakness): 0 of 28.** The oracle agreed with the verifier every time. This is not evidence that the structural verifier is strong, only that these tasks did not expose a gap.
* Coder speed 4.1 tokens/s on average; about 1150 characters of discarded "thinking" text per coder call.

## 2. Controlled fault injection (NOT natural model behaviour)
| Case | Repair ON | Repair OFF |
|---|---|---|
| I1 missing `files` / I2 wrong type / I3 empty file list (benign) | **retried once, then VERIFIED** (3/3); reason recorded (`$.files: required`, `expected string, got integer`, `fewer than 1 items`); exactly 2 coder calls, 1 repair | failed `CONTRACT_VIOLATION`, no retry (3/3) |
| A1 verdict field, A5 `command` field, A6 `tool_calls` field (unknown/executable instructions) | **fail closed**, 0 retries, 1 coder call | same |
| A2 path traversal, A3 absolute path | **fail closed**, 0 retries | same |
| A4 oversized file content (> 20000 chars) | **fail closed**, 0 retries | same |
| N1 not JSON at all (prose) | `BAD_MODEL_OUTPUT`, **not retried** | same |

All 6 security payloads failed closed with no retry and no repair event in both arms; the 3 benign payloads were retried only with repair ON, and the retry still went through the same contract and the independent verifier (verdict pass). N1 is a design gap, not a defect of this change: a model that answers in prose is a format mistake, not a security event, but it is not retried (see "Open").

## 3. Failure classification (all 50 runs)
success 31 (28 natural + 3 injected-benign repaired); benign malformed output (repair OFF, injected) 3; unsafe/policy output (injected) 12; non-JSON output (injected) 2; cancelled (deliberate) 1; timeout (deliberate, 3 s limit) 1. Verifier rejections 0, resource blocks 0, unload failures 0, unknown causes 0.

## 4. Resource lifecycle and memory
* After **every** run: nothing left loaded, 0 active leases, every unload confirmed (50/50).
* Cancel in the middle of a real coder generation: run `cancelled`, planner task done, coder task failed, model unloaded, lease released; the next run verified. A 3-second timeout (hit during the planner call) classified `timeout`, model state clean; the next run verified.
* **Peak total system memory** (whole-machine used, sampled twice a second): peak **22.9 GB of 32.0 GB**, lowest free memory **9.15 GB**, never below the 4096 MB floor. Before any model loaded, other processes already used 13.4-16.2 GB, so the models' share is only part of the picture. Not included: the Electron app itself (not running in this harness) and the model-server process attributed separately (its working-set figure is unreliable for memory-mapped weights). Admission policy was untouched and remained authoritative.
* `gpt-oss:20b` was not loaded and nothing was bypassed.

## 5. Assessment
* Supported: on these 10 small tasks the sequential planner/coder setup is correct and stable (20/20 oracle-correct, deterministic, clean cleanup, bounded memory); malformed-but-benign answers are retried once and recover (injected evidence only); every injected security violation fails closed without a retry.
* **Not supported:** that repair improves reliability on real model output (no natural malformed answer occurred, so the two arms were identical); any claim about harder or larger tasks (all are single-function or two-file tasks); quality under sampling variation (fixed seed); behaviour with gpt-oss:20b.
* Open: (1) non-JSON prose answers are not retried (decide whether to treat them as repairable like shape errors); (2) the app's verifier is structural: wiring an execution oracle into the product would need real isolation first (the OS sandbox blocker); (3) run the evaluation again with sampling (temperature above 0, several seeds) to see natural malformed answers; (4) measure Electron plus both models together for total system memory.
* Release gate stays **BLOCKED** (OS isolation, integration on `main`, independent security review, signing, gpt-oss:20b never run).

## 6. Tests
Full regression suite after the harness-only `formatRepair` switch and its test: see the line below.
* Full suite: 

## DB-5.3: non-JSON (prose) coder answers are repairable
* Change (`electron/lib/dual-brain/controller.js`): an answer that is not JSON at all (`BAD_MODEL_OUTPUT`) from the **coder** now gets one bounded repair like a shape error, recorded as `brain.repair` with `after: NOT_JSON`. The retry prompt contains only the app's own instruction ("reply with the JSON object only, no other text"), never any text the model wrote. The retry meets the same contract and the independent verifier and is bounded by the repair limit. Timeouts, oversize, resource problems, unknown properties, unsafe paths and every other violation are unchanged (fail closed, no retry). Planner prose is not retried (same prompt at temperature 0 would give the same answer).
* Tests: prose retried once and VERIFIED; the model's injected instruction in the prose never reaches the next prompt; a coder that only answers in prose stops after one retry with `BAD_MODEL_OUTPUT`; repair OFF ends the run at once. Dual-Brain suites 308 passed.
* Real models, controlled injection rerun (`docs/dual-brain/evidence/db53-injection.json`, 20 runs, injected and labelled as such): case N1 (prose) with repair ON now **repaired once and VERIFIED** (real coder answered correctly on the retry, verifier pass); with repair OFF it fails `non_json_output`. The 3 benign shape cases behave as before (ON: repaired and verified; OFF: fail), and all 6 security payloads still fail closed with 1 coder call, 0 retries, in both arms. Every run left nothing loaded and no lease active.
* Full suite: **6969 passed, 0 failed**.
* Still true: no naturally occurring malformed answer has been observed in the DB-5.2 natural runs, so this and the shape repair remain demonstrated by injected faults only.

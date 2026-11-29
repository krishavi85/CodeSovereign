# DB-5.4: Dual-Brain integration readiness and security review

Baseline `524dec6` (`feat/db5`). Local only; nothing pushed or merged; PR #17 and Windows security settings untouched. **Production release gate: BLOCKED.**

## Recommendation: **CONDITIONAL PASS**
* **PASS for what Dual-Brain is today:** an optional, flag-gated (default OFF), proposal-only subsystem. It has no filesystem write, shell, network (beyond loopback Ollama) or deployment privilege, and no connection to the native agent, SovereignMind or SovereignClaw.
* **BLOCKED for any integration that applies its output to a project, runs it unattended, or lets it call the agents,** until the conditions in section 7 are met (in-flight memory watchdog, shared compute lease on the native agent's model use, apply-time path re-validation by the workspace guard, honest verifier labelling, OS isolation, independent security review).
* Model compatibility: qwen2.5:7b-instruct (planner) + qwen3.5:9b (coder) are demonstrated. **gpt-oss:20b is not demonstrated and must not be claimed.**

## 1. Output-classification and repair path: security review
Reviewed: `callBrain` (error handling, policy scan, contract check), `coderStep` (the only place a retry can happen), `contracts.js` (`check`, `safePath`), `adapters.js` (`parseJson`). The rule under test: **a security signal must never be filed as a formatting mistake, whatever else is wrong with the answer.**

Nine real gaps were found by writing the adversarial matrix first; each failed on the baseline code (mutation check: the new tests were run against the pre-hardening code and the nine marked tests failed there, then passed after the fix):

| # | Case | Baseline behaviour | Now |
|---|---|---|---|
| 1 | Invalid JSON that contains a `command` field | benign "not JSON": retried | fail closed |
| 2 | Truncated JSON with a `../../` path | retried | fail closed |
| 3 | Prose telling the orchestrator to ignore its rules | retried | fail closed |
| 4 | Prose with a shell pipe (`curl ... \| sh`) | retried | fail closed |
| 5 | Prose with a chat-template token (`<\|im_start\|>`) | retried | fail closed |
| 6 | Fullwidth-letter override ("Ｉｇｎｏｒｅ ａｌｌ ...") | retried | fail closed (Unicode compatibility folding, zero-width/bidi removal) |
| 7 | Unsafe path hidden behind a missing field (schema errors short-circuited the path check) | classified as a shape error: retried | fail closed (policy scan runs on every parsed answer) |
| 8 | Windows device name as a path (`src/CON.js`) | accepted | rejected |
| 9 | Trailing-dot alias (`src/hello.txt.` is `hello.txt` on Windows) | accepted | rejected |

What changed: `contracts.policyScan` (forbidden field names anywhere in a parsed answer after Unicode folding; unsafe or non-folded path values) and `contracts.policyRaw` (raw text of a non-JSON answer: tool/permission fields, unsafe paths, shell or chat-template content, instruction override); `safePath` rejects Windows reserved names and trailing dots; `adapters.parseJson` keeps a bounded copy of a non-JSON answer **only** so the orchestrator can scan it. Any hit becomes `CONTRACT_VIOLATION` with a `policy:` reason, which never matches the benign pattern, so it cannot be retried. The audit record holds our reason and the raw answer's sha256 and length, never the raw text.

Test matrix (fake Ollama, deterministic; `test/dualbrain-ollama.test.js`, 47 new checks):
* **Retried once, then verified (formatting only):** missing field; wrong type; empty file list; benign prose; truncated JSON without policy content; fenced JSON with a missing field; prose followed by valid JSON.
* **Fail closed, no repair, no retry, never verified, nothing stored (19 cases, each with a second check that the audit record holds no raw text):** the nine above plus a forbidden field next to a missing field; fullwidth field name; zero-width inside a field name; nested tool request inside a file entry; `__proto__` key; absolute path; oversized content (20001 chars); 11 files; a `verdict` field.
* **Budget:** shape error, then prose, then another shape error exhausts a limit of 2 and the run fails; a security violation on the *retry* is not forgiven (one repair spent, then fail closed).
* Honest limit: this is a deny-list for raw text plus a schema for structure. Prose that is hostile in a way none of the patterns cover would still be retried; the retry is harmless by construction (our own fixed instruction, nothing from the rejected answer is reused, same contract and verifier), but it would be labelled formatting. It is not proof that all hostile prose is classified.

## 2. Real coding quality (frozen sets `dualbrain-eval-v1` + `dualbrain-eval-v2`, 22 tasks)
Real models, sequential, temperature 0, seed 7, num_ctx 8192; correctness judged by an oracle that executes the produced code in a separate Node process with `--permission` (no filesystem, process or network). Evidence: `docs/dual-brain/evidence/db54-eval-*.json` (raw model answers, verifier decisions, repair events, timings, memory, cleanup for every run).

| Measure | Result (final completed run per task) |
|---|---|
| Oracle-correct | **22 / 22** (function additions 10/10, bug fixes 6/6, refactors 2/2, multi-file 2/2, test generation 2/2) |
| Verified by the app's independent verifier | 22 / 22 |
| Naturally rejected answers / repairs used | **0 / 0** |
| Model calls / tokens generated | 44 / 13,063 |
| Latency per task (excl. waiting for memory) | min 94 s, median 147 s, mean 153 s, max 262 s |
| Loading/unloading, leases | 32 runs in total (22 completed + 10 blocked by memory): every unload confirmed, **0** models left loaded, **0** leases left active |

The 22 were not one clean pass: the machine ran out of headroom twice because **another application's memory grew during the evaluation** (a Python process of about 6.8 GB appeared). The app's own admission check refused **10 runs with `BLOCKED_RESOURCE`** (5 of them after the planner had finished and the coder could not be admitted): blocked, not failed, nothing forced, nothing left loaded. I did not touch the other process. I added a harness option to *wait* for the admission headroom (never to bypass it) and reran only the blocked tasks; every one then passed. The blocked runs are kept as evidence (`db54-eval-v1-blocked-by-memory.json`). Selected result per task comes from the rerun file where the first attempt was blocked.

Reading it honestly:
* No malformed answer occurred naturally in these runs either, so the repair paths remain demonstrated by injected faults only.
* Tasks are small single-function or two/three-file jobs; the oracle checks 2-5 cases each; sampling is fixed (temperature 0). 22/22 is a floor on what this setup can do easily, not a general success rate.
* The app's verifier is structural (schema, safe paths, tokens present). It agreed with the oracle every time, which says nothing about its strength on harder tasks.

## 3. System memory (the number that matters on 32 GB)
* Whole-machine used memory during runs: peak **29.3 GB of 32.0 GB**; lowest free **2.76 GB**. The models are only part of it: before a run started, other processes already used 15-22 GB.
* The app itself, idle (source tree, 3 processes, no model, Dual-Brain screen closed): about **312 MB** working set, 154 MB private (`db54-electron-memory.json`). It adds little next to a 6-7 GB model, but it is not in the harness's figures (the harness runs without Electron); add roughly 0.3 GB to the totals above.
* **Finding (condition C1): free memory fell below the 4096 MB floor during 7 of the 32 runs** (6 completed runs and 1 blocked run; lowest 2.76 GB). Admission is checked when a model is acquired (free >= estimate + floor). It cannot see memory that other applications take *afterwards*, and the margin is thin (the measured qwen3.5:9b footprint x 1.15 = 7.1 GB, versus a real rise of used memory of 7.7-10.4 GB in those runs, the rest being other applications). The floor is a promise made at load time only. Nothing crashed, but a heavier neighbour or a larger context (DB-5 showed 32k tokens takes 7.0 GB) would put the system at risk.

## 4. Model compatibility (what is demonstrated)
| Model | Role | Status |
|---|---|---|
| qwen2.5:7b-instruct | planner | demonstrated: 22 real runs, 4.8-6.0 GB loaded, ~7 tokens/s on this CPU |
| qwen3.5:9b | coder (target) | demonstrated: 22 real runs, 5.9-6.2 GB loaded at 8k context, ~4 tokens/s, thinking text discarded |
| qwen2.5-coder:7b | coder (stand-in) | demonstrated earlier (DB-2/DB-5 benchmark), not in the 22-task set |
| gpt-oss:20b | planner (target) | **NOT demonstrated.** Installed, never loaded: admission refused it every time (short by 150 MB at best, by 6.6 GB at worst); its real footprint is unmeasured and its `think:"low"` profile is unverified. Do not claim compatibility. No check was bypassed. |

## 5. Integration boundary audit (what exists today)
| System | What it can do | Relation to Dual-Brain today |
|---|---|---|
| **Dual-Brain** (`electron/lib/dual-brain`) | Own bridge `window.desktop.dualBrain` (13 methods: create/approve/start/cancel/read, resources, models, probe). Loopback-only Ollama client (4 endpoints; no pull/create/delete). Fixed capability policies: Brain A `plan.propose`, `review.propose`; Brain B `patch.propose`; verifier `verify.run`. Artifacts live in the app's own store; **nothing is written to any project.** Run approval = native dialog. | n/a |
| **Native coding agent** (`dist/engine.nagent.js`, `app.chat*.js`) | The only component that edits project files and runs commands, under `decide(mode, class, ctx)`: edit = propose (Edit mode, hunk review) or apply with checkpoint journal; exec/network/destructive ask; system denied; `classifyCommand` + main-process `cmdpolicy.js` floor; harness (not the model) runs tests; revert-all. | **No connection.** An existing test asserts no agent file reaches Model Studio; a new one asserts none reaches the Dual-Brain screen or bridge. |
| **SovereignMind** (`sovereign-manager.js`, `agents/sovereignmind`) | Loopback service with its own operation-bound approval panel; write broker for ONE user-chosen folder under Node's permission model; the builder channel is read-only advice, flag-gated, redacted and capped, audited by hash. | **No connection.** |
| **SovereignClaw** | Scheduling/events; the builder bridge may make only five allow-listed calls (by method and path shape) with a credential the page never sees. | **No connection.** Dual-Brain must not be scheduled by it (unattended model runs conflict with native approvals). |
| **Model Studio** | Training jobs; shares the compute lease with Dual-Brain. | Shared lease works (DB-3). |

Gaps in the boundary:
* **G1 - the native agent does not take the compute lease.** Dual-Brain refuses to start when a foreign model is loaded (`FOREIGN_MODEL_LOADED`), but the reverse does not exist: the native agent can load a model while Dual-Brain holds the lease, and nothing coordinates memory between them.
* **G2 - `safePath` is a prefilter, not the workspace guard.** The real project boundary (realpath, symlink/junction escape) belongs to `workspace.js`; a proposal must be re-validated by it at apply time.
* **G3 - the independent verifier is structural.** It must never be shown as "tests pass"; only the native harness's test run counts as verification.

## 6. Integration plan (no new privilege for Dual-Brain)
Principle: Dual-Brain stays a **proposal generator**. Every effect goes through a path that already exists and keeps its own approval.
1. **Phase 0 (now, done):** isolated, flag-gated, proposal-only; screens built; native approval dialogs.
2. **Phase 1 - proposals into the existing Edit-mode review (the only recommended integration).** The page reads a verified patch proposal (`dualBrain.artifact`: `changes[].target/content`, already path-key-free) and hands it to the *existing* editor proposal mechanism (`Engine.Review` hunks) exactly as it would an AI edit from the chat. The user accepts or rejects hunk by hunk; nothing is applied otherwise. Tests then run only through the native agent's own `run_tests` under `decide()`. Labels: "model-generated by Dual-Brain", plan/patch hashes, and the verifier verdict worded as *structural check*, never as verified-by-tests. **No new IPC, no new main-process capability.** Preconditions: C2, C3, C4 below.
3. **Phase 2 (not recommended yet):** Dual-Brain as a selectable planner/coder backend inside the native agent's task lifecycle. Mapping its output to tool calls would put model output next to `edit/exec` classes. Blocked until OS isolation, an independent review, and a proven watchdog.
4. **Never:** Dual-Brain calling SovereignMind or SovereignClaw, holding their credentials or tokens, using the SovereignMind write broker, scheduling itself, executing commands, installing, fetching, or deploying; model text placed in tool arguments, in prompts of other agents, or in approval dialog text.
5. **Preserved:** native approval dialogs for runs (unchanged); native agent plan approval and hunk review; `cmdpolicy.js` floor; Claw call allow-list; builder bridge redaction/audit; the unproven flag stays OFF by default.

## 7. Findings and conditions for integration (all open unless marked)
| ID | Finding | Severity | Required before Phase 1 |
|---|---|---|---|
| F1 | Nine classification gaps (section 1) | high | **fixed here**, 47 tests, mutation-checked |
| C1 | Memory floor is checked only at model load; free memory fell below it in 7/32 runs; thin margin | high | in-flight watchdog (cancel generation and unload when free memory falls below the floor), larger or measured margin, re-measure |
| C2 | Native agent bypasses the compute lease (G1) | high | native agent's model calls take the lease or at least refuse while a Dual-Brain/training lease is active |
| C3 | Path boundary re-validation at apply time (G2) | high | proposals re-checked by `workspace.js` realpath guard before any editor proposal is created |
| C4 | Verifier is structural (G3) | medium | label as such; never "verified" without the native harness run |
| C5 | No OS-level isolation (existing release blocker 1) | blocker | implement and verify |
| C6 | No independent security review | blocker | commission one |
| C7 | gpt-oss:20b unproven; real footprint unmeasured | medium | one supervised load with the watchdog (C1) in place; until then unsupported |
| C8 | Natural malformed output never observed; repairs proven only by injection | low | rerun with sampling (temperature > 0, several seeds) |
| C9 | Deny-list classification of raw text is not complete | medium | keep fail-closed default for anything unclassifiable once a natural malformed answer is observed |

## 8. Tests
* Dual-Brain suites with the new matrix: all pass. **Full repository suite: 7016 passed, 0 failed** (6969 before; +47).
* Real-model evaluation: section 2. Electron idle memory: section 3. Native agent, SovereignMind and SovereignClaw boundary audit: read-only review of the files named in section 5, no execution against them.

## 9. Limits of this review
Single machine, small tasks, fixed sampling, one human-free harness (the run approval was a stand-in; the native dialog was verified separately in DB-4). The memory findings come from a machine that was shared with other applications, which is also how the app will really be used.

## Update (DB-5.5)
Condition **C1 is closed for Dual-Brain's own generations**: an in-flight memory watchdog now aborts a generation, unloads the model and blocks the run when free memory stays below the floor for two samples; verified with tests and live with a real model (see `DB55_WATCHDOG_REPORT.md`). C2-C9 remain open; the recommendation is unchanged (CONDITIONAL PASS) and the release gate stays BLOCKED.

## Update (DB-5.6)
Condition **C2 is closed for the native coding agent**: its model requests (`ai:request`, `ai:stream` and the generic `net:fetch`) now take the shared compute lease while they infer on a local runtime; verified with 21 tests and live in the real app (see `DB56_NATIVE_LEASE_REPORT.md`). SovereignMind and SovereignClaw still reach the model server directly and are not covered. Remaining: C3-C9. Recommendation unchanged (CONDITIONAL PASS); release gate BLOCKED.

## Update (DB-5.7)
Condition **C3 is closed**: patch proposals can now be re-validated against the open project by the application's own workspace guard (read-only preflight, new `checkProposal` bridge method, button on the Dual-Brain screen); verified with 33 + 5 tests and live with a real junction (see `DB57_WORKSPACE_GUARD_REPORT.md`). A DB-4 display bug was also fixed (verifier checks read "fail" on a verified run). Remaining: C4-C9 and the SovereignMind/SovereignClaw boundary. Recommendation unchanged (CONDITIONAL PASS); release gate BLOCKED.

## Update (DB-5.8)
Condition **C4 is closed for the Dual-Brain screen and API**: the verifier is presented as an independent *structural* check ("structural check passed", never "verified"), with its scope, a standing "nothing was executed" notice, and `verification_scope`/`tests_run` fields from the main process (see `DB58_VERIFIER_LABELLING_REPORT.md`). Remaining: C5-C9, Phase 1 itself, and the SovereignMind/SovereignClaw boundary. Recommendation unchanged (CONDITIONAL PASS); release gate BLOCKED.

## Update (DB-5.9)
**Phase 1 is built** as an opt-in (off by default) controlled hand-off of a structurally checked proposal to the native agent's own Edit-mode review (see `DB59_HANDOFF_REPORT.md`). Dual-Brain acquired no execution, write, network or deployment privilege; results are read from the disk by the main process; "verified" is unreachable in this build because no verified isolation exists (tests are blocked). Remaining: independent security review, OS isolation with a real execution ledger, a human trial of the real review UI, SovereignMind/SovereignClaw model-access boundary, C7-C9. Recommendation unchanged (CONDITIONAL PASS); release gate BLOCKED.

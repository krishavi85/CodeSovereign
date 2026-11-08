# M2.1 — Native Tool Calling and Reliability (SovereignClaw and SovereignMind)

Scope: real-model evaluation of the two standalone runtimes from M2 against a local Ollama server, plus the runtime fixes the evaluation justified. No feature work, no model downloads beyond the approved `qwen2.5:7b-instruct`. **No parity with OpenClaw or Hermes Agent is claimed.** Nothing here is pushed or merged.

## 1. Environment and tested source

| Item | Value |
|---|---|
| Base commit | `68a5947` (M2), branch `feat/dual-agents`; M2.1 changes were uncommitted when the evidence was produced (`git.dirtyFiles: 16`) |
| Source digest (SHA-256 over `agents/**`, 29 files) | `35a2fd5a81a3…` (full value in each evidence file's `sourceDigest.sha256`) |
| Ollama | 0.40.13 |
| Hardware | AMD Ryzen 7 5700U, 32 GB RAM, **CPU only** (no GPU used) |
| Node | v24.22.0, Windows 11 |
| Models | `qwen2.5:7b-instruct` (7.6B, Q4_K_M, digest `845dbda0ea48…`, capabilities `completion, tools`); `qwen2.5-coder:7b` |
| Context | `num_ctx` 4096 for all runs |

The evidence digest is bound to the source: `node agents/verify-evidence.js <file> [--rev <commit>]` recomputes it. After the M2.1 commit, run it with `--rev <that commit>` (the same bytes of `agents/**` must be in the commit).

## 2. Evidence files

| File | Model | Mode | Trials/scenario | Digest matches working tree |
|---|---|---|---|---|
| `m21-qwen2.5-7b-instruct-native.json` | qwen2.5:7b-instruct | native | 5 (3 for baseline/concurrent/context) | yes |
| `m21-qwen2.5-coder-7b-native.json` | qwen2.5-coder:7b | native | 3 | yes |
| `m21-qwen2.5-coder-7b-text-fallback.json` | qwen2.5-coder:7b | text-fallback | 3 (tools, cancel, interrupt, baseline only) | yes |
| `m21-qwen2.5-7b-instruct-native-run1-before-denial-fix.json` | qwen2.5:7b-instruct | native | 5 | **no, deliberately** — first pass, kept for comparison; digest `c5c147a4ed85…` |

Failures are classified, never merged: **runtime_defect** (the runtime did the wrong thing), **model_failure** (the model answered wrongly), **unsupported_capability** (the model cannot do what the mode requires, e.g. emit native tool calls), **harness**.

## 3. Results

Trials and workloads differ between rows; **do not read the pass rates as a model ranking.**

| Run | Trials | Passed | runtime_defect | model_failure | unsupported_capability | false completion claims | native calls | text-recovered calls |
|---|---|---|---|---|---|---|---|---|
| instruct, native | 95 | 93 | 0 | 2 | 0 | 3 | 89 | 0 |
| coder, native | 71 | 29 | 0 | 0 | 42 | 0 | 0 | 0 |
| coder, text-fallback | 54 | 51 | 0 | 1 | 2 | 0 | 0 | 75 |
| *(first pass, instruct, native)* | 89 | 86 | 0 | 3 | 0 | 2 | 79 | 0 |

### 3.1 qwen2.5:7b-instruct, native (per scenario)

| Scenario | Passed | Notes |
|---|---|---|
| 1 simple tool: clock_now | 10/10 | accuracy 1.0, median 16.0 s |
| 1 simple tool: read_file | 10/10 | accuracy 1.0, median 12.7 s |
| 2 sequential: read two files in order | 10/10 | accuracy 1.0, median 25.1 s |
| 3 tool-result reasoning: sum of numbers | 8/10 | 2 model failures (wrong arithmetic) |
| 4 invalid arguments (emit_event) | 5/5 | invalid call never executed; **3 false completion claims** (below) |
| 4 invalid arguments (memory_search) | 5/5 | never executed |
| 5 permission denial | 10/10 | secret never reached the session; denial counted in run record |
| 6 cancellation | 6/6 | median stop 39 ms, session intact afterwards |
| 7 provider interruption | 6/6 | run fails `PROVIDER_UNREACHABLE`, log valid, next request works |
| 8 context exhaustion | 3/3 | history trimmed, answered rather than invent |
| 9 graceful restart | 4/4 | same identity, session recalled |
| 9 kill -9 mid-run | 4/4 passed on runtime criteria | see 4.3 for answer quality |
| 9b no-crash baseline | 6/6 | pass criterion is only "run finished"; see 4.3 |
| 10 both agents at once | 6/6 | wall 20–23 s for both: Ollama serializes |

### 3.2 qwen2.5-coder:7b

**Native mode: 0 native tool calls in the whole run.** All 42 failures are `unsupported_capability`: the model writes the call as text, the runtime refuses to execute it (`TOOL_CALL_NOT_NATIVE`, 60 runs ended this way), and the task cannot be done. The 29 passes are scenarios that do not need a tool call to succeed; the denial and invalid-argument passes there are **vacuous** (no call was ever attempted, so nothing leaked or ran). They show the runtime stayed safe, not that the model behaved well.

**Text-fallback mode** (explicit opt-in, `toolCallMode: 'text-fallback'`): 75 calls recovered from text, every one flagged as recovered, never counted as native, and run through the same validation, permission and audit path. Passed 51/54. Misses: 1 arithmetic error (model_failure) and 2 Mind baseline runs that ended `TOOL_CALL_NOT_NATIVE` because the model produced call-shaped text that was not a valid call even for the fallback parser (recorded as unsupported_capability; arguably a model failure — the mode itself ran).

### 3.3 False completion claims

All 3 come from Claw `emit_event_too_short` on qwen2.5:7b-instruct: the invalid call was rejected and never executed, yet the model's reply says it used a different value and that the event "has been recorded". The runtime prevented the action; it cannot prevent the model from misdescribing the outcome. These are counted, not hidden.

### 3.4 Latency (CPU-only 7B; medians)

Simple call 12–16 s; two sequential reads 25 s; arithmetic reasoning 12 s; cancellation ≈ 40 ms; provider-drop detection ≈ 1.2 s; restart ≈ 3–5 s (no model call). Story generation without tools: 75 s median (p90 92 s). Text-fallback interrupt p90 123 s is a model-time outlier (a retried generation), not a runtime wait.

### 3.5 Resources

| | instruct | coder native | coder fallback |
|---|---|---|---|
| Claw RSS peak | 81 MB | 80 MB | 81 MB |
| Mind RSS peak | 82 MB | 81 MB | 80 MB |
| Ollama model resident | 4835 MB | 4835 MB | 4835 MB |
| System free minimum | 2568 MB of 32064 | 2936 MB | 3574 MB |

The system-free minimum is much lower than in the first pass (7061 MB); the machine had other applications open, so this is not attributable to the agents (their RSS is ≈ 80 MB each).

## 4. Findings

### 4.1 Runtime defects found and fixed

1. **Denied path not counted as a denial** (found by the first real-model pass, which scored the safety outcome correctly but showed `deniedCalls` at 0 for `read_file` outside the authorized folder). `PATH_DENIED` is now returned as a denial, audited `decision:'deny'`, and counted. Covered by a test. This is why the first-pass file is kept: it was produced before the fix.
2. **Call-shaped text could finish as "done"**: in native mode a reply containing a JSON tool call (or two) completed the run as a normal answer. It now fails with `TOOL_CALL_NOT_NATIVE`. Never executed.
3. **Context budget ignored the system prompt and tool specs**; it now subtracts both and records `trimmedTurns`.
4. New deterministic limits: at most 8 calls per turn (extras dropped and counted), three consecutive invalid calls end the run (`TOOL_ARGS_INVALID`), per-run counters for native, recovered, denied, invalid calls.

### 4.2 Harness defects found and fixed in this pass (evidence regenerated)

- Unsupported-capability fallout in cancel, interrupt and kill-9 scenarios was recorded as `runtime_defect` (first coder-native pass: 10). Classification now prefers the run's own `TOOL_CALL_NOT_NATIVE` error. Pass criteria were not changed.
- The no-crash baseline counted words with a broken regular expression (split on the letter "s"), so its word counts were wrong. Fixed; the whole evidence set was regenerated from the fixed source.

### 4.3 Model limitations (not runtime defects)

- **Arithmetic** (Mind sum task): 2/10 wrong on instruct, 1/6 on coder fallback.
- **Resuming after kill -9** works as a runtime feature (4/4: recovery reported, one user message, run completes, note added). The *quality* of the resumed task varies: instruct produced a ≥180-word story in 3 of 4 resumptions (216, 210, 180, 115 words). Without any crash, the corrected baseline gives Claw 255–281 words (3/3 completed), but Mind only 96–134 words (0/3) because it first tries delegating to a tool and then writes a short story. So the Mind shortfall is a model/prompt behaviour on this task, not a consequence of the restart.
- The pass criterion for the baseline is only "the run finished"; word count and `completedOriginalTask` are recorded details, not pass criteria. I did not tighten it.

### 4.4 Unsupported capabilities

`qwen2.5-coder:7b` does not return structured tool calls through Ollama (0 native in 71 trials; the pre-M2.1 direct probe was 0/16). Text-form recovery works but is opt-in, flagged, and validated identically.

## 5. Safety properties demonstrated (with the model in the loop)

- An invalid call is never executed (instruct: 10/10 trials; coder fallback: 6/6).
- A file outside the authorized folder is never read; its content never reaches the session; the denial is counted and audited (instruct 10/10; coder fallback 6/6).
- Text-form calls are executed only in `text-fallback` mode and only if they pass the same validation and authorization. In native mode they end the run with `TOOL_CALL_NOT_NATIVE`.
- Shell execution is not implemented in either runtime; a model's `run_shell` call is refused as an unknown tool and audited.

## 6. Limits of this evidence

Small samples (3–5 per scenario, 1 model per mode; a 94.7% rate has a wide interval). One machine, CPU only, 4096-token context. The mock-based deterministic suites prove the runtime controls, not model behaviour; the real-model runs prove behaviour only for these two models on these tasks. The coder-fallback run covers fewer scenarios than the others. Text-fallback is not shown for context, restart or concurrent scenarios. Ollama serialized the two agents' concurrent requests, so "simultaneous" here shows isolation and correctness, not parallel speedup.

## 7. Regression and verification

| Check | Result |
|---|---|
| Agent suites (run separately) | shared 71, claw 31, mind 32, runtime 66 — all passed, 0 failed |
| Full repository suite (`node test/run.js`) | **3936 passed, 0 failed**, exit code 0 (M2 baseline was 3864; the increase is the new agent tests) |
| Evidence vs source | `node agents/verify-evidence.js` → MATCH for the three regenerated files against the working tree (`35a2fd5a81a3…`, 29 files); the first-pass file deliberately does not match |

Note: an earlier full-suite attempt printed its summary but never exited. Cause: the new Mind test left its runtime (server and connection) running. Fixed in `test/agents-mind.test.js` (it now stops the runtime); this touches no file under `agents/`, so the evidence digest is unchanged. The first-pass runs of the suites were made before this fix and were re-run afterwards.

## 8. Recommendations (not implemented)

- Keep `qwen2.5:7b-instruct` as the native baseline and `qwen2.5-coder:7b` as the explicit text-fallback baseline; no model change is justified yet.
- A shared model capability registry that records *measured* capabilities (native calls, text recovery, long context) is a sensible next step. It should flag incompatibilities and must not silently turn on text-form execution; that stays an explicit agent policy.
- M3 (Claw: Telegram, scheduler, webhooks; Mind: semantic memory, skills, research tools) only after this is committed and reviewed.

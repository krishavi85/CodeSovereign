# M2.2 — Model Capability Registry

Scope: a shared, evidence-based registry of what a model has been **measured** to do, probes that collect that evidence without side effects, and a policy layer that lets SovereignClaw and SovereignMind refuse unsupported tool-calling modes. Built on the M2.1 baseline (`16ce1ba`, `00d828f`), which is unchanged. PR #17, the Windows sandbox branch, and the existing CodeSovereign native coding agent were not touched. Nothing is pushed or merged. **No parity with OpenClaw or Hermes Agent is claimed.**

The corrected results in `M2_1_TOOL_CALLING_REPORT.md` are the authoritative M2.1 baseline; the first-pass files are historical.

## 1. Audit of existing model interfaces (Phase 1)

| Interface | What it is | Decision |
|---|---|---|
| `agents/shared/ollama.js` | the dual-agent provider (Ollama `/api/chat`, native or text-fallback tool calls) | **extended, not duplicated**: added `identity()`, `ps()`, `unload()`, a `format` pass-through, extra usage fields and a time-to-first-token measurement. No inference logic was copied. |
| `dist/engine.airouter.js`, `dist/engine.modelmanager.js`, `electron/lib/aihost.js`, `electron/lib/hardware.js` | CodeSovereign's browser-side model router, catalogue, Electron AI host and hardware probe (Ollama, LM Studio, vLLM, llama.cpp, Jan, OmniRoute) | **read only, not modified** (the native coding agent boundary). The registry is a plain JSON file with a documented schema, so the router can consume it later without sharing code. |
| M2.1 evidence (`docs/evidence/agents/m21-*.json`) | measured tool-calling results | imported as registry evidence (§3) |

## 2. Design

**Entries** are keyed by `provider | model | model digest | runtime version | configuration hash` (the configuration is `num_ctx`). Changing any of these gives a new entry: **evidence never carries over to an upgraded model, a different digest, a new Ollama version, or another context setting.** The old entries are listed as "related" and shown to the user, but not applied.

**Capabilities** recorded: `nativeToolCalls`, `textRecovery`, `structuredJson`, `streaming`, `parallelToolCalls`, `cancellation`, `context`, `reasoning`, `coding`, plus performance runs (cold/warm start, time to first token, prompt and generation tokens/s, system-wide CPU during generation) and resources (loaded RAM/VRAM, CPU model, threads).

**Status is computed from evidence, never set by hand:**

| Status | Rule |
|---|---|
| `unknown` | nothing known |
| `advertised` | the server's metadata claims it; no trial has confirmed it |
| `observed` | at least one trial succeeded, not enough to rely on |
| `verified` | at least 10 trials and the 95 % Wilson lower bound of the success rate ≥ 0.70 |
| `unsupported` | at least 8 trials and none succeeded |

So one successful tool call is `observed`; nine perfect trials are still `observed`; ten perfect ones are `verified`. An `advertised` capability that the trials contradict becomes `unsupported` and is flagged as an *advertised-but-unsupported mismatch*. For `context`, the longest length recalled in every trial (at least 3) is reported as `usableTokens` but the status becomes `verified` only under the same 10-trial rule.

**Integrity:** the file carries a SHA-256 of its entries; an edited file is rejected and quarantined (not used, not deleted). A corrupt file is quarantined by writers and left untouched by read-only handles; an invalid single entry is skipped without losing the rest; a file with a newer schema is never overwritten. Writers take a lock and re-read before writing, so concurrent processes do not lose each other's evidence (found and fixed during testing: Windows reports a lock file being deleted as `EPERM`).

**Who may write:** only the CLI (`agents/capabilities-cli.js`: `probe`, `import-m21`) opens the registry for writing. Agents open it **read-only** and cannot record evidence. Each agent's *policy* lives in its own `config.json` (`capabilityPolicy`), so the same shared evidence can lead to different decisions per agent without either agent affecting the other.

**Policy** (`decide`) can only narrow what runs:

| Situation | Result |
|---|---|
| no evidence for this exact build/configuration | warn, run allowed (manual selection stays possible) |
| native mode, native calls measured `unsupported` | **block** (run fails `CAPABILITY_BLOCKED` before any model call) |
| text-fallback mode, text recovery measured `unsupported` | block |
| native calls only `observed`/unmeasured | warn |
| configured `num_ctx` far above the tested usable length | warn |
| advertised but contradicted | warn |
| unreachable provider / corrupt registry | warn, treated as no evidence, never blocks by itself |

A block can be overridden by the user per agent (`capabilityPolicy.allowUnsupported: true`, or `mode: "warn"` / `"off"`); the run record then says it was overridden. **Text-form recovery is never enabled automatically**: when native calls are unsupported and text recovery works, the decision carries only a *suggestion* marked `requiresExplicitOptIn`. The policy never changes permissions, approval requirements, schema validation or sandbox settings — a text-form call in native mode still ends the run with `TOOL_CALL_NOT_NATIVE` even with the policy turned off (tested). Models are never switched during a task; `recommend` returns a ranking from stored measurements and an explicit "nothing is switched automatically" note.

**Probes** (non-destructive): synthetic tools (`probe_add`, `probe_echo`) are *offered* so the model's calls can be seen; they are never executed, and the probes touch no file, network or shell. Each result is recorded immediately with its method and the SHA-256 of the exact `agents/**` source tree that produced it.

## 3. Evidence collected

Environment: Ollama 0.40.13, AMD Ryzen 7 5700U (CPU only, 16 threads, 32 GB), Windows 11, Node 24, `num_ctx` 8192 (the agents' default) for the new probes and 4096 for the imported M2.1 evidence. Both models are 7.6 B, Q4_K_M, family qwen2.

| Model | Digest |
|---|---|
| `qwen2.5:7b-instruct` | `845dbda0ea48…` (advertises `completion, tools`) |
| `qwen2.5-coder:7b` | `dae161e27b0e…` (advertises `completion, tools, insert`) |

Files: `docs/evidence/agents/m22-capability-registry.json` (authoritative, final probe run); `m22-registry-run1-before-probe-fixes.json` and `m22-registry-run2-before-context-status-fix.json` (earlier runs kept for comparison, §6). All 21 probe records in the authoritative file carry the digest of the `agents/**` tree they ran from (`599c84fbc18b…`).

### 3.1 Capability results (passes/trials; status)

| Capability | qwen2.5:7b-instruct | qwen2.5-coder:7b |
|---|---|---|
| Native tool calls, probe @8192 | 12/12, verified | **0/12, unsupported** (server advertises tools) |
| Native tool calls, imported M2.1 @4096 | 40/40, verified | **0/24, unsupported** |
| Text-form recovery | not needed (every reply was native) | 12/12 verified (@8192); 23/24 verified (M2.1 @4096) |
| Parallel tool calls | 8/8, observed | **0/8, unsupported** |
| Structured JSON, strict (prompted) | 12/12, verified | 3/12, observed — in 9 of the 12 the JSON was valid but wrapped in a code fence |
| Structured JSON, schema-constrained (`format`) | 12/12 (reported separately) | 12/12 (reported separately) |
| Streaming | 3/3, observed | 3/3, observed |
| Cancellation (stops within 2 s) | 5/5, observed (+6/6 M2.1) | 5/5, observed (+12/12 M2.1) |
| Context recall (needle), usable length | 6/6 at ≈2 048 and ≈3 584 tokens, observed | same: 6/6, observed |
| Reasoning (arithmetic) | 11/12, observed | 10/12, observed |
| Coding (predict output of small programs; code not run) | 8/12, observed | 11/12, observed |

"observed" for 3–8 perfect trials is deliberate: the sample is too small to call it verified.

### 3.2 Performance (CPU only, comparable conditions: same prompts, same `num_ctx`, model unloaded before the cold run)

| | instruct | coder |
|---|---|---|
| Cold start (model load + first reply) | 43.4 s (load 10.2 s) | 43.6 s (load 10.8 s) |
| Time to first token, warm, short prompt | 234 ms | 207 ms |
| Generation, warm | 5.7 tokens/s | 5.7 tokens/s |
| Prompt processing (≈930-token prompt) | 18.8 tokens/s | 18.8 tokens/s |
| Loaded model memory | 5 217 MB (0 MB VRAM) | 5 217 MB |
| System-wide CPU during generation | ≈100 % | ≈100 % |

The two models are the same architecture and quantisation, so equal speed is expected. Prompt processing at ≈19 tokens/s makes long prompts expensive on this CPU (a 3 600-token prompt takes about three minutes); that is why the context probes stop at ≈3 600 tokens.

### 3.3 Decisions the registry produces now (real Ollama, `num_ctx` 8192)

| Agent configuration | Decision |
|---|---|
| instruct, native | **warn** (context configured 8192, tested ≈3 584 — `CONTEXT_BEYOND_TESTED`); not blocked |
| coder, native | **block** `NATIVE_TOOLS_UNSUPPORTED`, plus warnings; suggestion: `toolCallMode=text-fallback`, explicit opt-in only |
| coder, text-fallback (explicitly selected) | **warn**, not blocked (text recovery verified; the warnings are the context length and the advertised-but-unsupported mismatch) |

Recommendations from stored measurements (advisory): tool execution → instruct (native, score 83.3); the coder model appears only as a text-fallback-opt-in candidate (46.3). Coding → coder (64.6) ahead of instruct (39.1), both flagged "benchmark small". Research and conversation rankings carry explicit gaps (conversation quality is not benchmarked; ranking is by speed only).

## 4. Verification (Phase 6)

New test file `test/agents-capabilities.test.js` (72 checks, scripted fake server, so these prove the registry/policy/probe logic, not a real model's behavior):

| Case | Covered |
|---|---|
| unknown models | lookup/decision/recommend work without evidence |
| model upgrade, changed digest, runtime upgrade, configuration change | new entry, old one listed as related and not applied |
| provider outage | probes fail cleanly and record nothing; a running agent keeps/derives a non-blocking warn decision |
| unsupported native tools | block before any model call; override recorded |
| opt-in text fallback | suggested, never enabled; text call still refused in native mode even with policy "off" |
| corrupted registry | invalid JSON, wrong shape, edited checksum, one bad entry, newer schema, read-only handle leaves file untouched |
| concurrent agents | four processes write 60 results with none lost; two agents read one registry with different policies |
| agent isolation | agent cannot write evidence; policies are per agent; identity keyed by digest picks up a model change at the next refresh |
| probe correctness | native/text/none behaviours, strict JSON, fence detection, truncated or too-short context prompts are not counted |
| M2.1 import | idempotent; instruct verified, coder unsupported-but-advertised; source file SHA-256 and source-tree digest carried |

Regression: the four agent suites pass (shared 71, runtime 66, claw 31, mind 32), the capability suite passes (72), and the **full repository suite passes: 4008 passed, 0 failed, exit 0** (3936 at M2.1; the difference of 72 is exactly the new capability suite). M2.1 evidence still verifies against its own commit: `node agents/verify-evidence.js <m21 file> --rev 00d828f` → MATCH. Against the working tree it no longer matches, by design — the `agents/**` digest covers the new code. (The M2.2 evidence verifies against the M2.2 commit the same way.)

## 5. Findings

1. **Advertised is not observed.** `qwen2.5-coder:7b` advertises `tools` through Ollama and produced 0 native calls in 36 trials across the M2.1 and M2.2 measurements (0/24 + 0/12). The registry shows this mismatch explicitly.
2. **Native tool calling and structured output are separate abilities.** The coder model is unreliable at strict JSON (it fences it), yet fine when the server constrains the output. Strictness was not relaxed; the fence-stripped count is recorded.
3. **Sampling noise is real.** Strict JSON for the coder model was 1/12, 6/12 and 3/12 across the three probe runs (same code except the probes were later corrected), which is why single runs should not be read as rates.
4. **Context.** Recall was perfect at ≈3 600 tokens with `num_ctx` 8192. Longer prompts were not verified on this machine (prompt processing speed). The default agent configuration therefore shows a context warning until a longer test is run.

## 6. Defects found in the work itself and fixed (kept as comparison evidence)

- **Run 1** (`m22-registry-run1-before-probe-fixes.json`): the context probe estimated 15 tokens per filler sentence; the real figure was ≈23, so the "70 %" test overran `num_ctx`, the server truncated the prompt, and the needle was lost — a probe defect that looked like a model failure. Time to first token was also measured from after the response headers (reported as 0 ms). Both fixed; prompts that reach the window limit or fall far short of the target are now not counted.
- **Run 2** (`m22-registry-run2-before-context-status-fix.json`): the context capability reached `verified` with only 3 trials, a weaker standard than every other capability, and the parallel probe ran 6 trials, too few to ever reach `unsupported`. Context now follows the same 10-trial rule; parallel runs 8 trials.
- A concurrency test found a real Windows locking bug (`EPERM`), fixed.
- While editing I accidentally reverted `agents/shared/ollama.js` with `git checkout`; the changes were re-applied from the edit scripts and the full test and evidence runs were made on the restored file.

## 7. Limitations

- Two models, one machine, CPU only, one Ollama version; 3–12 trials per capability, so most statuses are `observed`, not `verified`.
- Probes exist only for the Ollama provider. The key distinguishes providers (Ollama, LM Studio, others), but LM Studio and OpenAI-compatible runtimes have **no probes yet** and no evidence.
- Conversation quality and research quality are not benchmarked; only reasoning (arithmetic) and code-reading benchmarks exist, both small.
- Context was tested up to ≈3 600 tokens of an 8 192-token window.
- CPU measurement is system-wide, not per process, and RAM is the server's reported loaded size.
- The registry file used for the evidence lives in a scratch folder; the per-user default location (`%APPDATA%\CodeSovereign\model-capabilities`, or `CODESOVEREIGN_CAPABILITY_DIR`) was not populated, so agents on this machine currently see "no evidence" until `capabilities-cli.js import-m21 … / probe …` is run there.
- The first-pass M2.1 results are not used as capability evidence; only the corrected files are imported.

## 8. Integration recommendations

- **Use:** `node agents/capabilities-cli.js probe --model <name> --num-ctx 8192`, `import-m21 <files>`, `show`, `decide --model <name> --mode native|text-fallback`, `recommend <task>`; agents expose `GET /v1/capabilities`.
- **Run probes at the context size you configure**, because the configuration is part of the key.
- **CodeSovereign router / native coding agent:** consume the registry read-only through its JSON schema when the integration boundary is agreed; add a re-probe trigger when `ollama list` shows a new digest.
- **Next evidence to collect:** LM Studio / OpenAI-compatible probes, longer-context tests (needs patience on CPU), more trials for the `observed` capabilities, and a conversation/research benchmark. Per your direction, M3 follows this checkpoint as two independent tracks.

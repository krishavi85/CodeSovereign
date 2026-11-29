# Merging Dual-Brain Mode with Sovereign Model Studio

Design only (DB-0). Nothing here is implemented. The goal is **one registry, one approval system, one resource authority and one
supervision pattern** shared by Model Studio (train and register models) and Dual-Brain (use them), instead of two parallel stacks.

## 1. Division of responsibility

| Concern | Owner | Notes |
|---|---|---|
| Which models exist, which are approved, per-agent deployments | **Model Studio registry** (`base_models`, `model_versions`, `deployments`) | Dual-Brain only **reads** deployments; it never writes model records |
| Running a model to answer a request (Brain A / Brain B) | **Dual-Brain** | orchestrator, task graph, run state, leases |
| Producing new/adapted models | **Model Studio** | never called by Dual-Brain; Dual-Brain is not a training feature |
| Memory for *any* heavy compute (LLM inference now, training later) | **one compute-lease authority**, shared | see section 3 |
| "Is this verified?" | **Independent verifier** (separate from both models) | existing hidden-test evaluation pattern; never a model |

The seam the spec asked for ("Model Studio later registers specialised adapters as drop-in replacements") already exists:
`model_versions.agent_scope` + `deployments(agent, runtime)`. Brain B resolves its model as: *active deployment for agent `codesovereign`*
if one exists, otherwise the configured default runtime model (`qwen3.5:9b`). SovereignMind can resolve its own (`sovereignmind`) the same way.

## 2. Reuse map (what Dual-Brain should NOT rebuild)

| Dual-Brain need (spec) | Reuse from | Change needed |
|---|---|---|
| SQLite state, migrations, checksums, triggers | `model-registry.js` + `migrations.js` | **migration 5**: `dual_runs`, `dual_events`, `dual_tasks`, `dual_artifacts`, `dual_verifications`, `dual_checkpoints`, `runtime_models`, `compute_leases`, `agent_capability_policies` in the **same** registry file |
| Append-only, hash-chained audit | `audit.js` | add `dual.*` actions; keep `dual_events` as the ordered per-run journal (sequence numbers), security-relevant ones also chained |
| Typed-contract validation (TaskContract, handoff) | `schema.js` + `schemas/*.json` | add schemas (`task-contract`, `handoff`, `plan`, `patch-proposal`) with `additionalProperties:false` |
| Run-level approvals (which models, workspace, budgets, repair limit) | `approvals.js` + `native-confirm.js` | new scopes, same binding to exact parameters, single use, **fail-closed dialog with evidence** |
| File/command approvals | the **existing** `CSChatAgent` / shared approval queue | untouched; Dual-Brain's `approval-bridge` only relays |
| Single-active-process supervision, heartbeat, cancel, evidence, restart recovery | `training-manager.js` pattern (injected launcher, no `child_process` import) | managed Ollama instance and any worker start through the same injected, approved launcher |
| Host measurement and admission | `resources.js` (`measure`, `check`) + `capability.js` | add `runtime-model` admission (free memory measured at request time, floor 4 GiB) |
| Opaque ids, no paths over IPC, schema-validated requests AND responses | `ipc.js` pattern | `dual-brain/ipc.js` takes the guarded `handle`; preload equality test |
| Feature flag default OFF, no files while off | `controller.js` pattern | `dualBrainEnabled` |
| Independent verification and benchmarks | `scripts/eval-agent.js`, `scripts/lib/agent-eval*.js` (hidden tests), Dataset Factory sealed sets for held-out tasks | DB-6; never train on or contaminate the held-out tasks |
| UI shell, state chips, escaping, polling | `dist/modelstudio/view.js`, `app.modelstudio.js` | new unified chat in `dist/dual-brain/`; resource panel reuses the host panel |

## 3. The shared compute lease (the most important merge)

The spec's `dual_model_leases` is generalised to **`compute_leases`**: `kind` = `inference` | `training`, owner (run id or job id), model,
estimated and measured memory, acquired/released times, and a unique partial index so **at most one active lease** exists.

* A Model Studio training or mock job and a Dual-Brain generation cannot overlap. Today real training is blocked on this host, but the rule is
  cheap now and expensive to retrofit.
* Admission uses **memory measured at the moment of the request** (not the model's download size) plus a conservative estimate, a 4 GiB floor,
  and refuses with `BLOCKED_RESOURCE`: never silent swap-heavy execution, never a silent fallback model.
* **Foreign users**: if `/api/ps` shows a model this application did not load, the lease is refused and nothing is unloaded. The application
  unloads only models it loaded itself, and unload is **confirmed by `/api/ps` and memory**, not by the HTTP status (verified on this host).
* **SovereignMind / SovereignClaw** run as independent processes that call the model server themselves. They must either take the lease
  through the same authority (a controlled application interface, with its own approvals) or be treated as a foreign user. Until that is
  decided, Dual-Brain must refuse to start while their model server use is detected. This is an open design decision, not a solved one.

## 4. Capability separation (preserved, not merged)

`agent_capability_policies` records, per agent (`sovereignmind`, `sovereignclaw`, `codesovereign`), exactly what it may request. A
**handoff never carries permissions**: the receiver resolves the artifact through the controller and checks the sha256; the controller checks
the policy of the *receiving* agent. Model Studio's rule "nothing inherited from SovereignMind or SovereignClaw" applies in both directions.
Model Studio is still **not an agent tool**; Dual-Brain does not change that.

## 5. Corrections to make to the spec before building

1. `updateConfig(Partial<Config>)`: config values for models, hosts and ports must be closed enums / validated against the registry, never free text.
2. `ensureExclusiveAccess()` needs a definition: detect foreign loaded models and refuse (section 3).
3. Qwen3.5-9B is multimodal; test structured output and tool calls on this Ollama version before assuming parity with gpt-oss.
4. The 17.8 GiB budget does not exist on this host with normal applications open (16.0 GiB free when measured); the policy must be dynamic.
5. "VERIFIED" is produced only by the verifier and release gates. A run record cannot be set to `verified` by any adapter (enforced by trigger, like terminal job states).
6. Unattended execution stays blocked until an OS boundary is actually verified; DB-1 to DB-5 are reviewed-mode only.

## 6. Proposed order (each a separate local change set, each gate must pass)

| Step | Scope | Needs |
|---|---|---|
| **DB-1** | migration 5 (`dual_*`, `runtime_models`, `compute_leases`), contracts, run state machine, event journal, deterministic **mock** Brain A / Brain B, guarded IPC, feature flag. No models. | nothing new |
| DB-2 | Ollama adapters, typed output, streaming, cancellation, runtime probing for the two target models | your approval to download ~14 GB + ~7 GB |
| DB-3 | compute-lease scheduler, admission, managed load/unload, crash recovery | DB-2; approval to start a managed Ollama process |
| DB-4 | Native agent / SovereignMind / SovereignClaw adapters, approvals relay | DB-1 to DB-3; PR #17 review outcome for any process-control change |
| DB-5 | unified chat, inspector, resource monitor | DB-1 to DB-4 |
| DB-6 | paired benchmarks (A-only, B-only, dual, reversed) with hidden tests | held-out tasks authored independently |
| DB-7 | packaged hardening, installer lifecycle, sandbox verification | an OS boundary verified by the owner's choice of mechanism |

Recommendation: **DB-1 next**, because it needs no downloads, no new privileges and no decision about the sandbox, and it fixes the
state, approval and lease boundaries before any expensive CPU inference exists. Real models (DB-2) are the first step that needs your approval.

# DB-0: compatibility and security baseline for Sovereign Dual-Brain Mode

Branch `feat/dual-brain-db0` (from `feat/modelstudio-pr3-1` @ `eabd1a5`, which already contains Sovereign Model Studio PR 1 to 3.1).
Local only. Nothing pushed or merged; PR #17 and the other review branches were **read, not modified**. DB-0 changes docs and one
read-only probe script; no product code. Evidence: `docs/dual-brain/evidence/db0-probe.json` (reproduce:
`node scripts/dual-brain/db0-probe.js --load-test qwen2.5-coder:7b --out <file>`).

## Verdict: **PASS for the DB-0 gate, with later gates already known to be BLOCKED**

DB-0 acceptance ("complete compatibility matrix and unchanged baseline test results") is met. Four facts will block later milestones
unless the owner acts; they are listed in section 7, not hidden.

## 1. Repository and branch state (inspected, not assumed)

| Item | Finding |
|---|---|
| Spec basis | The spec describes the public `main` ("proposed modules do not yet exist"). The working branch is 304 commits ahead of `main` and contains SovereignMind/SovereignClaw runtimes, the Builder integration, and Model Studio. The spec's file list is therefore checked against the **working branch**. |
| PR #17 (`fix/security-review` -> `feat/app-polish-audit`) | **OPEN**, last updated 2026-11-02. Its tip `04f18d5` is an **ancestor** of this branch: its IPC guard, command policy and process-security work are all included and were not touched. Integration must reuse them, not replace them. |
| `security/os-command-sandbox` | **Not merged** (10 commits not in this branch): experimental, default-off Windows sandbox (dedicated sandbox-user account + firewall rule + Job Object). Its own audit: 52 of 55 real checks pass, 1 inconclusive, 2 fail; **loopback and world-readable reads are not isolated**; it needs a Windows account to be provisioned. Not enabled anywhere. |
| M3.16 Windows broker isolation | Report says **NOT EXECUTED / BLOCKED** (no rehearsal, no VM). The M3.15 release gate is BLOCKED. |
| Model Studio (PR 1 to 3.1) | Present: registry (`node:sqlite`, migrations 1 to 4), approvals + fail-closed native dialog, job control plane with mock worker, resource checks, audit chain, schema validator, guarded IPC pattern. |

## 2. The spec's modules against what exists

| Spec item | Reality in this repository | Decision for Dual-Brain |
|---|---|---|
| `electron/main.js` registers IPC | Every handler is registered **after** `ipc-guard`; a test forbids other files from registering. Model Studio already shows the pattern (module receives the guarded `handle`). | Same pattern: `lib/dual-brain/ipc.js` takes the guarded handle. |
| `preload.js` `desktop.dualBrain` | `window.desktop.<area>` objects; `modelStudio` is the template (fixed method list, plain requests, no paths). | Add `dualBrain` the same way; test that preload channels equal registered channels. |
| `electron/lib/aihost.js` | Exists. `discover()` probes runtimes (Ollama `127.0.0.1:11434` and others), `request()` + `allowed(url)` is the URL allowlist. It has **no** load/unload, `/api/ps`, `keep_alive`, memory or lease logic. | Reuse discovery and the URL allowlist; the managed-runtime client (load/unload/ps) is new (DB-2/3). |
| `dist/app.chat.js`, `app.chat.agent.js` | `CSChatAgent` exists with exactly six tools: `list_dir`, `read_file`, `grep`, `get_problems`, `write_file` (a **proposal**, nothing written until the user accepts) and `run_command` (per-run user approval). Matches the spec's description. | Brain B proposals must go through these tools; no bypass. |
| `scripts/eval-agent.js` | Exists: real-model evaluation on fresh temp projects judged by an independent test run with **hidden tests** (`scripts/lib/agent-eval*.js`); results in `docs/eval/` (2026-10-26, `qwen2.5-coder:7b`). | Basis for DB-6 paired benchmarks. |
| `test/run.js` | Exists (dependency-free runner); full suite 6105 checks on this branch. | New suites follow it. |
| `scheduler.js`, `artifact-store.js`, `state-store/event-journal`, `approval-bridge.js`, `model-router.js`, `verifier.js` | **Overlap existing code**: Model Studio has `artifact-store.js`, `audit.js`, `approvals.js`, `native-confirm.js`, `training-manager.js` (supervision), `resources.js`; `agents/shared` has `model-router`, the shared approval queue (v2), `permissions`, `protocol`; `scripts/lib/agent-eval` is the independent verifier. | Do **not** build parallel copies. See `MODEL_STUDIO_MERGE.md`. |
| SovereignMind / SovereignClaw adapters | `agents/sovereignmind` (34 JS files), `agents/sovereignclaw` (12), `agents/shared` (22). Each is its **own OS process** with its own data folder, token and loopback API, managed by `electron/lib/sovereign-manager.js`. Extensive M3.x security reports exist; release gate BLOCKED. | The spec's "adapter contracts" must target that real process/HTTP boundary. Not verified end to end for Dual-Brain. |
| `docs/agents/DUAL_AGENT_ARCHITECTURE.md` | **Already exists** (M1 dual-agent spec for Mind + Claw). Dual-Brain is a different concept (two *models* under one chat), so naming must not collide. | Keep `docs/dual-brain/` separate and cross-link. |

## 3. Host facts (measured on this machine, 2026-11-10)

* Windows 11 (10.0.26300), Ryzen 7 5700U, 16 threads, **31.31 GiB RAM, 16.04 GiB free at probe time** (browser and other apps open).
* Ollama **0.40.16** installed and reachable; installed models: `nomic-embed-text`, `qwen2.5:7b-instruct`, `qwen2.5-coder:7b`. **Neither `gpt-oss:20b` nor
  `qwen3.5:9b` is installed**; nothing was downloaded. No `OLLAMA_*` environment overrides are set. LM Studio CLI present; llama.cpp not.
* **Load/unload measured with `qwen2.5-coder:7b`** (installed, nothing else loaded, CPU-only): load 9.3 s; resident memory +4.52 GiB for a
  4.36 GiB model (about 1.04x); `/api/ps` reported 4.72 GiB, `size_vram` 0, context 4096; `keep_alive: 0` returned HTTP 200 and `/api/ps` showed
  the model gone after 566 ms; memory came back (+4.64 GiB). So **unload must be confirmed by `/api/ps` and memory, not by the HTTP status**, and
  the approach works on this Ollama version. This is a 7B model, **not** evidence about the two target models.
* Planning admission (download size + 0.5 GiB per 4K context, floor 4 GiB): **`qwen3.5:9b` would be admitted (headroom 3.9 GiB, marginal);
  `gpt-oss:20b` would NOT (headroom -2.5 GiB at 16.0 GiB free)**. The spec's 17.8 GiB "inference budget" is not available on this machine
  while normal applications are open. Admission must be decided from memory measured at the moment of the request.

## 4. External claims in the spec

| Claim | Status |
|---|---|
| `gpt-oss:20b` on Ollama, ~14 GB, tools + thinking, Apache-2.0 | **Verified from ollama.com/library/gpt-oss (read 2026-11-10)**: 14 GB, context 128K, Apache 2.0, tools and configurable reasoning supported. Not downloaded or run here. |
| `qwen3.5:9b` 6.6 to 7.6 GB | **Verified (ollama.com/library/qwen3.5)**: 6.6 to 7.6 GB, context 256K. The page lists input **text and image**: it is a multimodal checkpoint, not a code-only model; the spec's role text ignores that. Not downloaded or run here. |
| `OLLAMA_MAX_LOADED_MODELS`, `OLLAMA_NUM_PARALLEL`, `num_ctx`, `keep_alive`, `/api/ps` | `keep_alive: 0` and `/api/ps` **verified empirically** (above). The FAQ page I tried (a GitHub docs URL) returned 404, so the two environment variable names and their semantics are **unverified from documentation** here. `num_ctx` took effect (`context_length` 4096 in `/api/ps`). |
| gpt-oss reasoning-effort control, JSON-schema outputs in Ollama | Reasoning effort: stated on the Ollama page. Schema-constrained output compatibility **unverified** for both target models; the adapter must probe at runtime (the spec says so too). |
| "Existing release-security constraints ... PR #17 open" | **Confirmed** (open; contained in this branch). |
| Quality of the two-brain split | **Unverified**; the spec itself requires the DB-6 benchmark. No quality claim is made. |

## 5. Security baseline (what is and is not enforced today)

* Enforced: sender guard on every IPC channel; command policy (PR #17); approvals for `write_file`/`run_command` in the native agent; Model
  Studio's fail-closed approval dialog and approval binding; no network code in Model Studio.
* **Not enforced: OS-level isolation.** The sandbox exists only on an unmerged experimental branch; it needs a provisioned Windows account,
  does not isolate loopback (so it cannot make "offline-only" an OS guarantee while Ollama listens on 127.0.0.1) and does not isolate
  world-readable reads. Per the spec's own rule, **unattended execution stays BLOCKED**; DB-1 to DB-5 are "reviewed mode" only.
* Offline-only today is a policy (`aihost.allowed`, CSP `connect-src`), not an OS boundary.

## 6. Baseline test results

Full repository suite on this branch before any DB-0 change: **6105 passed, 0 failed** (`eabd1a5`); re-run after the DB-0 changes: see
section 8. DB-0 adds no code under `electron/` or `dist/`.

## 7. Known blockers and risks for the next milestones

1. **Models not installed**: DB-2 needs ~14 GB (`gpt-oss:20b`) and ~7 GB (`qwen3.5:9b`) downloads, which need your explicit approval (disk and bandwidth).
2. **`gpt-oss:20b` is not admissible on this machine in its current state** (estimate; not tested because not installed). Dual-Brain would
   report `BLOCKED_RESOURCE` unless memory is freed; a fallback (for example `qwen3.5:9b` alone) must be an explicit choice, never silent.
3. **Foreign inference users**: a shared Ollama may already hold models for other applications, and **SovereignMind/SovereignClaw call the
   model server on their own** (their processes are independent). Without one lease authority two models can be resident at once. DB-3 must
   detect and respect foreign loaded models (block, never unload another application's model) and the agents must go through, or at least be
   visible to, the same lease.
4. **Managed Ollama instance** (own port + environment) means starting a process: a new privileged operation needing an approval and the
   supervised-launcher pattern from Model Studio, not a silent spawn.
5. **No OS sandbox** (section 5): unattended execution and "offline guaranteed" cannot be claimed.
6. **Qwen3.5 is multimodal**; structured-output and tool-call behaviour of both models on this Ollama version is untested.
7. PR #17 is still open: any change to `proc.js`, `cmdpolicy.js`, IPC guard or process control must wait for its review outcome.

## 8. Re-run after DB-0 changes

Full repository suite after adding the docs and the probe script: **6105 passed, 0 failed**, identical to the baseline (`node test/run.js`, nothing else running).

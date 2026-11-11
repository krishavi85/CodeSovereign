# DB-1: Dual-Brain orchestrator control plane (report)

Branch `feat/dual-brain-db1`, fast-forwarded to `feat/sale-2` @ `1119c60` first (the branch was empty; this puts DB-1 on the same registry file and gives the migration number **7**).
Local only; nothing pushed or merged; PR #17 and every other review branch untouched. **No model was run, downloaded or contacted; no network; no process started.**
The "brains" are deterministic mock functions with the interface the real adapters (DB-2) will have.

## Verdict: **PASS for the DB-1 gate** (state, contracts, approvals, leases and the verifier boundary are fixed before any expensive inference exists)

## 1. What was built (`electron/lib/dual-brain/`, migration 7, 11 `dualbrain:*` channels, `window.desktop.dualBrain`)

| Part | Behaviour |
|---|---|
| Run state machine | `created -> awaiting_approval -> approved -> planning -> executing -> verifying -> (repairing -> verifying)* -> verified`, plus `failed`, `cancelled`, `blocked` (a blocked run can be re-approved and run again). Enforced by a database trigger; `verified`, `failed`, `cancelled` are final. Every state change writes an event and a checkpoint. |
| Contracts (`contracts.js`) | Task contract, plan, patch proposal, handoff, all `additionalProperties:false`. Paths must be relative, forward-slash, no traversal / drive / UNC / ADS colon / `.git` / `node_modules` / `.env*` / key files; max 10 files, 20 KB each. A brain cannot add a verdict, a tool call or a permission field; a plan step type outside analyze/design/implement/test is refused. |
| Handoffs | A handoff is `{from,to,artifactId,sha256}` and nothing else. The receiver re-reads the stored artifact and checks the hash; a mismatch fails the run (`INTEGRITY`). |
| Mock brains | Brain A plans, Brain B proposes patches; behaviour is driven by markers in the goal (`[mock:bad-first]`, `always-bad`, `escape-path`, `self-verify`, `request-tool`, `oversize`, `crash-a/b`) so every failure path is testable. |
| Independent verifier (`verifier.js`) | Not a model. Re-parses the stored bytes, re-validates the contract and every path, checks size, secrets (dataset scanner), embedded instructions to an AI, and the run's acceptance checks. Only its result can make a run `verified`. |
| Compute lease (`lease.js`) | One authority for inference **and** training (`compute_leases`, unique index: at most one active lease). Admission uses memory measured at the request, keeps a 4 GiB floor, refuses with `BLOCKED_RESOURCE`; a model loaded by another program is refused (`FOREIGN_MODEL_LOADED`, nothing unloaded); a held lease gives `LEASE_BUSY`. Only one brain computes at a time (events show strict acquire/release alternation). |
| Approvals | A run is approved through the same fail-closed native dialog as Model Studio, bound to the run's exact parameters (goal hash, both models, repair limit, acceptance checks), single use. The dialog says "proposals only; nothing is written to your projects". |
| Capability policies | Fixed rows: `brain_a: plan.propose, review.propose`; `brain_b: patch.propose`; `verifier: verify.run`. None has apply, command, network, approve, permission or registry capability. |
| Recovery | At start, a run found mid-flight becomes `failed / APP_RESTART` (never resumed silently) and a lease left active is released. Cancel is checked between steps; leases are released in `finally`. |
| IPC | 11 guarded channels, request and response schema-validated, no paths (patch files are displayed as `target` names), flag `dualBrainEnabled` default OFF (env `CODESOVEREIGN_DUALBRAIN=1`), nothing created on disk while off. |

### Database-enforced rules (a bug or a hostile adapter in the controller cannot bypass them)
`verified` only with a **passing verification by `independent-verifier-1` of the run's latest patch, matching its sha256**; legal-transition graph; run goal/models/limit fixed; contiguous append-only event journal; immutable artifacts (and producer must match kind: only Brain A writes plans, only Brain B patches); append-only verifications; fixed capability policies; one active lease; leases never deleted.

## 2. Tests (new: 158 checks)

| Suite | Checks | Covers |
|---|---|---|
| `dualbrain-core` | 94 | 17 unsafe paths, injected fields, handoff contract; verifier alone (9 cases); **database guards driven directly** (illegal transitions, `verified` without / with wrong-name / wrong-hash / earlier-patch / failing verification, finality, immutability, producer/kind, journal gaps, policies, single lease); approvals (decline, confirm, deny, closed model set, wrong-role model); happy path (events, tasks, artifacts, leases, checkpoints, audit); repair once, repair limit, limit 0; 6 misbehaving brains; tampered plan between the brains; blocked on low memory then re-approved and completed; foreign model; a training lease blocking inference; second run refused; cancel; restart recovery; flag off |
| `dualbrain-ipc` | 64 | guard (11 channels x 3 senders), 20 rejected requests (`verdict`, `permissions`, `outputPath`, bad ids, `__proto__`, unsafe acceptance path), round trip over IPC, no paths in any response, flag off, preload equality, static: no process/network/eval/fs import, no agent references it, packaging |

Repeated runs: identical. Defects the tests/packaged run found in my code (fixed): the run-parameters event carried a `path` key that the response guard (correctly) blocked in the packaged journal view; the first patch-display attempt used `files`, also blocked; leftover empty scaffold directories failed the static scan; the stale-lease recovery runs at first use (test order).

## 3. Packaged app (unpacked build, throwaway profile; `scripts/dual-brain/db1-packaged.js`; 15 of 15 PASS)

11-method bridge; off by default; seven unsafe requests refused; run created and held for approval; **approval dialog left untouched -> denied by timeout**; start without approval refused; after restart the run persists; **fixture**: the approval click cannot be scripted, so with the app closed the run's status was set `awaiting_approval -> approved` in the registry (a legal transition); the run then executed through the packaged bridge with the mock brains and ended `verified` by the independent verifier, two tasks, plan + patch proposal with hashes, lease events strictly alternating, no lease left, migration 7, audit chain verifies. Evidence: `docs/dual-brain/evidence/db1-packaged.json`.

## 4. Not done / limits (stated plainly)

* **No real model.** gpt-oss-20b and Qwen3.5-9B are not downloaded or run (DB-2 needs your approval for ~14 GB + ~7 GB). Typed-output behaviour of real models, streaming, cancellation of a live generation, load/unload confirmed by `/api/ps` and memory, and crash recovery of a model server are all unbuilt. The lease admission uses an injected memory measurement (tests) or `os.freemem()`; foreign-model detection is an injected function until DB-2 wires `/api/ps`.
* **The training manager does not yet take the lease.** The authority and its database rule are shared and tested with a training-kind lease, but Model Studio's training-manager was not modified (it is PR 3 code); wiring it is a small follow-up.
* **Proposals only.** Nothing applies a patch, edits a project or runs a command; "apply" would need the existing file/command approval queue (DB-4) and, for unattended use, a verified OS boundary (DB-7). There is no OS isolation here: the orchestrator runs in the Electron main process, and database triggers protect the registry from logic slips, not from arbitrary code in the process.
* The verifier checks structure, safety and the run's stated acceptance checks; it does not run tests in a workspace (no workspace exists yet). Acceptance checks are visible to Brain B (it needs them), so they are requirements, not hidden tests; held-out benchmarking is DB-6.
* No UI (DB-5). SovereignMind / SovereignClaw / native-agent adapters (DB-4) and the question of how they take the lease remain open design items from DB-0.
* The migration number 7 follows SALE-2; DB-0's plan said 5 and is superseded by this note. Release gate remains **BLOCKED**; M3.16 Windows isolation not executed.

## 5. Full repository suite

The full run on the tree before the last edit: **6799 passed, 1 failed**. The one failure (`modelstudio-ipc`: the preload slice test matched my new `dualBrain` block placed before `hermes`) was fixed by moving the block ahead of `modelStudio` in the preload; `modelstudio-ipc` (102), `dualbrain-*` (158) and `sale-ipc` (73) were re-run afterwards and pass. I did not repeat the ~10-minute full run after that one-block move.

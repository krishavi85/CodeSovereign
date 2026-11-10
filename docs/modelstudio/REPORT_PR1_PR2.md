# Sovereign Model Studio, PR 1 + PR 2: report

Branch `feat/app-sovereign-agents` (local commits only; nothing pushed, no PR created, PR #17 untouched). Windows 11, Node 24.22,
Electron 43.6.0. **No training was run and none can be run in this build; no model was downloaded.** The production release gate stays
BLOCKED. All controls described are application-level, not OS isolation.

Terms used below: **Demonstrated** = executed for real in the actual Electron app or Electron main process on this machine.
**Tested** = covered by the repository's test runner on throwaway fixtures, in plain Node. **Designed** = written down or
partly coded but not exercised.

## 1. Baseline check

Every file the spec names exists in this worktree (see [BASELINE_VERIFICATION.md](BASELINE_VERIFICATION.md)). Names were adapted to
reality: IPC registration goes through the existing sender guard, so `ipc.js` receives the guarded `handle` instead of touching
`ipcMain`; the runner is the repo's own dependency-free `test/run.js`. The spec's external claims (Qwen3.5-9B license, ~22 GB VRAM
figure, advice against 4-bit QLoRA) are marked unverified; the context length and hybrid layout were **seen on the public model card**
(one fetch, not pinned to a revision) and the card describes a vision-language checkpoint, which the spec's "text/code only" plan has
to handle in PR 3.

## 2. What was demonstrated (real runs)

| Claim | How it was shown |
|---|---|
| `node:sqlite` works in the Electron main process | A throwaway Electron 43.6.0 app created tables with foreign keys and read a row back (SQLite 3.53.4, Node 24.20.0 inside Electron). **Not** shown in a packaged asar build. |
| The registry, migrations, audit chain, dataset import, verify, capability check and BLOCKED job all work inside Electron's main process | A second throwaway Electron app loaded this worktree's `electron/lib/modelstudio`, imported a temp repository (1 example, `verify` ok, registry version 2, audit chain ok over 8 events), asked for a CPU job and got `BLOCKED_RESOURCE, BLOCKED_MODEL, BLOCKED_NOT_IMPLEMENTED`. |
| The real host is not capable of 9B bf16 LoRA | Measured with the app's own `hardware.probe(app)` in Electron: AMD Ryzen 7 5700U, 31.3 GB RAM, AMD Radeon integrated graphics, no NVIDIA GPU. Classified `integrated-or-unsupported`, best tier `inference-only`; a CPU request returns `BLOCKED_RESOURCE` with four remediation lines. (31.3 GB is also under the 32 GB floor.) |
| Flag OFF changes nothing visible; flag ON adds the nav entry and screen | The real app (`electron .` with a throwaway profile) was driven over the DevTools protocol: with the flag off the rail is `welcome, agent, ide, settings`, every Model Studio call except `status`/`setEnabled` answers `MODEL_STUDIO_DISABLED`, a request carrying `outputPath` is rejected `BAD_REQUEST`, and no registry exists (`registryVersion: null`). A real click on the Settings switch turned it on: rail gained `modelstudio`, the screen showed the "NOT available in this build" banner, the host classification and remediation; the audit trail held one hash-chained `flag.set`; clicking the switch again removed the nav entry. |
| The sender guard protects the new channels | Tested (below); in the real app the page is the trusted sender, so only the positive path was exercised live. |

Not demonstrated live: importing a dataset **through the real window** (needs the native folder dialog, which cannot be driven here);
that path is covered by the Electron-main run above and by tests.

## 3. What was tested (node test/run.js, throwaway fixtures)

New files: `test/modelstudio-foundation.test.js` (102 checks), `test/modelstudio-ipc.test.js` (89), `test/modelstudio-dataset.test.js`
(175), helper `test/modelstudio-common.js`. Full suite (`node test/run.js`, quiet machine, final tree): **5888 passed, 0 failed** (5522 existing checks + 366 new). The existing suite alone was run first on the tree with the PR 1 wiring in place: 5522 passed, 0 failed. One earlier full run, made while I was also running my own tests and an Electron probe, reported 1 failure in an unrelated timing-sensitive race test (`agents-m315-race`: "every write that reported success exists at the real path"); it passed 3 times in a row alone and the later quiet full run was clean, so I treat it as load-induced, but I did not investigate it further.

Foundation: 15 tables + migrations (versioned, checksummed, newer/edited refused), no BLOB column, integrity triggers (append-only audit,
immutable datasets, job binding, terminal states, immutable checkpoints/artifacts, `requires_remote_code` fixed at 0, safetensors only),
state machine (all 14 states, no terminal state reaches RUNNING, resume creates a linked attempt), capability matrix and dev-host
classification, policy (path traversal, forbidden options, default-deny network), flag defaults, schemas, stubs refuse, per-agent
`model_versions`/`deployments` rows.

IPC/UI/packaging: all 14 channels refuse a foreign page, sub-frame and frameless sender; unknown properties (output path, executable,
`trust_remote_code`, raw path as id, `__proto__`) rejected; responses validated and path-free; preload exposes exactly the registered
channels; `build.files` covers every new file (`path.matchesGlob` over the real patterns, no new dependency); flag-off rail is
byte-identical; Model Studio appears nowhere in any agent, MCP bridge or command-policy file (scan of `agents/` and six app files).

Dataset factory: clean import with schema-valid examples and manifest; license block/allow matrix (none, GPL, proprietary, public
claim, declared mismatch, ownership attestation, eval-only scope), blocked repository never opened (spy on `fs.openSync`); secrets, PII,
private keys, injection markers, binary/UTF-16/invalid UTF-8/oversize/minified, syntax error rejected, token window; rejected records
have no target and are disjoint from included content; junction/symlink and traversal; replaced-folder detection; exact and near
duplicates; split determinism, ratios, no repository/content/cluster in two splits, near-duplicate repositories in the same split
(25 seeds), chronological hold-out; sealed collection kept apart and cross-checked in both directions, never bindable to a job;
tamper detection (edited example, forged file + forged manifest, deleted file, planted file, relabelled split, edited role, corrupt
manifest, traversal name, job refuses a tampered dataset); atomic publish with an injected failure; caps; busy lock; chat records.

Test caveats: file symlinks need a privilege this machine lacks, so that single branch printed "not exercised" (directory junctions
were exercised). One test was flaky while writing (it depended on a random temp path) and was fixed; the dataset suite then passed
repeatedly (see section 6).

## 4. Deliverables

PR 1: ADRs 0001-0009, [security + threat model](SECURITY_AND_THREAT_MODEL.md), JSON schemas (dataset example, rejection, manifest,
base model, model version), SQLite schema + 2 migrations ([REGISTRY_SCHEMA.md](REGISTRY_SCHEMA.md)), job state machine, hardware
matrix, feature flag, Settings switch + nav entry + screen, `window.desktop.modelStudio` bridge, modules under
`electron/lib/modelstudio/` and `dist/app.modelstudio.js` + `dist/modelstudio/`.
PR 2: [Dataset Factory](DATASET_FACTORY.md) as listed in the task.

## 5. Deviations and decisions

* Dataset Factory in Node, not Python (ADR 0006): testable here; a Python interpreter exists but no ML packages were probed.
* Token lengths are estimates (3 chars/token); the real tokenizer is unavailable offline.
* A small Settings card holds the switch (needed to turn the feature on). It is the only visible addition while the flag is off.
* `dist/app.js` got one `else if` line and `dist/index.html` two script tags; `electron/main.js` one block; `electron/preload.js` one object.
* A job whose preflight passes still ends at `BLOCKED_NOT_IMPLEMENTED`: there is no worker.
* The seeded base model is `unverified` with no pinned revision; a job needs an approved, pinned, license-verified model.

## 6. What is NOT done / not verified

* No training, evaluation, registry promotion, deployment, feedback loop, release hardening or SovereignMind/SovereignClaw integration (PR 3-9).
* No packaged build was made; `node:sqlite` and the new files were **not** checked inside an asar (only `build.files` globs were checked).
* No installer was run; no model weights were fetched; no GPU exists here.
* The native "Choose a folder" dialog and a real-window dataset import were not driven.
* Detection quality is heuristic: secrets/PII (no free-text PII), licenses (phrase-based, copyleft refused wholesale), near-duplicates
  (MinHash estimate), injection markers, quality scores (uncalibrated). Syntax checks exist only for JSON and JavaScript.
* Chronological hold-out uses file modification time (weak proxy). A single-repository dataset has no meaningful validation/test split.
* Integrity is application-level: someone able to rewrite both the registry database and the dataset folder can forge a consistent state.
* Importing runs on the main process event loop (async, capped), with no progress or cancel.
* `dataset_sources` keeps one row per approved folder: importing the same folder twice overwrites its `dataset_id` link (the manifests keep full provenance).
* Dataset-import flakiness check: 10 consecutive runs of the dataset suite all passed (174 checks each at that time, on random temp paths)
* The spec's Unsloth VRAM figure, QLoRA advice, Qwen license and architecture claims remain unverified.

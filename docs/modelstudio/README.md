# Sovereign Model Studio (SMS)

An offline-first subsystem for preparing datasets and (in later PRs) fine-tuning, evaluating, registering and deploying open-weight
models for the app's agents. First target: Qwen/Qwen3.5-9B -> "SovereignCoder-9B-v1" (bf16 LoRA, text/code only).

## Status of this branch

| PR | Scope | State |
|---|---|---|
| 1 | Foundation and threat model | implemented here (local commit) |
| 2 | Dataset Factory | implemented here, in Node (local commit) |
| 3 | Job control plane with a **mock** worker ([TRAINING_JOBS.md](TRAINING_JOBS.md)); no real training | implemented here (local commit) |
| 4-9 | Real training worker/framework adapters, evaluation, registry/deployment, verified feedback, release hardening, SovereignMind/SovereignClaw integration | **not started** |

**No training exists in this build, none was run, and no model was downloaded.** No GPU is available on the development machine.
Production release gate: still BLOCKED (unchanged by this work).

## Turn it on

Off by default. Either Settings -> "Model Studio" -> switch, or the developer variable `CODESOVEREIGN_MODEL_STUDIO=1`. The state is
`modelStudioEnabled` in `desktop-state.json`. While off, the rail button and the screen do not exist and nothing is written to disk.

## Where things are

* Main process: `electron/lib/modelstudio/` (`controller`, `ipc`, `policy`, `dataset-service`, `model-registry`, `migrations`,
  `experiment-store`, `artifact-store`, `audit`, `capability`, `state-machine`, `schema`, `stubs`, `dataset/*`, `schemas/*.json`).
* Page: `dist/app.modelstudio.js`, `dist/modelstudio/view.js`.
* Bridge: `window.desktop.modelStudio` (preload) -> channels `modelstudio:*` (22), guarded and schema-validated.
* Tests: `node test/run.js modelstudio` (`modelstudio-foundation`, `modelstudio-ipc` incl. the page/flag-off checks, `modelstudio-dataset`, `modelstudio-trainjobs`, `modelstudio-authz`).

## Documents

* [BASELINE_VERIFICATION.md](BASELINE_VERIFICATION.md): the spec checked against this repository; what is unverified.
* [SECURITY_AND_THREAT_MODEL.md](SECURITY_AND_THREAT_MODEL.md)
* [HARDWARE_CAPABILITY_MATRIX.md](HARDWARE_CAPABILITY_MATRIX.md)
* [JOB_STATE_MACHINE.md](JOB_STATE_MACHINE.md), [REGISTRY_SCHEMA.md](REGISTRY_SCHEMA.md)
* [DATASET_FACTORY.md](DATASET_FACTORY.md) (PR 2), [TRAINING_JOBS.md](TRAINING_JOBS.md) (PR 3), [ACCEPTANCE_PR1_PR2.md](ACCEPTANCE_PR1_PR2.md), [ACCEPTANCE_PR3_1.md](ACCEPTANCE_PR3_1.md)
* [adr/](adr/) decision records 0001-0012
* [REPORT_PR1_PR2.md](REPORT_PR1_PR2.md): what was demonstrated vs. only tested vs. only designed, and what is missing.

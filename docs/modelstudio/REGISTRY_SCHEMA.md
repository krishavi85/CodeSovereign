# Registry schema (SQLite, `node:sqlite`)

Source of truth: `electron/lib/modelstudio/migrations.js` (migration 1 = tables, migration 2 = indexes + integrity triggers). Database
file: `<userData>/modelstudio/registry.sqlite`. Metadata only; files live under `<userData>/modelstudio/store/`.

| Table | Holds | Notes |
|---|---|---|
| `base_models` | open-weight base models | `requires_remote_code` is CHECKed to 0, `weights_format` to `safetensors`; `revision` must be a 40-char commit or NULL (NULL blocks jobs); seeded `qwen3.5-9b` is `unverified` |
| `datasets` | one row per immutable dataset manifest | `role` train / sealed_eval; `manifest_hash`; triggers forbid UPDATE of identity/hash columns and DELETE |
| `dataset_sources` | provenance + license verdict per approved folder | `approved_path` is main-process-only and never returned to the page; `status` approved -> provenance_recorded -> ingested / blocked |
| `dataset_examples_index` | per-example index of **included** examples | content hash, repository, split, near-duplicate cluster, LSH band keys (used for the sealed contamination check) |
| `experiments` | base model + dataset + config | |
| `training_jobs` | one job | 14-state CHECK; bound to `dataset_manifest_hash` and `base_model_id` for life; terminal states frozen by trigger; `parent_job_id` links a retry |
| `job_attempts` | attempts of a job | `resumes_attempt_id` links a resume to the attempt it continues |
| `checkpoints` | checkpoint **metadata** (relative path, sha256, size) | format CHECKed to `safetensors`; rows immutable; never the bytes |
| `metrics` | per-step values | |
| `evaluations`, `evaluation_cases` | evaluation runs and per-case outcomes | empty until PR 4 |
| `model_versions` | immutable adapter / merged / base versions | `agent_scope` in `shared, codesovereign, sovereignmind, sovereignclaw`; `UNIQUE(name, version, agent_scope)`; artifact hash frozen once set |
| `deployments` | a model version deployed to one agent via one runtime | `agent` and `runtime` CHECKed; `previous_deployment_id` for rollback; **per agent**, so SovereignMind and SovereignClaw can be deployed independently later (PR 9) |
| `approvals` | human approvals (promotion, deployment) | empty until PR 5 |
| `audit_events` | append-only, hash-chained history | UPDATE/DELETE refused by trigger; `verify()` walks the chain |

Rules enforced by the migration runner: applied once in a transaction, sha256 recorded per migration, a registry from a newer build is
refused (`REGISTRY_TOO_NEW`), an edited migration is refused (`REGISTRY_MIGRATION_MISMATCH`), and a `.bak-v<N>` copy is written before an
existing database is upgraded.

JSON Schemas (draft-07, `electron/lib/modelstudio/schemas/`): `dataset-example`, `dataset-rejection`, `dataset-manifest`, `base-model`,
`model-version`. A small in-repo validator (`schema.js`) implements the keywords they use.

## Migration 3 (PR 3, job control plane)

* `approvals`: + `params_hash`, `params_json`, `expires_at`, `consumed_job_id`; triggers: parameters fixed, decided once, consumed once, never deleted.
* `training_jobs`: + `adapter`, `config_json`, `progress`, `resource_json`, `output_rel`. `job_attempts`: + `heartbeat_at`, `pid`, `start_step`.
* `job_logs` (new): structured log + crash/recovery evidence, append-only (UPDATE/DELETE refused).

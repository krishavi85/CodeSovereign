# ADR 0003: Datasets are immutable, hash-addressed manifests

Status: accepted (PR 1/2).

## Decision

A dataset is a folder of JSONL files plus `manifest.json`. The dataset id is derived from the content, not from time.

## Details

* `manifest_hash` = sha256 of the canonical manifest; the manifest lists each file's sha256 and a `content_root` over the examples; the registry stores the manifest hash again.
* Built in a staging folder and published with one directory rename; files are then marked read-only. A dataset is never edited: a different import is a different dataset.
* Every training job binds to a manifest hash; `resolveTrainingManifest()` re-verifies before binding.
* `verify()` re-derives example hashes, split labels and the leakage invariants from the files themselves.

## Trade-offs

Limit: someone who can rewrite both the registry and the files can forge a consistent state (application-level integrity, not OS isolation).

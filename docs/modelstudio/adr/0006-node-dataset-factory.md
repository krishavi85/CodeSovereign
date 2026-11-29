# ADR 0006: Dataset Factory in Node instead of Python (deviation from the spec)

Status: accepted (PR 1/2).

## Decision

The spec proposes Python under `python/modelstudio/data/`. PR 2 is implemented in Node under `electron/lib/modelstudio/dataset/`.

## Details

* Reason: it can be tested in this repository's runner (`node test/run.js`) with no Python environment, and the host has no verified ML stack.
* A Python interpreter answers `python --version` on this machine, but no package was probed; adding a Python dependency for data work would add a runtime the app does not ship.
* Training (PR 3) will still need Python; the manifest format is language-neutral JSONL so a Python worker reads it unchanged.
* Token lengths are an **estimate** (3.0 characters per token) because the base model's tokenizer is not available offline; the manifest says `tokenizer.exact:false` and PR 3 must re-check with the real tokenizer.

## Trade-offs

Consequence: no syntax checkers for Python/Go/Rust etc. (only JSON and JavaScript are parsed, in-process); those files are marked `unchecked`.

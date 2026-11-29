# Dataset Factory (PR 2)

Implemented in **Node** (`electron/lib/modelstudio/dataset-service.js` + `dataset/*`), a documented deviation from the spec's Python
(ADR 0006). Input: folders the user chose in a native dialog. Output: an immutable, hash-addressed dataset under
`<userData>/modelstudio/store/datasets/<id>/` (or `.../sealed/<id>/` for a sealed evaluation collection).

## Pipeline

1. **Approve a source.** `datasetPickSource` opens the native folder dialog in the main process. The path is canonicalised
   (`realpath`), must be a directory and not a drive root or the home folder itself. The page receives only an opaque `src_...` id and a
   display name.
2. **Discover repositories.** The folder itself if it contains `.git`, else every repository found up to two levels below it, else the
   folder as a single unversioned source. The commit id is read from `.git/HEAD` as plain files (no `git` process).
3. **Provenance + license verdict, before reading any file** (`dataset_sources`, audit event `dataset.source.provenance`):
   detected license (LICENSE/COPYING text, else the `license` field of `package.json` / `Cargo.toml` / `pyproject.toml`),
   the user's declared license, ownership (`owned` needs an explicit attestation; `third_party` needs a permitted detected license) and
   permission scope. A blocked repository is **never opened** (tested by spying on `fs.openSync`).
4. **Safe walk** (`ingest.js`): links/junctions are not followed, `.git` `node_modules` `dist` `build` ... are skipped, nested
   repositories are skipped, sensitive names (`.env`, `*.pem`, `id_rsa`, `credentials.*`, ...) are never opened, caps on files (20,000),
   bytes (512 MiB), file size (256 KiB), depth; strict UTF-8 (UTF-16 and invalid bytes skipped), NUL bytes = binary, BOM stripped, CRLF
   -> LF, minified/generated files skipped.
5. **Per-file gates**: injection markers -> reject; typed secret/PII scan (+ the builder-bridge `redact()` catch-all) -> redact with
   `[REDACTED:kind]`, private key -> reject, more than 3 secrets -> reject; syntax check on the original text (JSON via `JSON.parse`,
   JavaScript via the vendored `acorn`; other languages are `unchecked`); size/token window; quality score.
6. **Normalisation** to the spec's example schema. A code file becomes one deterministic `code_completion` example (the first 35-65% of
   the lines, cut at a line boundary chosen by the content hash, is the prompt; the rest is the target). A `.jsonl` file of
   `{messages:[...]}` records becomes `chat_sft` examples when the last message is a non-empty assistant reply. No model writes any
   example text.
7. **Dedup**: exact (same file content, at any path or in any repository) and near-duplicate (MinHash 128 x LSH 32x4 over word
   5-grams, estimated Jaccard >= 0.80).
8. **Contamination check** against the other side: a training import drops anything that equals or nearly equals an example of a sealed
   collection; a sealed import drops anything that is already in a training dataset.
9. **Repository-aware split** (`repo-group-hash-v1`, default 85/10/5, seeded; optional chronological hold-out). The unit is a group of
   repositories, merged when a near-duplicate link crosses them.
10. **Manifest**: files are written to a staging folder, hashed, published with one directory rename, marked read-only, and registered in
    SQLite (`datasets`, `dataset_examples_index`, `dataset_sources`) in one transaction.

## What is stored

```
datasets/ds_<16 hex>/ manifest.json  examples.train.jsonl  examples.validation.jsonl  examples.test.jsonl  rejected.jsonl
sealed/ds_<16 hex>/   manifest.json  examples.sealed.jsonl  rejected.jsonl
```

`rejected.jsonl` entries are `{label:"rejected", source_uri, repository_id, reasons[], content_hash}`: **no target, no messages**, so a
rejected candidate can never be read as a supervised target (schema-enforced and tested). Rejected content is not stored.

## Reasons a candidate is rejected

`possible_prompt_injection`, `private_key_material`, `secret_dense`, `syntax_error`, `too_short`, `too_long`, `low_quality`,
`exact_duplicate`, `sealed_contamination`, `overlaps_training_data`, `bad_json`, `bad_chat_record`, `no_assistant_target`,
`no_user_turn`; plus path-level skips: `symlink`, `sensitive_path`, `binary`, `not_utf8`, `too_large`, `minified`, `minified_or_generated`,
`generated`, `nested_repository`, `escapes_source_root`, `unreadable`, `too_deep`, `empty`, `not_a_regular_file`.

## Verification (`datasetVerify`, and automatically before a job binds)

File bytes vs manifest; manifest self-hash; manifest hash vs the registry; no unlisted file in the folder; every example re-hashed from
its own content and checked against the schema; content root; split label vs file; **no repository, no content hash and no near-duplicate
cluster in two splits**; a training dataset contains no sealed example.

## Known limits (honest list)

* Token lengths are **estimates** (3 chars/token), not the model's tokenizer.
* Secret/PII detection is pattern-based: it misses unknown formats and free-text personal data.
* License detection is phrase-based and not legal advice; copyleft is refused wholesale.
* Syntax checking exists only for JSON and JavaScript.
* Near-duplicate detection is an estimate (MinHash) and buckets above 200 members are skipped; paraphrase is not detected.
* Chronological hold-out uses file modification time, a weak proxy for commit time.
* One import runs at a time on the main process (async, capped); there is no progress reporting or cancel.
* A dataset from a single repository cannot have a meaningful validation/test split (the manifest says so).
* Quality scoring is a heuristic and has not been calibrated against model outcomes.

# ADR 0008: Repository-aware splitting and a sealed evaluation collection

Status: accepted (PR 1/2).

## Decision

Splits assign whole repository groups; near-duplicate repositories are merged into one group; the sealed collection is separate and cross-checked.

## Details

* Algorithm `repo-group-hash-v1` with an explicit seed, default 85/10/5, optional chronological hold-out (file modification time: a weak proxy, flagged in the manifest).
* With fewer than three repository groups the hold-outs may be empty; the manifest records warnings instead of faking a split.
* Sealed collections live in `sealed/`, can never be bound by a job (`SEALED_NOT_FOR_TRAINING`), and are checked against training data in both directions (exact hash + near-duplicate band overlap).

## Trade-offs

Consequence: a dataset made from a single repository cannot have a meaningful test split.

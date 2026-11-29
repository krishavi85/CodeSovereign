# ADR 0007: Conservative license policy; public is not permission

Status: accepted (PR 1/2).

## Decision

Unknown, ambiguous, copyleft and non-commercial licenses block a repository; the only override is the user's explicit ownership attestation.

## Details

* Allowed for third-party code: MIT, Apache-2.0, BSD-2/3-Clause, ISC, Unlicense, CC0-1.0, 0BSD, Zlib.
* Blocked: GPL/AGPL/LGPL/MPL/EPL, CC-BY-NC, SSPL, BUSL, proprietary, unknown, ambiguous (several licenses, one not allowed), declared-vs-detected mismatch.
* `permission_scope: eval_only` sources can only go into a sealed evaluation collection.
* Provenance and the verdict are recorded **before** any file of the repository is read; a blocked repository is never read.

## Trade-offs

This is a filter, not legal advice. Whether a model trained on copyleft code is a derivative work is unsettled; the build refuses rather than guesses.

# SALE-3: collect -> validate -> publish pipeline, citations, disputes, freshness (report)

Branch `feat/sale-3` (from `feat/dual-brain-db3` @ `e10fda0`, so it sits on the shared registry with migrations 1-9; SALE-3 itself needs no migration). Local only; nothing pushed or merged; PR #17 untouched. No model, no real-site request.

## What changed
| Part | Behaviour |
|---|---|
| Optional pipeline | Two new schedule settings, both **off by default**: `validateAfterSync` and `publishAfterValidate`. When on, a collection job that brought new documents validates them (SALE-2 rules) and, if something was accepted, publishes a new snapshot. Results are on the job (`stats.pipeline`, `stats.published`); a failure is recorded as `pipeline_error` and does **not** fail the collection job; the previous snapshot keeps serving. Works for manual and scheduled runs (the scheduler calls the same job path). |
| Citations | `search` returns numbered `citations` (one per source document): title, URL, publisher host, `published_at`, `retrieved_at`, license, source revision, content-hash prefix. Each hit carries its `citation_id`. |
| Disputes | When sources disagree about something the question mentions, `search` returns `disputes` (kind, subject, qualifier, each value with its evidence class, "sources disagree; not settled") and does not return the held-back pages as answers. |
| Freshness | `knowledge()` reports oldest/newest accepted retrieval dates, documents past the 730-day window, the last collection (status, time) and the last publication time. |
| Behaviour fix | A page replaced by a newer version is now still served from the **active** snapshot until the next publication succeeds (it was dropped immediately, which made a failed publication lose content). Rejected, conflicted, stale and revoked documents are still never served. Found by the new test. |

## Tests (new: 17 checks, `test/sale-pipeline.test.js`, local web server)
Defaults (collect only); both settings on (3 documents -> feed discovery-only + 2 accepted -> snapshot 1); citations contents and numbering; unchanged re-sync does nothing; a changed page -> superseded + snapshot 2 + new date in the citation; freshness; two sources disagreeing on a release date -> both claims disputed, pages held back, `disputes` reported, unrelated question unaffected; a publication that fails after a sync (injected) -> job completed, `pipeline_error`, old snapshot serving; schema (booleans only, no auto-train/deploy). Existing `sale-*` suites unchanged and passing.

## Packaged app
Unpacked build of this branch: `scripts/sale/sale2-packaged.js` 18/18 and `scripts/dual-brain/db2-packaged.js` 17/17 (the latter updated: the two target models are now installed, so the "not installed" checks became "all four installed, none loaded"). Evidence: `docs/sale/evidence/sale3-packaged.json`, `docs/dual-brain/evidence/db3-packaged.json`. The new pipeline settings were exercised by tests, not by the packaged script.

## Not done / limits
* A feed-based source is still not re-checked when its feed bytes are unchanged (SALE-1 limitation): a page updated without a feed change is missed until the feed changes. Adding per-page conditional requests is the fix.
* Citations are metadata plus the chunk text; there is no quote-span highlighting and no UI (SALE-5). Keyword search only; no embeddings or ranking by evidence (SALE-4).
* The weekly scheduler timer exists but a real scheduled run against a real site has still never happened (needs your approval of a live source). Rules-based validation limits from SALE-2 stand (paraphrased attacks, single-source false facts). No OS isolation. Release gate **BLOCKED**.

## Full repository suite
**6890 passed, 0 failed** on this tree (includes DB-3 and the earlier branches it sits on).

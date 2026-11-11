# DB-4 and SALE-4: Dual-Brain workspace, Learning Center, resource measurements (report)

Branch `feat/db4-sale4` (from `feat/sale-3` @ `66a05d7`). Local only; nothing pushed or merged; PR #17 untouched. Release gate: **BLOCKED**.

## 1. What was built
| Part | Files |
|---|---|
| Dual-Brain workspace (flag-gated, OFF by default) | `dist/dualbrain/view.js` (pure rendering), `dist/app.dualbrain.js` (glue to the existing 13-method bridge) |
| Learning Center (flag-gated, OFF by default) | `dist/learning/view.js`, `dist/app.learning.js` (existing 24-method bridge) |
| Wiring | two `else if` routes in `dist/app.js`, four `<script>` tags in `dist/index.html`. **No new IPC, no new bridge method, no new privilege.** |
| Phase strings | status text now says DB-4 / SALE-4 (it still said DB-2 / SALE-2) |

Dual-Brain workspace: resources (free RAM, 4096 MB floor, shared compute lease holder, local model server state), every registered model with registered and **measured** footprint and what the memory check says right now (measured +15% + floor; gpt-oss:20b is shown as refused with the exact numbers and nothing offers to force it), new-run form (installed models only), run history, per-run conversation (You / Brain A / Brain B / Orchestrator / Verifier events), independent-verifier checks, tasks, artifacts (display only), failure code and recovery wording (BLOCKED is "blocked, not failed: nothing was forced"). Approve / Start / Cancel go through the existing bridge; approval is the native dialog.

Learning Center, six tabs: Overview (internet decision, snapshot, trust states, freshness, publish with explicit confirmation, rollback), Sources (licence, terms, every permission with state, limits, propose form with train fixed off, pause/resume/revoke, authority), Collection (all four automation settings shown, unchecked by default; fine-tune/deploy stated as unavailable; collect now; job history with trigger, counts, pipeline error; per-job fetch outcomes), Documents and review (queue, inspect provenance/findings/validation decisions, Review… = native dialog), Claims and conflicts, Search and citations (offline, numbered citations, disputes shown as disagreement, inspect).

## 2. Verification, mock separated from real
| Evidence | Kind | Result |
|---|---|---|
| `test/ui-dualbrain-learning.test.js` (pure rendering, escaping, what each click sends, flag-off byte-identical rail, wiring, no-network/no-eval source scan) | unit, fake bridge | **66 / 66** |
| `scripts/ui/ui-check.js` (real Electron main process + real renderer; real clicks, typing, DOM reads, screenshots; mock brains; no network) | **real UI**, real IPC, real registry | **38 / 38**, evidence `docs/ui/ui-check.json`, 11 screenshots in `docs/ui/` |
| Native approval dialogs inside the UI check | real dialog, left untouched | declined by timeout every time; the page says "Nothing was approved" |
| `scripts/dual-brain/bench.js` | **real** local models | section 3 |
| `scripts/sale/live-sources.js` | real network, **NOT RUN** (needs your two Approve clicks) | see section 4 |

UI findings: the first run exposed a hostile name check that I had wrong (the backend refuses markup in a source name, which is the better behaviour; the test now covers both outcomes and a seeded markup name shown literally). The Dual-Brain detail panel sits below the model table, so it now scrolls into view when a run is opened. The page never saw a path; markup in titles, goals, check names and page text appeared only as escaped text; `window.__pwn` stayed undefined.

## 3. Resource measurements (real, CPU only, Ryzen 7 5700U, 32 GB, `docs/dual-brain/evidence/db4-bench.json`)
| Model | Loaded size (/api/ps) | Registered estimate | Cold load + 1 token | Warm speed | Peak CPU / avg | Lowest free RAM | Unload confirmed |
|---|---|---|---|---|---|---|---|
| qwen2.5:7b-instruct | 4835 MB | 5500 | 11.0 s | 7.4 tok/s | 71% / 43% | 12605 MB | yes |
| qwen2.5-coder:7b | 4835 MB | 5500 | 9.7 s | 7.1 tok/s | 86% / 45% | 12752 MB | yes |
| qwen3.5:9b | 5901 MB | 7000 | 11.4 s | 5.3 tok/s | 83% / 42% | 11206 MB | yes |

Sequential Dual-Brain cycle (planner, confirmed unload, coder, confirmed unload): 41 s total, only one model loaded at any time, lowest free RAM 11341 MB, nothing left loaded afterwards.

* The registered estimates are 14-16% above the measured sizes, so the app's measured-footprint admission (measured +15%) is about right for these models.
* **gpt-oss:20b was not loaded.** At 17945 MB free the check needs 18096 MB (14000 estimate + 4096 floor): short by **151 MB**. That is a snapshot; it is close, and it is also only the registered guess (its real footprint has never been measured). Sequential operation does not help because this model alone is the problem. I did not lower the floor, change the estimate or free memory behind your back. Closing other applications until about 18.1 GB is free would let the existing check admit it, and the first real load would record its true footprint.
* Limitation of the harness: the process working-set column (82 MB) is not meaningful (model weights are memory-mapped, so it undercounts); the figures to trust are /api/ps sizes and system free memory.

## 4. Real-world learning verification: NOT done
Live retrieval, live change detection, a scheduled run and a kill-and-restart need the internet approval and a source approval, which only a human can give in the native dialog. `scripts/sale/live-sources.js` is ready (three pages of the official Python docs, robots.txt allows them, PSF licence, 20 s apart, at most two collections) and covers: live retrieval and provenance, validation on real pages, offline search after revoking internet, unchanged-page detection, a cron slot that fires by itself, and a kill during collection then restart with no duplicates. It is **not** a claim until it has run. What a public site cannot give: a page that changes on demand, a hostile page, two sources that conflict; those remain verified only against local test servers (mock) and the seeded hostile pages in the packaged check.

## 5. Security findings
* The screens add no privilege: same bridges, request and response schemas unchanged, no control that loads/downloads/forces/trains/deploys (asserted by source scan), source "train" cannot be set from the page, approvals only ever requested.
* Source-name markup is refused by the backend; page-derived text is escaped everywhere.
* Still true: application-level controls only. **No OS-level process isolation** (release blocker 1), unattended internet retrieval should stay off until it exists, the stack is not merged or CI-verified on `main` (blocker 2), the installer is unsigned.

## 6. Remaining release blockers
1. No OS sandbox (unresolved). 2. Stack not integrated/CI-verified on `main`. 3. Live learning verification not run. 4. gpt-oss:20b never run. 5. A changed-page-with-unchanged-feed is still missed (SALE-1 limitation). 6. Rules-based validation limits (paraphrased attacks, single-source false facts). 7. Unsigned installer, Windows only.

## 7. Final test results
* Full repository suite: **6956 passed, 0 failed** (6890 before + 66 new).
* Packaged app (unpacked build of this branch): real-UI check **38/38** (`docs/ui-packaged/`), SALE packaged check and Dual-Brain packaged check re-run on it (evidence `docs/sale/evidence/sale4-packaged.json`, `docs/dual-brain/evidence/db4-packaged.json`).

**Packaged Dual-Brain check: 16/17 (SALE: 19/19).** The one non-pass, in two runs, is "approval dialog left untouched ends in a timeout": the dialog was declined with outcome `no_checkbox` instead of `timeout`. That outcome needs the Approve button to have been pressed without the confirmation box ticked, so a person pressed Approve while the dialog was open. It is the fail-closed path working (nothing was approved, the run stayed awaiting approval), but the check's expectation (timeout) was not met, so it is reported as a non-pass, not as a pass. (The same check passed 17/17 on the previous build when nobody touched the dialog.)

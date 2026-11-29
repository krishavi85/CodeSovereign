# DB-5.8: the verifier is labelled for what it is (closes condition C4)

Branch `feat/db58-c4` (from `38ec831`). Local only; nothing pushed or merged; PR #17 and Windows security settings untouched. **Production release gate: BLOCKED.**

## The problem (DB-5.4 finding C4 / gap G3)
Dual-Brain's "independent verifier" is **structural**: it checks that a patch parses, matches the contract, uses safe file names, stays within size limits, contains no secrets or embedded instructions, and contains the text the goal asked for. It never runs, builds or tests the code. Yet the screen said "verified" (green), "an independent verifier decides" and "Independent verification". A person, or a later integration, could read that as "the code works". In 22 real tasks the oracle agreed with the verifier every time, which says nothing about its strength on harder tasks.

## The change
* **Vocabulary, in one place** (`dist/dualbrain/view.js`): the database run state `verified` is kept (the state machine and its trigger are unchanged; no migration) but is **never shown**. It reads **"structural check passed"**, in an informational (blue) style, never the green "done" style. Run list, header chip and checker panel all use it; the failing verdict reads "failed". Events and details from the main process arrive in database vocabulary (`run.verified`, `status: verified`) and are translated too (found by the live check, which caught the word still showing in the event timeline).
* **The panel says what the check is and is not:** "Independent structural check" with the scope sentence (parses, matches the contract, safe file names, size limits, no secrets or embedded instructions, contains the required text) and that it "does NOT run the code, build it or run any test". The actor in the conversation is "Structural checker". The banner says an independent *structural* checker looks at each patch and "does not run any code or any test"; the empty state says a pass "never means the code was run or tested".
* **Standing notice on a run that passed the check:** "Nothing was executed. This proposal has not been run, built or tested: treat it as a draft, apply it only through your project's normal review, and run its own tests." Shown only for such a run (not for failed, blocked, approved, cancelled or awaiting-approval ones).
* **The main process labels it too**, so no other consumer has to invent a label: every run (`run`, `runs`) now carries `verification_scope: "structural"` and `tests_run: false`.
* **The rule for the future editor flow (Phase 1):** a Dual-Brain proposal may be called *verified* only after the native agent's own harness has run the project's tests on it, and that word belongs to the native agent's result, never to Dual-Brain's structural check. Until that integration exists nothing in Dual-Brain uses the word.

## Evidence
* Unit tests (`test/ui-dualbrain-learning.test.js`, `test/dualbrain-workspace-check.test.js`): for a run the database calls verified the word "verified" appears nowhere a person can read it, including events whose kind and detail use it; the label appears in the list, header and panel and is informational, not green; the scope text and "does NOT run the code" are present; the standing notice appears only for such a run; banner and empty state promise no more; a scan of the page source finds no other user-visible "verified" text; the main-process run and run list carry `verification_scope: "structural"` and `tests_run: false`. Dual-Brain suites 409 passed (UI suite 79).
* **Real UI** (`scripts/ui/ui-check.js`, real Electron, real renderer): **39 / 39** from the source tree and **39 / 39** on the rebuilt packaged app, including a new check that the screen never says "verified", states what the check is and is not, and says nothing was executed; the run is driven to "structural check passed" and the checker's checks are shown. Live C3 check (real junction): **11 / 11** again with the new labels.
* Rebuilt packaged app: SALE check **19 / 19**; Dual-Brain packaged check **17 / 17**.
* Full repository suite: **7091 passed, 0 failed** (7083 before).

## Limits (not closed)
* The word `verified` still exists as a **state name** in the database, the IPC payloads, audit events, evidence files and the older reports and scripts; only the screen and the new fields say otherwise. A consumer that reads `status` directly must use `verification_scope`/`tests_run` (documented here and in the API fields) or it can mislabel again. A rename would need a migration and was not done.
* The structural check itself is unchanged and still weak against anything it does not look at; this milestone changes what it is *called*, not what it can catch. No execution oracle is built into the product (that needs real isolation first, condition C5).
* Phase 1 (proposal into the editor review) is still not built; the labelling rule above is its requirement.

## Effect on the DB-5.4 recommendation
C4 is **closed for the Dual-Brain screen and API** (labels, scope text, notice, main-process fields, tests, live checks). Open: C5 (OS isolation), C6 (independent review), C7 (gpt-oss:20b unproven), C8-C9 (natural malformed output, classification deny-list), Phase 1 itself, and the SovereignMind/SovereignClaw model-access boundary. Recommendation unchanged: **CONDITIONAL PASS**; release gate **BLOCKED**.

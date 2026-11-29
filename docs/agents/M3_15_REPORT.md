# M3.15 — Security Closure and Credential Boundary Hardening: report

Baseline: remediation commit `d205346` (M3.14). Acceptance report `6a759c8` preserved, untouched on `feat/mind-m3-14-acceptance`.
Branch: `fix/mind-m3-15-closure` (local worktree `CodeSovereign-mind-m315`). Nothing pushed or merged. PR #17, the native coding agent, the Windows sandbox branch and `feat/claw-m3` were not touched. No Windows account, ACL, firewall, task or policy change was made. Live Telegram was not tested (not authorised).

## Verdict: CONDITIONAL PASS for continued experimental use; the production release gate stays BLOCKED

All four engineering priorities are implemented, tested adversarially and reviewed. The conditions and the reasons the gate stays closed are in sections 6 and 7. The decisive one has not changed since M3.14: every secret, the broker and the workspace still run under one Windows user, so **everything below is application-level authorization, not OS-enforced isolation.**

| | Application-level (this report) | OS-enforced |
|---|---|---|
| Panel ↔ agent authentication | Signed requests with a narrow secret, signed answers | No: the secret is a file the same user can read |
| Folder pin during a write | Windows sharing rule, observed on one build | Partly OS behaviour, but it protects a running write only; it does not separate users |
| Orphan recovery, claims, reconciliation | Application logic | No |
| Dedicated broker identity | Not provisioned (blocked) | Would be |

## 1. Claims verifier (priority 1)

Root cause found by the new tests: two things. (a) The verifier accepted a file claim if *any* file receipt had completed, so a partial batch beside one finished write passed. (b) The claim *detector* missed plurals and many phrasings ("all three files", "Files created: …", contractions), so such sentences never reached the verifier.

Fix: the batch tool now records, per file, what the runtime observed on disk (`verified` / `not_written` / `unknown`) in the hash-chained receipt. `claims.js` judges file and generic completion claims against those outcomes: a named file must be verified; an aggregate ("all", "both", "three files", "Done") needs every file of the latest effective batch verified; a path never written is not credited. Independently of wording, the runtime appends a **runtime receipt** to the answer when the batch is unresolved (this run, or the whole session when the answer sounds finished, including non-English completion words). Receipts that never ran (declined, denied, pending) do not hide an earlier partial batch; a verified single-file retry clears its path.

Evidence: `test/agents-m315-claims.test.js` (34), `test/agents-m315-review-fixes.test.js` (38).
Not solved, by design: claim *detection* is a regex net. The block makes the safeguard independent of it only for batch writes. Single-file failures and other effects still rely on detection (reviewer finding B2, residual). A larger phrase corpus, including non-English, should be run by a human.

## 2. Credential boundary (priority 2)

Before: the panel sent the agent's **owner token** as a bearer header to whatever answered on the agent's port.
Now: the panel holds a separate **approver secret** (`<home>/approver-secret`, distinct from the owner and API tokens, enforced at start) that is **never sent**. Each request carries `HMAC(secret, version|agent|method|path+query|timestamp|nonce|sha256(body))`, valid once inside a 30 s window; the agent answers with an HMAC over `(agent|nonce|status|body hash)` and the panel shows or decides **nothing** unless that verifies. The credential opens only `GET /v1/approvals` and `POST /v1/approvals/:id` (route flag `approver: true`); every other owner route (memory, skills, files/reconcile, shutdown, …) returns 403 to it. A decision still needs the presenter attestation and the exact binding. The panel refuses an `ownerToken` option outright. Verification of the signature now happens on the raw bytes before the body is parsed.

Evidence: `test/agents-m315-panel-auth.test.js` (37): look-alike endpoint on the port (nothing shown or decided; it received no secret, no bearer, only a one-request MAC), relaying proxy that edits answers (rejected), replay, stale/future, wrong secret/audience/path/method/body, valid signature on 4 owner-only routes (403).
Honest limit: the secret sits in a file the same OS user can read, so a same-user process can sign requests. The mechanism closes "unverified endpoint receives broad credentials"; it does not close "same-user process reads files".

## 3. Filesystem boundary (priority 3)

Concrete Windows implementation: `docs/agents/M3_15_RACE_RESISTANT_FILE_OPERATIONS.md`. `safeWrite` pins the target folder with a file opened with no sharing (`UV_FS_O_EXLOCK`), re-verifies the chain with the pin held, then writes. Experiments (recorded under `docs/evidence/agents/m315/`) showed a second process cannot rename, delete or junction-replace that folder or any ancestor while the pin is held, whereas an ordinary open file does **not** protect against a recursive delete. A deterministic test reproduces the M3.14 leak with the pin off (approved content written outside the workspace for a moment) and shows it refused with the pin on. A second-process attacker looping junction swaps during 120 writes produced zero files with content outside. Honest note: a *randomised* attack did not reproduce a leak without the pin either (the window is microseconds).

Review added: the write's own temp file is an ordinary file and could be replaced by a same-user process; `safeWrite` now checks its identity (regular file, one name, same file id and size) right before publishing (`TEMP_SWAPPED`), and a create-mode name that fails read-back is removed.

Blockers and limits (documented, not hidden): other file systems and other Windows builds untested; not available off Windows (`pinned:false`); an attacker who can delete the temp file can fail (not redirect) a write; the pin does not stop the same-user process from touching the workspace directly. A dedicated broker identity remains the real boundary.

## 4. Temporary-file recovery (priority 4)

Temp names carry a keyed tag (`.m37-<nonce>-<HMAC tag>.tmp`, key in `<home>/file-broker-temp-key`). `reconcileTemps` removes a file only if the tag verifies, it is a regular file reached without following a link/junction, not larger than the write limit, unmodified for ≥10 min (floor 60 s), not in flight, and unchanged between check and unlink; walk bounded by depth/folders/entries/time and it reports truncation. Everything else, including untagged legacy names, is reported and left. It runs at agent start, via a broker op (MAC-authenticated, only dry-run and a clamped age come from the order) and via owner-only `POST /v1/files/reconcile` (dry-run by default). Receipts a crash left open are closed at start with per-file outcomes read from the disk (a file is `verified` only if its sha256 matches), so replies after a restart are judged correctly.
Evidence: `test/agents-m315-recovery.test.js` (38), including a real SIGKILLed writer. Not covered: spool-mode broker has no reconcile; the sweep is synchronous and bounded per directory, not per entry (reviewer finding B11).

## 5. Test results

Final full repository suite on `7eb26ba`: **4978 passed, 0 failed** (`docs/evidence/agents/m315/full-suite-final.txt`). M3.15 added 4 test files (≈147 assertions) and adapted 3 existing suites to the new (stricter) behaviour: the panel now takes the approver secret; two folder-swap tests now run their detection path with `pin:'off'` and one test asserts that the swap is refused by the OS. Adversarial scripts and outputs: `docs/evidence/agents/m315/`.

## 6. Independent review and sign-offs

Two fresh-context AI reviewers (A: `agents/shared` + SovereignClaw + panel; B: file pin, recovery, claims). Evidence: `docs/evidence/agents/m315/review-A`, `review-B`.

| Result | Detail |
|---|---|
| No bypass of the signed approver credential; no Claw origin can obtain direct/owner/approver authority; no cross-route/method/agent signature reuse | Reviewer A |
| No way found to write content outside the workspace; no way to make recovery delete a file that is not this installation's tagged orphan | Reviewer B |
| Fixed after review | declined/denied retry hid a partial batch (MED); unrecognised phrasing and later turns (MED, partly); temp-file replacement by hard link left a published unapproved object / lost the original (MED); contractions; false positives (`e.g.`, `Node.js`); misleading note wording; body parsed before signature check; reserved channel ids; `~N` aliases; batch size clamped to the 32 files the receipt records |
| Open, not fixed | nonce table can be filled with valid signed requests by anyone holding the panel CSRF token (LOW, DoS, panel has no rate limit); panel launch token is reusable (mislabelled "one-time"); `emit_event` launders provenance to `specialist` (INFO, no authority in Claw today); `channels/__proto__` returns 500 (INFO); reconcile walk unbounded within one huge directory; model-forged "[Runtime receipt…]" text is not stripped from the middle of an answer; non-English/hedged claim phrasing for non-batch effects |

**Sign-offs.** The reviewers are the same model family as the author, so this is **not** independent human sign-off. Required and **MISSING**: (1) human code owner of `agents/shared/` (server.js, runtime.js, approvals.js, signed-request.js); (2) human owner of SovereignClaw (gateway, auth, origins); (3) a human with Windows file-system expertise to re-test the pin on target OS versions and on an NTFS volume with 8.3 names enabled, and to test non-admin second users. The repository has no CODEOWNERS file, so no owner could be identified automatically. See `M3_15_REVIEW_SIGNOFF_RECORD.md`.

## 7. Status of the standing weaknesses

| ID | Status after M3.15 |
|---|---|
| C-F4 claims verifier | Fixed for batch writes; residual for other effects (detector-based) |
| A-F2 panel trusts the agent port | Fixed at the application level (authenticated endpoint, narrow credential) |
| C-F2 temp leak via folder swap | Closed on Windows/NTFS by the pin (one build tested); open elsewhere |
| C-F3 orphan temp files | Fixed (recovery) except spool mode |
| W1 same-user access to owner token / presenter key / approver secret | **Open, release-blocking** (needs a dedicated OS identity; provisioning blocked) |
| W4 attestation ≠ proof a person read it | Reframed as agreed: the requirement is that the complete, correct operation was presented and an authenticated person approved it; software cannot prove attention. Met at the application level |
| Telegram | Untested (no authorisation) |

## 7a. Follow-ups done after the report (same branch, local)

Four small items from section 6 were closed afterwards; tests in `test/agents-m315-followups.test.js` (21 checks), full-suite result in `docs/evidence/agents/m315/full-suite-followups.txt` (4999 passed, 0 failed).

| Item | Change |
|---|---|
| Panel nonce flooding (LOW) | Every `/api/` call of the panel is rate limited (default 120 a minute, `rateLimitPerMin` to change); beyond that it answers 429 and does not call the agent. At most about 240 signed requests a minute can reach the agent, far below its replay table. |
| Launch token reusable | The launch secret is now spent by its first successful exchange; a replay or reload gets 401 "already used". Wrong guesses do not spend it. `newLaunch()` issues a fresh one. Reloading the page therefore needs a new launch link. |
| Look-alike runtime notes | A line in the model's text that imitates a runtime receipt or verification note is replaced by a plain marker before claims are judged (matched after Unicode normalisation, ignoring case and zero-width characters). This also fixes a real hole: such text used to make the real receipt be skipped. |
| Spool-mode reconcile | The spool client has `reconcile()` (same dry-run default and age floor). The broker takes its temp key only from its administrator-owned config; with no key it reports and removes nothing. Deployment must copy the key into that config, otherwise temp files in spool mode stay untagged. |

Still open: a panel holder can still use up its own 120-a-minute budget; line-level stripping does not catch an imitation split across lines; reconcile walk is still synchronous within one huge directory; the same-user secrets (W1) and the missing human sign-offs.

## 8. Recommended next steps (your decision)

1. Human review/sign-off of `agents/shared` and SovereignClaw changes (section 6).
2. Decide the dedicated broker identity path (M3.9 provisioning) — the only thing that turns these application-level controls into an OS boundary.
3. Small follow-ups: done, see 7a.
4. Do not merge `fix/mind-m3-15-closure` into a release branch before 1–2.

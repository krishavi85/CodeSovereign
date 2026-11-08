# M3.15 — Final security-closure report

Baseline: `7ab9585` (follow-ups). Earlier evidence is preserved unchanged: M3.14 acceptance report `6a759c8`, remediation `d205346`, and `docs/agents/M3_15_REPORT.md` with `docs/evidence/agents/m315/`. Branch `fix/mind-m3-15-closure`, local only. Nothing was pushed or merged; PR #17, the native coding agent, the Windows sandbox branch and `feat/claw-m3` were not touched; no Windows account, ACL, firewall, task or policy was changed; live Telegram was not tested.

## Release-gate recommendation: BLOCKED

The application-level work below is a coherent, tested hardening step and is worth keeping on this branch. It does not move the gate, because the two release blockers cannot be closed by more Node tests:

1. **Same-user credential boundary (W1).** The owner token, approver secret, presenter key and temp key are files the same Windows user can read. Any process running as that user can use them.
2. **Windows broker isolation is unverified.** The dedicated broker identity does not exist (provisioning blocked), so spool mode ran only with a same-user stand-in. The folder pin was observed on one Windows build and one local NTFS volume.

Next step: validate under real OS-enforced isolation in a **disposable** Windows environment with a rollback rehearsal, not on the primary laptop. Also needed: human sign-off for `agents/shared`, SovereignClaw and the Windows file-system behaviour (still MISSING; the AI reviews are the same model family as the author).

## 1. Model prose and runtime state are structurally separate

Before: a runtime note was text appended to the model's answer, and a model line that looked like one made the runtime skip its own receipt.

Now (`claims.applyRuntimeNotes`, the only place where an answer meets the notes):
- Receipts are ledger records the model cannot write (hash-chained, written by tools under runtime control). Notes are computed **after** the model finished, from receipts and claim checks only.
- `r.modelText` is the model's prose; `r.runtimeNotes` is a frozen array of frozen typed records `{ kind: 'verification' | 'receipt', source: 'runtime', text }`; `r.text` is the two joined for plain-text channels. The same typed records are stored in an event record (`role: 'event'`), which the runner filters out of everything sent back to the model.
- Model text cannot create a note (no receipts: no note), suppress one (forged note on a partial batch: the real one is still added), or alter one (typed records are frozen and separate from the prose). A forged "all good" or a forged false alarm is removed. Applying the function to its own output does not duplicate the note.
- No other source file in `agents/` contains or parses the note text (checked by a test).

Verified: `test/agents-m315-closure.test.js` A1–A11, plus the earlier claims suites.
**Experimental / residual:** `r.text` still carries the notes as plain text, so a channel that only forwards `r.text` shows them inline and a person reading it cannot tell structure from prose; the pattern-based removal is therefore kept as defence in depth for that path and is line-based (an imitation split across lines is not caught). Channels should render `modelText` and `runtimeNotes` separately; none was changed here. Claim *detection* for non-batch effects is still a regex net.

## 2. Spool-mode reconciliation

- **Bounded scanning:** directories are now read incrementally; the entry count and the clock are checked while reading, so one huge folder cannot run past the limits (entries, time, depth, folder count each report `truncated`). Tests C1–C4.
- **Strict ownership:** a file is removed only if its name carries a valid keyed tag, it is a regular file reached without following a link or junction, within the size limit, old enough (60 s floor, 10 min default), not in flight, and unchanged between check and removal. A tagged folder, an oversized file, a wrong-key tag, a legacy untagged name and ordinary files stay (C5–C10). A symlink/junction to a folder holding a valid-looking orphan is not followed (C11). A hard link to an outside file under a valid tag can lose at most the name; the outside content stayed intact (C9, on this file system).
- **Fail closed:** no key, a short key or a non-boolean dry-run flag removes nothing (C5–C7). In spool mode the key comes only from the administrator-owned broker config.
- **Crash recovery:** after the broker process was killed with leftovers in the workspace and the spool, a restarted client and broker removed the orphan only, cleared stale protocol files and kept the earlier completed write (C12–C13).
- **Start-up:** the agent no longer launches the spool broker task just to sweep; the owner-only `POST /v1/files/reconcile` does it on request (C14).
**Not done:** the key must be copied into the broker's administrator config by the deployment (a documented manual step); the spool path has not run under a dedicated identity.

## 3. Panel launch secret

Now: instance-bound (`<instance>.<random>`), short-lived (5 minutes by default, `launchTtlMs`), one-time, rate-limited. Tests B1–B10:
- expired secret refused, and stays refused after expiry; a new one can be issued (B2–B4);
- eight concurrent redemptions of one secret: exactly one succeeds, one token is returned (B5); replay refused (B6);
- a restarted panel refuses every earlier link and has a new page token (B7); the right random part under another instance prefix is refused and does not spend the real secret (B8);
- a burst of wrong guesses is throttled and never leaks the token (B9); the launch secret is not accepted as a page token (B10).
**Limits:** the secret is still a bearer value in a URL fragment printed to the terminal; any same-user process that can read the terminal output, the browser history or the process can use it before the person does. The rate limit is a single 120-a-minute budget.

## 4. Test results

- New: `agents-m315-closure.test.js` (36 checks), `agents-m315-followups.test.js` (21), earlier M3.15 suites unchanged and green.
- Full repository suite: **5035 passed, 0 failed** (`docs/evidence/agents/m315/full-suite-closure.txt`). A first run had one failure: an older M3.14 assertion expected the old launch-link format; it now expects the instance-prefixed format.
- One existing assertion was changed deliberately: text already containing a receipt-looking line no longer suppresses the real receipt.

## 5. What is verified, what is experimental, what needs Windows-level isolation

| | Verified here (application level, automated) | Experimental / unproven | Needs OS-enforced isolation |
|---|---|---|---|
| Claims and receipts | Typed runtime notes, forged-note removal, batch outcomes from disk | Non-batch claim detection, non-English corpus | — |
| Panel ↔ agent | Signed requests/answers, narrow approver secret, one-time launch, rate limit | Bearer-style launch link | Keeping the approver secret away from other same-user processes |
| File writes | Pin during a write, identity check, bounded recovery | Pin behaviour on other Windows builds, ReFS, shares, 8.3 volumes | A broker under its own account that the agent's user cannot read or signal |
| Spool broker | Protocol, limits from config, crash restart, reconcile | Never run as a dedicated identity | The dedicated identity itself (M3.9 provisioning, blocked) |
| Review | Two fresh-context AI reviews | — | Human sign-off (MISSING) |

## 6. Recommended order from here

1. Disposable Windows environment (VM) with a rollback rehearsal for the dedicated broker identity; no provisioning on the primary laptop.
2. Human review of `agents/shared` and SovereignClaw, and a Windows file-system review of the pin.
3. Make channels render `modelText` and `runtimeNotes` separately, then retire the text-pattern removal.
4. Keep this branch out of release branches until 1 and 2 are done.

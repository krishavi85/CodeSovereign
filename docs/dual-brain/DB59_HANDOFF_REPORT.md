# DB-5.9 Phase 1: controlled hand-off of a checked Dual-Brain proposal to the native coding agent

Branch `feat/db59-handoff` (from `a7f8f42`). Local only; nothing pushed or merged; PR #17 and Windows security settings untouched. **Production release gate: BLOCKED.**

## Verdict
**The hand-off pipeline is built, opt-in (off by default) and verified as far as this build allows. In this build it can never reach "verified": there is no verified isolation environment, so tests are always BLOCKED (or NOT TESTED) and the strongest honest result is "Changes applied. Tests did NOT run: execution blocked."** That is the required outcome of your condition ("if the native agent cannot execute the approved tests in a verified isolation environment, the result must remain BLOCKED or NOT TESTED, not VERIFIED"). The path to "verified" is implemented and tested, but only with an injected isolation and execution ledger; the real ones do not exist yet (release blocker 1).

## What was built
| Piece | Where | What it does |
|---|---|---|
| Opt-in | `dualBrainHandoffEnabled` (own setting, default OFF; the environment cannot enable it; needs Dual-Brain on) | every hand-off call refuses with `HANDOFF_DISABLED` until switched on in Settings; the switch is audited |
| Immutable record | migration 10, `dual_handoffs` | proposal hash, exact files (name, op, size, hash), exact commands, the target files' state at preparation, and the binding hash cannot be updated, rows cannot be deleted, the flow cannot be skipped (`prepared -> approved -> handed_off`), and the database itself refuses a hand-off for any proposal that did not pass the structural check or is not the exact hashed artifact |
| Core | `electron/lib/dual-brain/handoff.js` | prepare, approve, take, assess, cancel (plus the ledger hook `reportTests`, not reachable from the page); **it can only read**: no write, no process, no connection |
| Commands | `electron/lib/dual-brain/test-commands.js` | a command is a list of plain words from a short list (`npm test`, `npm run test`, `node --test <relative paths>`, `python -m pytest|unittest <relative paths>`), no shell character, no `..`, no absolute path, no `--`, checked against the main process's hard floor (`cmdpolicy`); at most 4. The model never proposes one (a patch proposal has no field for it); they come from the project's own test script or the person |
| Isolation | `electron/lib/dual-brain/isolation.js` | the truth: `verified:false` ("no OS-level isolation: commands would run with your own user rights"). Only a real implementation can change it; nothing in the page, a proposal, the environment or a setting can |
| Bridge | 8 new `dualBrain` methods (22 in all): `setHandoffEnabled`, `handoffPrepare|Approve|Take|Assess|Cancel`, `handoffs`, `handoff` | **none reports a result**; requests carry ids (and, for prepare, optional command words), never paths, content or verdicts |
| Screen | Dual-Brain proposal box + Settings switch | the panel appears only with the setting on; every sentence about what happened comes from the main process |
| Native agent | existing Edit-mode `toolbox.proposals` + `CSChat.reviewAll()` | the approved content reaches the native agent **only as its own proposals**, reviewed hunk by hunk by the person through its existing review; Dual-Brain writes nothing |

## The flow and its guarantees
1. **Structural check passed** (Dual-Brain) -> **prepare**: latest proposal of a run that passed, the workspace guard re-checks every file (DB-5.7), the snapshot is stored.
2. **Explicit approval** (native dialog, fail-closed): the dialog names the exact files (`CREATE src/x.js (N bytes, sha256 ...)`), the exact test command, "passed only a STRUCTURAL check; not run or tested", "TESTS WILL NOT RUN: <reason>" and the 30-minute limit. A second look after the dialog closes catches a project that changed while it was open. The approval's parameters carry the full hand-off hash and it is consumed by that hand-off alone.
3. **Take**: the stored proposal is re-read and re-verified (artifact hash, every file hash, the binding hash) and the target files must still be as they were at approval, else nothing is released. At most 3 times; expires after 30 minutes.
4. **Applied by the native agent** (its own review and tools, with its own permission boundaries; unchanged).
5. **Assess** (main process reads the disk): *not applied* / *partially applied* / *files differ from the approval* / *changes applied*; tests: *not tested* / *execution blocked* / *tests failed* / *tests passed*. A hunk edited during review is not "applied exactly".
6. **Tests count only if** the approved command (exact words) ran **inside a verified isolation**, exit code 0, recorded by a main-process execution ledger, against the **exact applied revision** (hash of the exact bytes of every file the proposal touches plus the repository head); any later change invalidates the result. A proposal that changes what the tests execute (package.json, .npmrc, conftest.py, CI files, ...) blocks its own tests.
7. **"Verified"** is reserved for: applied exactly AND every approved command passed under 6. Anywhere else the word does not appear (tested in the page, in labels and in the real app).

## Required failure cases (tests and live)
| Case | Result |
|---|---|
| Proposal substitution | stored bytes swapped on disk -> refused (hash); artifact row re-pointed -> the registry refuses the update; approved file list edited -> refused (immutable); take carries only the hand-off id, content always comes from the approved artifact |
| Stale approval | target appears between prepare and approve -> approval refused, no dialog; target changes while the dialog is open -> grant not honoured; changes after approval -> content not released, released again once the files are as approved; 31 minutes later -> `EXPIRED` |
| Changed files | file edited after applying -> no longer "applied"; other content in place -> "files differ from the approval" |
| Command injection | 26 hostile commands (`&&`, `;`, `\|`, `$(..)`, backticks, `node -e`, `--require`, traversal, absolute paths, installs, other programs, a string, fullwidth letters) all refused, none stored; same in the real app |
| Cancellation | cancel at each stage; a cancelled hand-off releases nothing and reports nothing even if the files were applied anyway |
| Failed tests | exit code 1 against the right revision -> "Tests FAILED", never verified |
| Partial application | one of two files -> "partially applied", never "applied" |
| Misleading completion claims | there is no way to report a result (no channel, no bridge method; a request that supplies `verified: true` is refused by the schema); evidence refused when: no ledger, no verified isolation, a different command, not made inside the isolation, another revision, no exit code, extra runs; a verified label needs all of it |

## Evidence
* `test/dualbrain-handoff.test.js`: **76 checks** on a real registry, real workspace guard, real mock runs, real files (injected isolation/ledger only where the test says so). UI suite **96** (panel states, escaping, the page sends ids only, approved content reaches the native agent only as its Edit-mode proposals, the page never touches file/process/network bridges, "verified" appears only for a verified result). Dual-Brain suites **510 passed**.
* **Real Electron app** (`scripts/dual-brain/handoff-live.js`): **18 / 18** from the source tree and **18 / 18** on the rebuilt packaged app (`docs/dual-brain/evidence/db59-handoff-live/`, `db59-handoff-packaged/`): off by default and refused; opting in; 8 hand-off methods and none that reports; prepared hand-offs with exact files/hashes and the derived command; injection refused; the native dialog declined (left alone) -> stays prepared, nothing can be taken; the screen panel (screenshot `handoff-prepared.png`); take releases exactly the approved content; **nothing written by Dual-Brain**; scenarios exact / partial / stale / changed files / cancel with their labels; audit by hash and count only.
* Rebuilt packaged app: real-UI check **39 / 39**, SALE check **19 / 19**, Dual-Brain packaged check **17 / 17** (updated for 22 methods and migration 10).
* Full repository suite: **7192 passed, 0 failed** (7091 before).

## Preserved boundaries
Dual-Brain still has no shell, no file write, no network (beyond loopback Ollama) and no deployment; the hand-off module only reads. The native agent's permission policy, command classifier, trust dialogs, `cmdpolicy` floor, journal and revert are untouched. No IPC for results. No new privilege for the page: it cannot write, run, fetch or report. The hand-off is disabled by default.

## Limits (not closed)
* **No isolation, no execution evidence.** Tests cannot run through this flow; the "tests passed / failed / verified" paths are exercised with an injected isolation and ledger. The real ledger (recording the native agent's runs with their revision and isolation) and the real isolation are not built: release blocker 1 and the next priority.
* **The real hunk-by-hunk review UI was not driven** by a script. The page-to-native-agent step is tested against a fake native agent and the live check plays "the native agent applies" by writing the exact files; a person must try the real review once.
* Each scenario's approval is a registry fixture (a script cannot press the native Approve button); the dialog itself is exercised and fails closed.
* The tested revision covers the bytes of the files the proposal touches and the repository head, not the entire project tree: a change to some other file between applying and testing would not be caught by the revision alone (an isolation that tests a clean checkout would close that).
* One machine; Windows-tuned path rules; the structural checker is unchanged and still weak.

## Next priorities (as you set them)
Independent security review, then OS-level isolation (and with it the execution ledger), rather than more model capability. Release gate: **BLOCKED**.

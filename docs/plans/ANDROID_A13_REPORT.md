# Android A13: "Build in Windows Sandbox" from the app

Branch `feat/android-a13` (from `feat/android-a12`). Local only; nothing pushed or merged; PR #17 untouched; no Windows setting changed by the assistant. **Production release gate: BLOCKED**; "verified" is still not used.

## What was built
* **Session** (`electron/lib/android-build/session.js`): `start({ emulator, sandbox })`. A Sandbox build has its OWN native approval, built in the main process from the open project, never from the page. It names the project and folder and says: a disposable VM with a window; what is mapped (toolchain READ-ONLY, a copy of the project READ-ONLY, ONE results folder read-write; documents, user profile and other projects not visible; clipboard, printers, audio, video, GPU off); the **measured network exposure** (network ON; the VM can reach the internet and one Windows service of this PC, TCP port 135, measured, not removed); the host-side checks (dependency scan before; after: toolchain, read-only input and a canary file unchanged, results read back as untrusted data, hash-chained execution record); that the emulator, if requested, runs on this computer outside the VM with ONLY the hash-checked APK; the time; that it changes no Windows setting; that it is NOT "verified". A denial, timeout, error, bare `true`, `'yes'`, `{granted:'true'}` or missing dialog starts nothing. If `WindowsSandbox.exe` is missing the option is refused before any dialog (`SANDBOX_UNAVAILABLE`). One run at a time; cancel needs no approval and aborts the Sandbox builder's signal.
* **Status the page sees:** `isolation` (`windows-sandbox` or `none`), a plain-language `phase` while the VM runs, the five stages, a Sandbox summary (host-observed checks, the VM's own control result with the note that it can be forged, network, removed junk and links, execution-record entry numbers and chain validity), and the label. No absolute path. The result is saved in the project and shown again after a restart, marked previous. For a Sandbox run with the emulator the label keeps the Sandbox wording and adds that the emulator step ran outside the VM.
* **IPC / preload / main:** `start` takes two booleans (`emulator`, `sandbox`); strings, numbers, arrays and extra fields (folder, network...) are `BAD_REQUEST`; main builds the Sandbox builder from the fixed lab folder (`sandboxLab()`, next to the toolchain folder, so removing the toolchain keeps the ledger) and the fixed toolchain folder; no page input.
* **Card:** "Build in Windows Sandbox..." and "Sandbox build, then run in the emulator..." next to the existing buttons (the existing non-isolated path is unchanged), with a note on what the VM can and cannot see; the live phase; "what this app checked itself, outside the VM", with a warning line naming what changed when a check fails ("the run is not used"); the VM's self-report marked as forgeable; network on; the execution record entries and whether the hash chain is valid.
* **sandbox.js housekeeping:** a host canary (`outside/host-canary.txt`, random token, created once, never overwritten); job folders pruned to the newest 3 after each run (the ledger is never touched); a start timeout: a VM that writes nothing within 5 minutes is `SANDBOX_DID_NOT_START` ("is the Windows feature turned on?") instead of a 40-minute wait.

## Evidence
* `node test/run.js android`: **417 passed, 0 failed** (new `test/android-session-sandbox.test.js`: 41 checks with a fake Sandbox builder: unavailable, dialog content, seven denial shapes, live phase, finished status and summary, emulator receives exactly the Sandbox APK and hash with the same signal, persistence and restart, boundary violation, blocked scan, one at a time, cancel, the plain path unchanged, IPC, preload, main wiring, lab folder placement, the card in six states, the page glue sending only two booleans, canary, pruning, start timeout). Full suite: **7609 passed, 0 failed**.
* **The real app** (`scripts/android/a6-app.js`, from the user's terminal, `docs/plans/evidence/a13-app.json`): **17/17 PASS**, including a Sandbox build with no project open refused with `NO_PROJECT` before any dialog and the card offering the Sandbox build with its explanation.

## Not verified (honest list)
* **No Sandbox build was started from the app's own UI.** That needs the user's click on the native approval and a VM window opening. The same host module ran for real in A11/A12 (script harness).
* The packaged installer/unpacked build was not rebuilt after A13; the check ran on Electron started from source.
* The card's live phase text and the 2-second polling were exercised with fake data only.
* Everything in A11/A12 still applies: one hostile project, one machine; the VM has network access (internet and host TCP 135, accepted and labelled); an independent security review and a human trial of the approval and result screens remain open. **"Verified" is not used.**

## Your part (optional, about 15 minutes)
`npm start` in the repo folder, open `C:\RecoveredProjects\a5-project`, Settings -> Android toolchain -> **Build in Windows Sandbox...** (or **Sandbox build, then run in the emulator...**), read the native window (it is long on purpose), approve if you want it to run, watch the phase, then the result with "what this app checked itself". A Windows Sandbox window opens and closes by itself.

## Next
A14 candidates: rebuild the packaged app and repeat the checks; the offline-cache design (network OFF inside the VM) to remove the exposure; an independent review of `sandbox.js`, `run-build.ps1` and `session.js`; a human trial of the approval and result screens.

## Addendum: the first in-app Sandbox runs, and the bug they found

The user started the Sandbox build from the app's own button on 2026-11-16 (three runs, all passed: 492 s, about 9 min, about 9 min; ledger entries 0-5, chain valid).

**Bug found by that trial (not by the tests):** the card stayed on "running" after the VM finished. Cause: the finished status carried `summary.sandbox.ledger.file`; the IPC path-leak guard rejects any key named `file`, so every status read after a finished Sandbox run returned BAD_RESPONSE, and the card ignored the error and kept the old view. The A13 unit tests used fakes and did not go through the IPC handler.

**Fix (commit 040033d):** the ledger summary no longer carries `file`; a regression test sends a finished Sandbox status through the real handler; the card shows a message when a status read fails instead of staying silent; during a Sandbox run the card shows the Sandbox label (network ON, not "verified") instead of the non-Sandbox "NOT isolated" line.

**After the fix:** the user ran a third Sandbox build in the fixed app; the card showed five stages passed, the host-check box (toolchain, read-only input, canary unchanged, results folder plain), "Execution record: entries 4 and 5, hash chain valid", and the Sandbox label. The APK hash on the card equals the ledger's.

**Lesson recorded:** a UI path that crosses the IPC guard needs a test that goes through the real handler, not only the session with fakes.

Still open: a Sandbox build followed by the emulator step has not been started from the UI; the packaged build was not rebuilt after A13 or this fix; the label stays "NOT verified" until an independent review and a human trial.

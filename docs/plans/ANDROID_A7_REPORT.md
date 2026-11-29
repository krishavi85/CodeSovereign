# Android A7: build and emulator run from the app

Branch `feat/android-a7` (from `feat/android-a6`). Local only; nothing pushed or merged; PR #17 and Windows security settings untouched. **Production release gate: BLOCKED.** Results keep the labels "built / unit-tested, NOT isolated" and "built and launched in an emulator, NOT isolated".

## What was built
| Piece | Where | What it does |
|---|---|---|
| Build session | `electron/lib/android-build/session.js` | Builds the OPEN project (and optionally runs the emulator steps) from the app. Starting needs its OWN native approval built here from the open project (name and folder, "build scripts are code and run with your user rights", the five stages, allowed download sources, what the emulator step does and that only this APK is installed on a CodeSovereign-created emulator, NOT isolated / not "verified"). Only `{granted:true}` counts: a denial, timeout, bare `true`, `'yes'`, `{granted:'true'}`, `undefined` or a thrown error starts nothing. One run at a time (`BUSY`, also for two clicks racing the dialog). Cancel needs no approval. A folder that is not an Android project, or no open project, is refused before any dialog. Audit events: approved, declined, finished, cancel requested |
| Status | same | A sanitized snapshot: state, project NAME, the five stage statuses, the eight emulator steps, a summary (dependency count and repositories, unit test counts, APK size and SHA-256, violations with relative file names, emulator facts) and the label. **No absolute path and no log text.** Paths inside violation text are replaced by `[path]` |
| IPC | `session-ipc.js`, `electron/main.js`, `electron/preload.js` | Three channels `androidbuild:status|start|cancel`, schema-validated both ways; `start` takes one boolean (also run the emulator); any folder, task, flag, project, run id or extra field is `BAD_REQUEST`; a response with a path-named key or an absolute path is replaced by `BAD_RESPONSE`. The session is built from the open workspace, uses the same native confirmation as the other approvals, and is cancelled on quit |
| Card | `dist/androidtoolchain/*`, `dist/app.androidtoolchain.js` | "Build the open project" box: **Build this project...**, **Build and run in the emulator...** (enabled only when the toolchain is ready, the second only when the emulator is installed), Cancel while running; live stage list (5 stages) and emulator step list (8 steps), result, counts, APK hash prefix, violations (escaped), the NOT-isolated label. While a run is active and Settings is open the card re-reads the status every 2 s. A click sends only a boolean |

## Evidence
* `node test/run.js android`: **292 passed, 0 failed**; `test/android-session.test.js` has 46 checks (7 approval shapes, dialog content, happy path with and without the emulator, build failure, blocked emulator, exception, one-at-a-time, cancel, click race, IPC refusals and leaks, preload, main wiring, source guards, the card in six states, the page glue). Full suite: **7484 passed, 0 failed**.
* A real defect was caught by those tests: the card read the emulator steps from the wrong field (they showed "pending" for ever); fixed.
* **The real app** (`scripts/android/a6-app.js`, started from the user's terminal, evidence `docs/plans/evidence/a7-app.json`): 15/15 PASS, including the new bridge (exactly status/start/cancel), `status` = idle with no path, and `start` with no project open = `NO_PROJECT` without any dialog. The card showed the build buttons.

## The real click-through (done by the user, 2026-11-15)
The user started the app (`npm start`), opened `C:RecoveredProjectsa5-project`, pressed **Build and run in the emulator...**, approved the native window and watched the card. **Result: Passed.** All five build stages passed (dependencies 74 s, build 22 s, unit tests 20 s, 2 tests, 0 failed, APK check), and all eight emulator steps passed (create emulator 5 s, boot 114 s, install 9 s, launch 2 s, watch for crash 1 s, shut down 2 s); 61 dependencies from google() and mavenCentral(), APK 5631 KB, app alive after launch, no crash in the log. Saved record: `docs/plans/evidence/a7-app-run.json` (no absolute path). The first attempt was lost because the app was closed (the result lived only in memory); the result is now kept in the project (`.sovereign/android-build-last.json`) and shown again after a restart, marked as the previous run.

## Not verified (honest list)
* The card was only seen by the user in two screenshots; the 2-second live polling was not measured. A small cosmetic leftover: the notice "Build started." stays on the card after the run ends.
* The packaged installer was not rebuilt; the app was started from source.
* Not isolated: the build still runs the project's scripts with the user's rights; an emulator pass is "installs, starts, no crash in the log", not a behavioural test.
* The polling timer and the live card were exercised only with fake status data in tests, not against a long real run in the UI.

## Your part (about 15 minutes, optional)
`npm start` in the repo folder, open the project folder `C:\RecoveredProjects\a5-project` (or a generated Android project), Settings -> Android toolchain -> **Build and run in the emulator...**, read the native window, and approve only if you want it to run. Watch the stage lists fill in. Cancel is available while it runs.

## Next
A8 candidates: rebuild the packaged installer and repeat this check on it; one scripted UI interaction in the emulator beyond "alive"; OS isolation (the only route to "verified").

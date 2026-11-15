# Android A6: the real app against the real toolchain folder

Branch `feat/android-a6` (from `feat/android-a5b`). Local only; nothing pushed or merged; PR #17 and Windows security settings untouched. **Production release gate: BLOCKED.**

## What was checked (evidence `docs/plans/evidence/a6-app.json`, 12/12 PASS)
`scripts/android/a6-app.js`, started from the user's own terminal (so it sees the real `%LOCALAPPDATA%` folder, not the Claude app's virtualized one), launches the CodeSovereign app from this source tree with Electron (throwaway profile, **not the packaged installer**: the packaged build in `release/` predates A2) and talks to it through its own bridge:
* the bridge has exactly the six toolchain methods;
* the app sees the JDK, command-line tools and Gradle as installed, the SDK licence accepted, the build packages and the emulator set installed, **ready for a build with no blockers**, and the folder **managed** (ledger from the approved installs);
* the plan the page receives carries no absolute path; `adopt` on a managed folder is a no-op with no dialog;
* the Settings screen shows the Android toolchain card with the three items installed, "licence accepted", "Ready for a build: yes", the five stages and the NOT-isolated label; no path; the only buttons left are read-licence, remove, refresh.
The check is read-only: it clicks no button, starts no download, install, removal or build.

## Change
The card's footer said the app "was not run on a device or emulator"; it now says running in the emulator is a separate step that only shows the app installs and starts.

## Still not done (honest list)
* **No click-through of the real native approval windows** from the app (install, licence, remove): they only a person can answer. The approvals so far were typed in a terminal harness.
* **The packaged installer was not rebuilt or run.** The app was started from source.
* **No build or emulator run was started from the app UI**: the five-stage build and emulator steps are reached through `androidRun` (the agent flow) and the A5 harness, and nothing in the card shows a running build.
* Not isolated; "pass" for the emulator still means installs, starts, no crash in the log.

## What only you can do (optional, 2 minutes)
Start the app (`npm start` in the repo folder), open Settings, find the "Android toolchain" card, and press **Remove toolchain...**: confirm that a native window appears listing exactly the owned folders, then press **Deny/Cancel**. That checks the one dialog this session could not safely trigger. Do NOT approve it unless you want the toolchain deleted.

## Next
A7 candidates: rebuild the packaged installer and repeat A6 on it; show a running build's stages and the emulator steps in the app (feed `stagesHtml`); a behavioural check beyond "alive"; OS isolation (the only route to "verified").

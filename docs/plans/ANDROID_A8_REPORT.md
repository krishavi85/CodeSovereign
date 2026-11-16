# Android A8: the packaged app against the real toolchain

Branch `feat/android-a8` (from `feat/android-a7`). Local only; nothing pushed or merged; PR #17 and Windows security settings untouched. **Production release gate: BLOCKED.**

## What was done
* Built the packaged app from this source tree with `electron-builder --dir` (`npm run dist:dir`) into `release/win-unpacked` (git-ignored). The asar contains the Android code of A2-A7 (`android-doctor`, `android-provision/*`, `android-build/*` including `session.js`, `emulator.js`, `session-ipc.js`, and the card files).
* `scripts/android/a6-app.js` now takes `--exe=<path>`: it launches that packaged executable instead of Electron-from-source, with a throwaway profile, and runs the same read-only checks. It was run from the user's own terminal (so it sees the real `%LOCALAPPDATA%` folder).

## Result (evidence `docs/plans/evidence/a8-packaged-app.json`): 15/15 PASS on the PACKAGED app
The packaged `CodeSovereign.exe` sees the real toolchain (JDK, tools, Gradle installed; licence accepted; packages and emulator set installed; ready, managed), has exactly the six toolchain methods and the three build methods, reports `idle` with no path, refuses a build with `NO_PROJECT` before any dialog, and its Settings screen shows the Android toolchain card (three items installed, "licence accepted", "Ready for a build: yes", five stages, NOT-isolated label, no path, only read-licence/remove/refresh/build buttons). The check clicks nothing and starts no download, install, removal or build.

## The real click-through on the PACKAGED app (done by the user, 2026-11-15): Passed
The user ran `releasewin-unpackedCodeSovereign.exe`, opened `a5-project`, pressed **Build and run in the emulator...** and approved the native window. All five build stages passed (dependencies 33 s, build 25 s, unit tests 26 s with 2 tests, APK check) and all eight emulator steps passed (create emulator 3 s, boot 153 s, install 4 s, launch 6 s, watch for crash 1 s, shut down 2 s); 61 dependencies, APK 5631 KB, app alive, no crash in the log. Saved record: `docs/plans/evidence/a8-packaged-run.json` (no absolute path). The packaged-app gap is closed for the unpacked build.

## Not done (honest list)
* **Only the unpacked build output was made.** The NSIS installer and the portable exe in `release/` still date from before A2 and were not rebuilt; the build output is unsigned apart from what electron-builder did on this machine, and no installer was run or installed.
* Not isolated; an emulator pass still means "installs, starts, no crash in the log".

## (done) Your part
Run `release\win-unpacked\CodeSovereign.exe`, open `C:\RecoveredProjects\a5-project`, Settings -> Android toolchain -> **Build and run in the emulator...**, approve in the native window, and wait for "Passed". That would close the packaged-app gap completely.

## Next
A9 candidates: a short behavioural check in the emulator beyond "alive" (one scripted UI interaction and a screenshot); rebuild the installer and test the install path; OS isolation, the only route to the word "verified".

## Small fix made after the run
The "Build started." notice no longer stays on the card once the run has finished.

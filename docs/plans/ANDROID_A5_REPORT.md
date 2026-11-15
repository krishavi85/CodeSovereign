# Android A5: the first real emulator run

Branches `feat/android-a5` -> `feat/android-a5b`. Local only; nothing pushed or merged; PR #17 and Windows security settings untouched. **Production release gate: BLOCKED.** Label: **built and launched in an emulator, NOT isolated.**

## Result
On the user's real toolchain folder (`%LOCALAPPDATA%\CodeSovereign\toolchains\android`), started from the user's own terminal, a generated project (WorkoutLog, `com.codesovereign.workoutlog`) went through the five build stages and the eight emulator steps and **passed**: the APK installed on a CodeSovereign-created Android 36 (Google APIs, x86_64) emulator, the app process was alive after launch, no crash in the log, emulator shut down, no emulator process left. Evidence: `docs/plans/evidence/a5-emulator-run.json`.
This shows only that the APK installs and starts. It is not a test of the app's behaviour, and nothing here is isolated.

## Real timings (this laptop: Ryzen 7 5700U, no GPU, WHPX)
* Acceleration: `-accel-check` reports "WHPX(10.0.26300) is installed and usable" (exit 0). No Windows feature was changed by CodeSovereign.
* Emulator set install (emulator + system image, about 3 GB on disk): about 4 minutes (the network was faster than in A0).
* Build stages, online, caches warm: dependencies 18 s, build 24 s, unit tests 24 s (first cold run: 149 s, 114 s, 37 s).
* Emulator: avd 2 s, **cold boot 134 s** (timeout is 8 min), install 6 s, launch 4 s, observe 1 s, shutdown 2 s; whole run 155 s.

## What the first real run found (all fixed, each pinned by a test)
1. **The toolchain built in A0-A4 was invisible to the user's terminal.** Processes of the Claude app see `%LOCALAPPDATA%` through Windows' file virtualization; the user's shell saw an empty folder. The real folder was provisioned again from the user's own terminal with typed approvals (JDK, tools, Gradle, SDK packages, the licence read and accepted by the user, emulator set). Earlier A0-A4 live results hold for the Claude app's process tree only. See `ANDROID_A5_NOTES.md`.
2. `avdmanager` needs `-Dcom.android.sdkmanager.toolsdir` (not the `sdklib` spelling).
3. `avdmanager create avd` has no `--sdk_root` flag; it uses `ANDROID_SDK_ROOT`. It also prints a harmless "Could not load devices ... devices.xml" line and exits 0.
4. Approval prompts of the harness timed out twice at 180 s with no answer (treated as a refusal, nothing changed); the wait is now 30 minutes.

## Not verified / limits
* **Not isolated.** The build ran the project's own scripts with the user's rights; the emulator and tools were started with the user's rights.
* A pass is install + alive + no crash in the log. No UI action, screenshot, or behavioural test was part of it (the screenshot path returned nothing usable and is optional).
* Only one project, one run, one machine. The 8-minute boot timeout, the `pixel_5` profile and `swiftshader_indirect` GPU worked here; they are not proven elsewhere.
* The packaged CodeSovereign app was **not** run against this toolchain, and its native dialogs were not clicked: the approvals were typed in a terminal harness. The Settings card and the in-app approval path remain untested end to end.
* The real folder was set up by the harness (ledger written by the provisioner); the old virtualized folder under the Claude package still exists and can be deleted by the user.
* The project copy used for the run is `C:\RecoveredProjects\a5-project` (source only); it can be deleted.

## Next
A6 candidates: run the packaged app against the real folder (Settings card, in-app approvals, a build and emulator run from the app); a short behavioural check beyond "alive" (e.g. one scripted UI interaction); OS isolation, which remains the only way to use the word "verified".

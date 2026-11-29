# Android A1: read-only doctor and generator fix

Branch `feat/android-a1` (from `plan/android-toolchain`). Local only; nothing pushed or merged; PR #17 and Windows security settings untouched. **Production release gate: BLOCKED.** No download, install or licence step happened in A1.

## What was built
| Piece | Where | What it does |
|---|---|---|
| Doctor | `electron/lib/android-doctor.js` | Reports, against the pinned matrix (JDK 17, Gradle 8.13, AGP 8.13.2, Kotlin 2.1.21, platform `android-36`, build-tools `35.0.0`, platform-tools, SDK licence), exactly what is present or missing. Reason codes: `JDK_MISSING`, `JDK_17_REQUIRED`, `ANDROID_SDK_REQUIRED`, `ANDROID_PLATFORM_TOOLS_MISSING`, `ANDROID_PLATFORM_MISSING`, `ANDROID_BUILD_TOOLS_MISSING`, `ANDROID_LICENSE_NOT_ACCEPTED`, `GRADLE_UNAVAILABLE`. Emulator, system image and cmdline-tools are optional and never change "ready". **It only reads files**: no process, no network, no write, no licence acceptance (a test scans the source for any such API and a second test checks the disk is unchanged after a run). Discovery: explicit option, `JAVA_HOME` / `ANDROID_HOME`, then the CodeSovereign-owned folder |
| Probe | `electron/lib/adapters.js` | the existing host probe gains `android.doctor` (additive; a failure leaves it `null`) |
| Generator | `dist/engine.mobile.js` | now emits the pinned matrix that A0 actually built: AGP 8.13.2, Kotlin 2.1.21, `compileSdk`/`targetSdk` 36, `buildToolsVersion "35.0.0"`; the supported `android {}` DSL (no internal `BaseAppModuleExtension`, no deprecated `kotlinOptions`); `android.builder.sdkDownload=false` (a build can never fetch SDK packages by itself); wrapper properties pin Gradle 8.13 with its published SHA-256 and a 180 s network timeout; repositories only in `settings.gradle.kts`; a real JUnit test (`ItemsTest`) over a small pure function the Activity uses, so `testDebugUnitTest` has something to run; README names the pinned packages |
| Tests | `test/android-doctor.test.js` | **37 checks** with fake toolchain layouts (any host): full set ready; nothing installed gives every blocker in a fixed order; JDK 11 / 1.8 / 21 / JRE-only; no or empty licence; build-tools missing / 34.0.0 / no aapt2; platform 34 only; no adb; no Gradle; wrapper without checksum or jar/scripts not accepted; discovery precedence; read-only proofs; generator matches the doctor's matrix |

## Evidence
* `node test/run.js android-doctor`: **37 passed, 0 failed**; `adapters` suite 66 passed, 0 failed.
* **Real build of a generated project** (the fixed generator's output for WorkoutLog, built on this laptop with the A0 toolchain, warm Gradle cache): `assembleDebug testDebugUnitTest` **BUILD SUCCESSFUL in 2 m 6 s**, first attempt; `ItemsTest` **2 tests, 0 failures, 0 errors**; `app-debug.apk` 5,766,141 B. Label: **built and unit-tested, NOT isolated** (Gradle ran the project's build scripts with the user's own rights).
* The doctor run against this machine's real folder: ready (JDK 17.0.21, SDK, platform-tools, API 36, build-tools 35.0.0, licence present, Gradle 8.13); emulator and system image missing (optional, A4).

## Limits (not closed)
* The generator still emits the wrapper **properties** only, not `gradle-wrapper.jar` / `gradlew`, so a project alone is not self-building: the doctor does not count a wrapper without them. The Gradle install provisioned in A2 covers it; shipping the wrapper is an A2/A3 decision (the jar is a binary that needs its own checksum and approval).
* The doctor is not shown in any screen and is not a gate yet; A3 wires it into the adapter stages.
* `androidRun` is unchanged: it still writes `local.properties` into the project and runs Gradle without the task/flag allow-list (A3).
* JUnit (and the other dependencies) still download from Google Maven / Maven Central on the first build; on this machine the network is slow and intermittent (A0 finding 5).
* No isolation: results stay "built, NOT isolated".

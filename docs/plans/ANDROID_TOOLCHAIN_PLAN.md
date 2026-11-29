# Plan: a verified Android build path in CodeSovereign (Windows, CPU-only laptop)

Status: PLAN ONLY. Nothing here is built or installed. Written 2026-11-14 from a read-only audit of the repository, a read-only probe of this machine, and the Android documentation of the same week. Every number marked (est.) must be re-checked before it is relied on.

## 1. Goal, and what "done" means
One generated Android project goes from source to a **real, inspected APK on this Windows laptop**, with compiler output and unit-test results as evidence, under CodeSovereign's existing approvals, bound to the proposal hash and the source revision (the DB-5.9 revision function).

Words, never mixed (same discipline as the hand-off): *source generated* / *toolchain missing (BLOCKED, with the reason)* / *built (APK exists, hash and badging recorded)* / *unit tests passed | failed* / *installed on a device* / *launched, no crash in logcat*. **"Verified" is reserved for a run inside a verified isolation**; until the isolation exists the strongest honest line is "built and unit-tested, NOT isolated" (section 6).

## 2. What exists today (audited, not assumed)
| Piece | State |
|---|---|
| `TechnologyAdapter` contract, `android` adapter (detect/commands/diagnose, `canBuildLocally`, `remoteBuildTarget`) | exists (`dist/engine.adapters.js`) |
| Router, host probe, BLOCKED reason codes (`ANDROID_SDK_REQUIRED`, `GRADLE_UNAVAILABLE`, `GRADLE_DEPENDENCIES_UNAVAILABLE`, `NO_EMULATOR_ACCELERATION`, `NO_AVD`, `EMULATOR_BOOT_TIMEOUT`) | exists (`electron/lib/adapters.js`, `dist/engine.runtime-router.js`) |
| Generator for a Kotlin/Gradle project + Maestro flow | exists (`dist/engine.mobile.js`) but pins **AGP 8.2.0**, Gradle 8.13 wrapper, `compileSdk 34`, and uses an internal AGP class (`BaseAppModuleExtension`) |
| `androidRun`: gradle -> APK -> emulator -> install -> logcat | written; **never demonstrated end to end on this machine.** The repo's own test says Android is proven "at the generation + probe level"; `CLAIMS_AUDIT.md` records no Java/Gradle/adb/SDK here. The doc line "confirmed on this machine" is unsupported |
| Toolchain installer | **none.** `Bootstrap` only prints commands; nothing downloads anything |
| Unit-test stage (`testDebugUnitTest`) | named in the adapter's command list, no stage, no evidence |
| Where Gradle runs | the `adapter:run` IPC with spawn, **not** the `proc:run` path (its allowlist has no gradle/java/adb) |

This machine (probe): Ryzen 7 5700U, 16 threads, ~32 GB, 828 GB free, Windows 11 Pro, virtualization on in firmware, a hypervisor present, winget 1.29 present. **Missing: Java, Gradle, Android SDK, adb, emulator, Rust, Flutter, CMake, vcpkg; .NET has runtimes only (no SDK).** Emulation on a CPU-only laptop is slow; a physical phone over adb is the better target.

## 3. The pinned matrix (do not chase "latest")
Android's compatibility tables (docs, this week): AGP 9.5 needs Gradle 9.6.0 + Build-Tools 36.0.0 + JDK 17; **AGP 8.13 needs Gradle 8.13 + Build-Tools 35.0.0 + JDK 17**; API 36 needs AGP >= 8.9.1. Proposal for the first target (a set that is documented as compatible and that the generator already half-uses):
**JDK 17 (Temurin) + Gradle 8.13 (wrapper, with its SHA-256 pinned) + AGP 8.13.x + Kotlin matching AGP's notes + platform `android-36` + build-tools `35.0.0` + platform-tools.** AGP 9.x is a later, separate step (its DSL changes; the generator must not use internal classes).

## 4. Milestones (each ends with evidence, not with code)
- **A0 - spike by hand, with your approval (no product code).** Install the matrix on this laptop, build the generator's "WorkoutLog" once, record versions, sizes, times, and every surprise. Purpose: find what the plan got wrong before it becomes architecture. Needs about 1-2 GB of downloads (est.: JDK ~190 MB, command-line tools ~150 MB, platform + build-tools ~150 MB, Gradle ~130 MB, dependencies a few hundred MB) and your decision on the network and licence steps.
- **A1 - doctor and generator fix (no network, no install).** A read-only Android doctor reporting exactly what is missing against the pinned matrix; fix the generator (supported `android {}` DSL, `compileSdk 36`, a real JUnit test so `testDebugUnitTest` has something to run, wrapper `distributionSha256Sum`). Tests with fake SDK/JDK layouts.
- **A2 - approved provisioning.** An installer that only ever acts after a native approval per item showing the exact URL, host, size and expected SHA-256; **Android SDK licence acceptance is its own explicit approval** (never `yes | sdkmanager --licenses`); installs into a CodeSovereign-owned folder (`%LOCALAPPDATA%\CodeSovereign\toolchains\android`), not machine-wide; JDK as a checksummed portable archive (no admin) or winget `EclipseAdoptium.Temurin.17.JDK` if you prefer a system install; every step audited and reversible (one "remove toolchain" action).
- **A3 - adapter stages and evidence.** Stage model like iOS: `toolchain` / `dependencyResolution` / `build` / `unitTests` / `apkInspection` (`aapt2 dump badging`: applicationId, versionCode, minSdk, permissions, SHA-256) with the evidence file bound to proposal hash + source revision. Stop writing `local.properties` into the project silently (pass the SDK by environment or include it in the approved file list). Dependency downloads need an approved repository allowlist (Google Maven, Maven Central) and a recorded resolution report.
- **A4 - a real device.** `adb install` on a **physical phone** you authorize (USB debugging, per-device), launch, logcat crash scan. The emulator stays optional (slow without a GPU; needs the Windows hypervisor feature, which this project will not change on its own).
- **A5 - through the hand-off.** Native agent applies the approved changes -> the adapter builds and unit-tests -> the result is worded by the same labels as DB-5.9. Same gating on isolation.
- **A6+ - reuse the shape** for .NET (SDK + NuGet), then Flutter, then CMake/vcpkg, Tauri/Cargo, SwiftPM.

## 5. Tests and acceptance
Fast, fake-toolchain unit tests (CI-safe): wrong JDK (11) -> `JDK_17_REQUIRED`; no licence -> `ANDROID_LICENSE_NOT_ACCEPTED`; wrong checksum -> refuse and delete; offline; tampered wrapper checksum; missing build-tools. A real-build acceptance on this laptop after A2 (APK built, badging read, unit tests pass), plus the packaged-app run through the real UI as in earlier milestones. Negative real tests: a build script that tries to run a command or read outside the project must be **flagged** (section 6).

## 6. The boundary problem (decides the vocabulary)
Gradle executes the project's build scripts: that is arbitrary code running with your user rights, exactly like the tests the hand-off already refuses to count. So until a verified isolation exists the Android result may say *built* and *unit-tested*, always with "NOT isolated", and never "verified". Interim safeguards: a project's build files are part of what you approve (changes to `*.gradle(.kts)`, `gradle.properties`, `settings`, the wrapper, `buildSrc`, version catalogs block the run like `package.json` does today); Gradle task and flag allow-list (`assembleDebug`, `testDebugUnitTest`, `dependencies`; no init scripts, no composite builds, no `-P` secrets); dependency verification metadata where available. The isolation itself (restricted token / job object / a throw-away VM) is a **separate plan**, and it is the real gate for Android, .NET, Flutter and the rest.

## 7. Risks
Download sizes and times; Google's download URLs and published checksums must be verified at A0; Windows long paths and antivirus slow Gradle; a first build needs the network (conflicts with "offline first" unless dependencies are pre-resolved); Gradle daemon memory (the generator sets 2 GB, fine at 32 GB); debug APK only (release signing means keystores = credentials: out of scope and refused by default).

## 8. Decisions needed from you
1. May A0 install a JDK + the Android command-line tools on this laptop (into a CodeSovereign-owned folder)? And the Android SDK licence is yours to accept.
2. Do you have a physical Android phone to use over adb (recommended), or must the emulator be supported?
3. Pin AGP 8.13 now (recommended) or go straight to AGP 9.x?
4. Is "built and unit-tested, NOT isolated" an acceptable interim status, or should Android wait for the isolation plan?

## 9. A0 spike results (2026-11-14, this laptop)
Label: **built, NOT isolated.** Nothing here is "verified"; Gradle ran the project's build scripts with the user's own rights.

**Result:** `assembleDebug` of the generator's WorkoutLog produced `app-debug.apk` (5,765,753 B, SHA-256 `E75945F7FB265B8791701424F3DC5BEF55B18E9B4CBA89FE5C280CF36B629DC7`). `aapt2 dump badging`: package `com.codesovereign.workoutlog`, versionCode 1, versionName 0.1.0, compileSdk/targetSdk 36, launchable activity `MainActivity`. Not installed on any device and not launched. **Unit tests: not run** (the generated project has no test sources, so `testDebugUnitTest` has nothing to execute).

**Installed (CodeSovereign-owned, `%LOCALAPPDATA%\CodeSovereign\toolchains\android`, no PATH/registry/Windows setting changed):** Temurin JDK 17.0.21+9 (zip 191 MB), command-line tools 15859902 (156 MB), Gradle 8.13 (137 MB, SHA-256 matched the published value), SDK packages platform-tools 37.0.1, platforms;android-36, build-tools;35.0.0. Footprint after the build: SDK ~428 MB, Gradle cache ~1.34 GB. The user accepted the SDK licence for those three packages only.

**What the plan got wrong / surprises (feed A1-A3):**
1. The generator's project does not build as generated: AGP 8.2.0 + compileSdk 34 needed Platform 34 and Build-Tools 34, which AGP **silently tried to download during the build** (outside the approved packages; it failed on the network and the partial folders were removed). Fix in A1: pin AGP 8.13.x, compileSdk 36, buildToolsVersion 35.0.0, Kotlin 2.1.21, and set `android.builder.sdkDownload=false` so a build can never fetch SDK components on its own.
2. `sdkmanager` works but warns that its SDK XML (v4) is newer than it understands, and it is being replaced by the new Android CLI; A2 should not depend on it long term. Piping `y` through PowerShell to the `.bat` did not reach the licence prompt (nothing was accepted by it); `cmd /c "type yes.txt | ..."` did, after the user's explicit acceptance.
3. The generator emits Gradle wrapper properties but no wrapper jar or scripts, so a stock Gradle 8.13 had to be installed separately. A1 must either ship the wrapper (with `distributionSha256Sum`) or provision Gradle itself.
4. `kotlinOptions {}` is deprecated (warning); repositories declared in `build.gradle.kts` conflict with the settings' preferred-repository mode (warnings).
5. **Network is the dominant risk on this machine**: dl.google.com delivers ~0.4-0.6 MB/s here, Gradle's 30 s default timeouts failed on the AGP jars, and DNS lookups intermittently fail ("No such host is known"). It took 8 attempts (the first 7 failed on resolution, never on code) to complete the first build; Gradle's cache makes each retry cheaper. Needed in `GRADLE_USER_HOME/gradle.properties`: connection/socket timeouts of 180 s and 6 repository retries. A3 must treat dependency resolution as retryable and report "network unavailable" as its own state, not a build failure.
6. The final successful build took 1 m 42 s on a warm cache (the first cold attempts spent 6-9 minutes before failing on timeouts).

**Still open:** physical phone vs emulator (A4), AGP 8.13 vs 9.x (the spike used 8.13.2), and whether "built, NOT isolated" is acceptable as the interim status.

## 10. Decision: emulator, no phone (2026-11-15)
The user has no Android phone, so A4 targets the **emulator**; a physical phone stays a later option.
- **Acceleration:** firmware virtualization is on and a hypervisor is present (read-only probe). Whether the Windows Hypervisor Platform feature is enabled could not be read without elevation, and this project will not change Windows features on its own. The proof is the emulator's own `emulator -accel-check`, run only after the emulator package is installed. If acceleration is not available the result is BLOCKED (`NO_EMULATOR_ACCELERATION`) with the exact manual step for the user to decide; a software-only emulator is not used (too slow to be meaningful on a CPU-only laptop).
- **Extra downloads (each needs its own approval, size and SHA-256 shown first):** `emulator` (~300-400 MB est.) and one system image, `system-images;android-36;google_apis;x86_64` (~1-1.5 GB est.; verify the exact id and size with `sdkmanager --list` at that time). A further SDK licence acceptance is the user's own and is not assumed from A0.
- **A4 becomes:** create an AVD in a CodeSovereign-owned folder (`ANDROID_AVD_HOME`), cold boot headless-or-windowed with a boot timeout (`EMULATOR_BOOT_TIMEOUT`), `adb install` of the hash-checked APK onto that emulator only, launch, logcat crash scan, then shut the emulator down. Label stays "built and launched in an emulator, NOT isolated".
- **Order unchanged:** A1 (doctor + generator fix) and A2 (approved provisioning) come first and need no emulator; the emulator is the last provisioning item.

# Android A4: the emulator step

Branch `feat/android-a4` (from `feat/android-a3`). Local only; nothing pushed or merged; PR #17 and Windows security settings untouched. **Production release gate: BLOCKED.** Label for any pass here: **built and launched in an emulator, NOT isolated.**

## What was built
| Piece | Where | What it does |
|---|---|---|
| Approved install of the emulator set | `android-provision` (`packagesInstall('emulator')`, `licencePrepare('emulator')`) | A second package set next to the build set: `emulator` and `system-images;android-36;google_apis;x86_64` (about 1500 MB, estimate). Same flow and same fail-closed native approval as A2: the dialog names both ids, the host, the large size and where it goes; the SDK licence is not assumed (it is read and accepted by the user only if not already accepted). Needs the build packages first (`NEEDS_SDK_PACKAGES`: adb must exist). The page may name the set with one of two words (`build`, `emulator`); any other value or extra field is refused. `sdkmanager` vocabulary now allows exactly these two extra ids and still refuses every other package, image and `--uninstall` |
| Emulator runner | `electron/lib/android-build/emulator.js` | Eight steps, each with status and evidence: `gate` -> `accel` -> `avd` -> `boot` -> `install` -> `launch` -> `observe` -> `shutdown`. Starts every process directly (`emulator.exe`, `adb.exe`, `java ... AvdManagerCli`): no shell, no `.bat`, minimal environment. Nothing is downloaded by it |
| Gate | step `gate` | The doctor must be ready AND the emulator, the system image and the command-line tools present, else `blocked` with the reason (`EMULATOR_MISSING`, `SYSTEM_IMAGE_MISSING`, ...) and no process. The APK must still hash to what the build stages inspected (`APK_CHANGED` otherwise); the `applicationId` is validated against a strict pattern before it can reach the device shell |
| Acceleration | step `accel` | The emulator's own `-accel-check`. If it fails the run is `blocked` (`NO_EMULATOR_ACCELERATION`) before any AVD or boot; CodeSovereign never changes Windows features |
| AVD in our folder | step `avd` | `ANDROID_AVD_HOME` = the owned `avd` folder (added to the fixed list "Remove toolchain" may delete); created for the pinned image only |
| One emulator, by name | `boot`..`observe` | Fixed console port 5584 (serial `emulator-5584`), cold boot headless, no snapshot, software GPU. **Every adb call is `-s emulator-5584`**, so a phone or the user's own emulator is never addressed. Boot has a timeout (`EMULATOR_BOOT_TIMEOUT`), an early exit is `EMULATOR_EXITED`, cancel is `CANCELLED` |
| Install, launch, observe | | `adb install -r -t` of the hash-checked file; launch through `monkey`; "alive" = `pidof`; crash scan of logcat (`FATAL EXCEPTION` in the app's process, `ANR`); a screenshot when adb returns one. Pass means: installed, alive after launch, no crash in the log. It is **not** a test of the app's behaviour |
| Shutdown | step `shutdown` | In every outcome: `adb emu kill`, then the process tree is killed |
| `androidRun` | `adapters.js` | The old inline emulator code (spawn emulator, adb shell calls, Maestro) is replaced by the runner. Statuses: `PASS`, `FAIL`, `BLOCKED` with the step and reason |
| Card | Settings | An "Emulator (to run the app)" box: size, state, an install button enabled only when the build packages are present, and the statement that acceleration is checked with the emulator and Windows features are never changed |

## Evidence
* `node test/run.js android` (doctor, provisioner, builder, emulator, card): **246 passed, 0 failed** at the time of writing; `test/android-emulator.test.js` has 40 checks: hostile package names, every gate, acceleration failure (no AVD, no boot), the full eight-step path (adb always `-s emulator-5584`, direct processes only, environment, shutdown), seven failure shapes each still shutting the emulator down, cancel, exceptions, source guards, and the provisioner/IPC/preload for the emulator set (denial reaches nothing, approval runs `sdkmanager` with only the two ids, no-op when present).
* The process runner is scripted: **no emulator was installed, started or downloaded in A4.**

## Not verified (honest list)
* **No real emulator run.** The emulator and the 1 GB+ system image are not installed on this laptop, and installing them needs your own approvals and licence decision in the native windows, which a script cannot give. So `-accel-check` has never been run here, the real `AvdManagerCli` arguments (`create avd ... -d pixel_5 --force`, answer `no` to the hardware-profile prompt) and the real boot time are untested, and the first real run may need adjustments. Hardware acceleration on this machine is still unproven (section 10 of the plan).
* The `pixel_5` device profile, the `-gpu swiftshader_indirect` choice and the 8 minute boot timeout are expectations, not measurements.
* Not isolated: the emulator is a VM, but it is started by tools running with your user rights, and the APK came from a build that ran the project's scripts with those rights.
* Maestro UI driving was dropped from the old path; it is not part of A4.
* The card and the native dialogs were not clicked in the packaged app.

## Next
A5: the first real emulator run, step by step with you at the keyboard (approve the emulator download, read the licence if asked, `-accel-check`, boot, install, launch), recording real timings; fix what it finds. After that the isolation plan remains the gate for "verified".

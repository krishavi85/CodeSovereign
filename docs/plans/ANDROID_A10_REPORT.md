# Android A10: rebuilt installers, isolation options

Branch `feat/android-a10` (from `feat/android-a9`). Local only; nothing pushed or merged; PR #17 and Windows security settings untouched. **Production release gate: BLOCKED.**

## Part 1: the isolation options (analysis only)
`docs/plans/ANDROID_ISOLATION_OPTIONS.md`: why every Android result is still "NOT isolated", what this machine offers (read-only probe: Windows 11 Pro build 26300, hypervisor present, `WindowsSandbox.exe` and the Hyper-V module present, Sandbox feature state not readable without elevation), four options compared, a recommendation (prototype building inside Windows Sandbox, emulator kept on the host and fed only the hash-checked APK), and what the word "verified" would require (an execution ledger and negative controls). Nothing was enabled, installed or launched. **Open decision for the user:** whether to enable Windows Sandbox (an administrator action and probably a restart).

## Part 2: the packaged app and the installers, rebuilt with A9
* `npm run dist:win` (electron-builder 26.15.3, Electron 43.6.0) rebuilt `release/win-unpacked`, the NSIS installer and the portable exe from this source tree (the first attempt failed with `EBUSY` because the user's packaged window was open; the user closed it).
* The asar contains the A9 code (the `ui` step and the card's "Read the screen and tap once" text were found in it).
* `scripts/android/a6-app.js --exe=...` on the new unpacked build: **15/15 PASS** (`docs/plans/evidence/a10-packaged-app.json`).
* Artifacts (git-ignored, in `release/`): `CodeSovereign-0.1.0-alpha.5-x64.exe` (118,959,083 bytes, SHA-256 `9EDD2448629016254F9C0B8AA0C247D826F0762F522EA9040C0CF96B81273BCA`), `CodeSovereign-0.1.0-alpha.5-portable.exe` (118,729,085 bytes, SHA-256 `DB9E57EBF1763693EB77F1D37FD6DEE3EBC1D8E79BCFF338624488ADB836BDD4`).

## Findings and limits
* **Both installers are NOT code-signed** (`Get-AuthenticodeSignature`: NotSigned, no certificate), although the build log prints "signing with signtool.exe" lines. An unsigned installer triggers Windows SmartScreen warnings; code signing is a release-gate item that needs a certificate the project does not have.
* **The installers were not run.** Installing software on the user's machine is their call; the install path (a clean install, upgrade, uninstall, whether the toolchain folder survives an uninstall) is untested.
* Only the unpacked build was exercised (read-only checks, and in A8 a full in-app run). The A9 `ui` step has not been run through the packaged app's card.
* Not isolated; the release gate is unchanged.

## Next
A11 candidates: a clean install / uninstall trial of the NSIS installer (needs the user's go-ahead, ideally on a disposable VM or after a restore point); run the in-app flow once more to see all nine steps in the card; the isolation prototype if the user enables Windows Sandbox.

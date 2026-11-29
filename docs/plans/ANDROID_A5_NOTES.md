# Android A5 notes: the first real run did not start (2026-11-15)

Branch `feat/android-a5`. Nothing installed, approved or changed. Gate stays BLOCKED.

## Finding: the toolchain built in A0-A4 lives in a virtualized AppData folder
* Processes started by the Claude desktop app (the Bash/PowerShell tools of this session) see `%LOCALAPPDATA%\CodeSovereign\toolchains\android` with JDK 17, Gradle 8.13, the SDK and the accepted licence.
* The user's own terminal tab sees the SAME path as **missing** (`exists: false`; doctor: every blocker). The files are physically under
  `C:\Users\krish\AppData\Local\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Local\CodeSovereign\` (Windows packaged-app file virtualization of writes under AppData).
* Consequence: A0-A3 results (APK, 19/19 provisioner live checks, the five-stage build) are valid for processes of the Claude app only. The real CodeSovereign app, and any terminal the person types into, see an empty toolchain folder. `scripts/android/where-root.js` prints what a shell sees.
* So the A5 harness run in the user's terminal stopped at the doctor ("finish A2 first") before any prompt.

## Options (none taken)
1. Provision again from the user's terminal into the real folder (re-downloads about 450 MB of pinned archives plus the SDK packages; every step approved by the person).
2. Copy the virtualized folder into the real one (no download; contents were checksum-verified when installed in A0/A2 but would be "adopted", not ledgered).
3. Run the emulator step from the Claude app's own process tree (no change of folders), but then the person cannot type the approval in their terminal; an in-app approval path would be needed.

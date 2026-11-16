# Android A9: a smoke check of the app's behaviour in the emulator

Branch `feat/android-a9` (from `feat/android-a8`). Local only; nothing pushed or merged; PR #17 and Windows security settings untouched. **Production release gate: BLOCKED.** Label: **built and launched in an emulator, NOT isolated.** This is a smoke check, not a test suite for the app.

## What was added
A new emulator step `ui` between `launch` and `observe` (now nine steps: gate, accel, avd, boot, install, launch, **ui**, observe, shutdown) in `electron/lib/android-build/emulator.js`:
1. **Read the screen:** `uiautomator dump` through adb (up to four tries) and an own parser of the XML (classes, packages, text, clickable flags, bounds; entities decoded; garbage gives no nodes, never a throw). The app's own window must be on screen: nodes from another package (the launcher) give `APP_NOT_IN_FOREGROUND` and **no tap is sent**; an unreadable screen is `UI_DUMP_FAILED`.
2. **One interaction, only when the screen has a text field and a button:** tap the centre of the first text field, type the fixed constant `csprobe7` (letters and digits; nothing from outside ever reaches the device shell), read the screen again for the button's fresh bounds, tap its centre (integers computed from the dump). Then read the screen up to three times (a list may redraw late). The app must still be on screen (`APP_LEFT_FOREGROUND_AFTER_TAP` otherwise: a crash or close).
3. **Evidence:** the elements and texts seen, whether the typed text reached the field (`typedSeen`), whether it shows up in the app (`visibleEffect`, reported not demanded, because other apps look different), the number of reads, and two screenshots (before and after the tap) with relative paths.
The pass message now says: window on screen with content, one scripted interaction left it on screen, no crash in the log; a smoke check, NOT a test of its behaviour, NOT isolated. The card lists the new step ("Read the screen and tap once").

## Evidence
* `node test/run.js android`: **309 passed, 0 failed** (the emulator tests have 53 checks; new: parser, the exact three input commands, two screenshots, no visible effect is reported not failed, a late redraw is read again, unreadable screen, launcher on screen, app gone after tap).
* **Real emulator runs** of WorkoutLog on the real toolchain (harness, evidence `docs/plans/evidence/a9-emulator-ui.json`, screenshots `a9-launch.png`, `a9-after-tap.png`): two runs, both **passed**. Run 1: `visibleEffect` false (the screen was read once, 1.5 s after the tap). Run 2: `typedSeen` true, `visibleEffect` true, the list went from `first workout` to `first workout` + `csprobe7`; the screenshot after the tap shows the new row and the cleared field. Because run 1 read too early, the check now re-reads up to three times (covered by a test; **not yet repeated on the real emulator after that change**).
* Whole run about 160-190 s (boot 134 s, the new step 22 s).

## Not verified (honest list)
* The retry change after run 1 was tested with a scripted adb only; the last real run was before it. Two real runs is a small sample.
* The interaction is generic (first text field, first button). It says nothing about other behaviour of the app (its unit tests cover `normalizeItem`), and nothing about apps without a text field and a button: for those only the screen read and "still on screen" apply.
* Not isolated; the emulator is a VM started by tools running with the user's rights.
* The in-app card (A7/A8) was not re-run after this change; it renders the new step from tests only.

## Next
A10 candidates: rebuild the installer and test the install path; run the in-app flow once more to see the nine steps; OS isolation (the only route to "verified").

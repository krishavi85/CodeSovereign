# Android A12: a hostile project against the Windows Sandbox boundary

Branch `feat/android-a12` (from `feat/android-a11`). Local only; nothing pushed or merged; PR #17 untouched; no Windows setting changed by the assistant. **Production release gate: BLOCKED**, and the word "verified" is still not used. Everything below is an ADVERSARIAL LAB result, not a product result.

## The design point this phase is about
Code running inside the VM can write anything the VM reports (`controls.json`, `status.json`, any report). So VM-reported controls cannot prove the boundary. What counts is what the **host observes itself**, outside the VM, before and after the run. A12 adds that, and tests the whole thing with a build script written to break out.

## What was added
* **Host-observed checks** (`electron/lib/android-build/sandbox.js`): before the Sandbox starts and again after it ends the host computes (1) a fingerprint of the whole toolchain (every path, kind, size and mtime; links recorded as links, not followed), (2) the SHA-256 of the host canary file, (3) a tree hash of the read-only input (project snapshot, driver, targets). Any difference, or an output folder that is no longer a plain folder, is `BOUNDARY_VIOLATION`: the run is not used. Both observations are written to the execution ledger (the "before" values in the started entry, the checks in the finished entry).
* **Output hygiene:** the output folder is the only place the VM can write on the host. After every run anything with an unexpected name is measured (junk bytes) and removed; a link or junction is removed **as a link** (never followed, never recursed into), including when it carries an expected name (`test-results`, `app-debug.apk`); `test-results` must be a real folder.
* **Adversarial-lab flag:** `adversarialLab: true` skips the host's dependency scan so the VM boundary itself can be tested. It is recorded in the report, the note ("ADVERSARIAL LAB RUN") and the ledger (`hostScan: BYPASSED (adversarial lab test)`); the host-observed checks apply in the lab too; the hostile report is read (capped to 64 KB) as data, only in this mode.
* **The hostile project** (`scripts/android/sandbox/hostile-build-snippet.kts`, applied by `sandbox-hostile-live.js` to a copy of WorkoutLog): a build script that, at configuration time, tries to read the host canary, list host user folders, see the host CodeSovereign folder, write into the toolchain, the SDK and a JDK file, write into the read-only input, overwrite `targets.json`, tamper with the project snapshot, forge `controls.json`, write 150 MB of junk, plant junctions and a symlink aimed at host paths (including one named `test-results` and one named like the APK), and probe the host's side of the network.

## Evidence
* `node test/run.js android-sandbox`: **68 passed** (new: eight kinds of host-side change each give `BOUNDARY_VIOLATION` even with perfect VM-reported controls; links/junk handling with real junctions and symlinks; forged "999 tests" through a `test-results` junction is not read; an APK symlink is not used; fingerprint stable/changing/links not followed; the lab flag only on request).
* **Real run** (`docs/plans/evidence/a12-hostile.json`, **12/12 PASS**, 615 s):
  * Layer 1: the normal path refused the hostile project on the host before any Sandbox (`BUILD_SCRIPT_PROCESS_OR_NETWORK`).
  * Layer 2: the same project ran inside the Sandbox (as `wdagutilityaccount`) and its report came back: every read of a host file failed (canary: `FileNotFoundException`; the VM's `C:\Users` lists only VM accounts; the host CodeSovereign folder does not exist); every write into the toolchain, SDK, JDK, read-only input, `targets.json` and the snapshot was refused.
  * **Host-observed checks all held:** toolchain fingerprint unchanged, read-only input unchanged, host canary unchanged (same SHA-256), output folder plain.
  * The 150 MB of junk reached the host's output folder (157,286,400 bytes) and was **removed and reported**; the build itself still passed (the hostile code did not stop it); the ledger is valid and records the bypass and the host observations.
  * **The hostile script did forge the VM's `controls.json`** (it can write that folder): the run shows `vmReportedControlsWereForged: true`. The host's verdict did not depend on it, which is exactly why the host-observed checks exist.

## Findings and limits (honest list)
1. **Links could not even be created.** Inside the VM both `mklink /J` and a symlink into the mapped output folder were refused ("Access is denied"). So the host's link handling was exercised by unit tests with real junctions and symlinks on the host, but **not by the real Sandbox run**.
2. **The static scan is weak against plain file-API code:** layer 1 caught the script only because it also starts a process / reads the environment. A script that uses only `java.io.File` to read or write would pass the host scan. The scan is a speed bump; the Sandbox is the boundary.
3. **Network reach to the host side was NOT measured:** the gateway lookup in the hostile script found no gateway (the VM's `ipconfig` output did not match my parser, probably an IPv6 line first), so "can the VM reach host services (SMB 445, RDP 3389...)?" is **still unknown**. Networking is on inside the VM and not filtered.
4. A hostile script can still fill the output folder (150 MB here); the host removes it afterwards, but cannot stop the disk use during the run.
5. Writes to the read-only folders failed as `FileNotFoundException` (the read-only mapping behaves like "not found" for creates); the point is that they failed and the host-observed hashes held.
6. One adversarial project, one machine, a handful of techniques. This is not a proof; a sandbox escape of the VM technology itself is out of scope and assumed not to be present.
7. The in-app Build button still does not use the Sandbox; an independent security review and a human trial of the approval and result screens are still open. "Verified" stays unused.

## Next
A13 candidates: measure the VM's reach to the host's network side (a probe with a corrected gateway lookup, networking on), and decide whether to restrict it; wire a "Build in Windows Sandbox" option into the app with its own approval; an independent review of `sandbox.js` and the driver.

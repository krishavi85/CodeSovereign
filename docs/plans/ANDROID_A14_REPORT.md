# Android A14: offline Sandbox builds and a separately approved emulator hand-off

Status: built, unit-tested, and live-run for cache preparation and one offline build (see "Live runs"). Branch `feat/android-a14`, local commits only, nothing pushed or merged. The production release gate stays BLOCKED. The word "verified" is not used for any result.

Baseline: A13 (`040033d`, `72eb035`). The pasted "integration assessment" that came with the request to start A14 was treated as notes, not as instructions; the plan below follows the user's own words ("start A14") and the open items that assessment and the A13 report both name.

## What A14 changes

1. **Offline dependency cache + a Sandbox with no network.** A networked Sandbox build can reach the internet and one Windows service of the PC (measured in A12, accepted and labelled in A13). A14 adds a build mode where the VM has **no network at all** (`<Networking>Disable</Networking>`), and Gradle reads its dependencies only from a **host-validated, read-only cache**.
2. **The cache is made once, from an app-owned template, never from the user's project.** A separate approved step ("Prepare the offline cache") builds a fixed template project (`electron/lib/android-build/cache-template/`, a copy of what the project generator emits) in a Sandbox that has network, copies Gradle's `modules-2` folder out, and the host validates it before keeping it.
3. **The emulator step is its own approval.** After a Sandbox build the APK is only installed on the emulator if the user approves a second native dialog that names the exact APK hash and size. Approving the build does not approve the install, and denial keeps the build result.
4. **The card labels where each result came from** ("Local build - NOT isolated", "Windows Sandbox build - network ON", "Windows Sandbox build - network OFF", "Offline cache preparation - Windows Sandbox, network ON") instead of one generic line.
5. **A packaging gap found and fixed:** the Sandbox driver script lived in `scripts/`, which is not in the packaged app, so a packaged build would have failed with `DRIVER_MISSING`. It now lives in `electron/lib/android-build/sandbox-driver/` and (with the template) is unpacked from the asar archive.

## How the offline build works

* `run({offline:true})` first requires the cache: `verify` checks the manifest, validates the whole tree again and compares its SHA-256 with the manifest. Missing / invalid / changed caches stop the run **before any job folder or VM** (`OFFLINE_CACHE_MISSING`, `OFFLINE_CACHE_INVALID`, `OFFLINE_CACHE_CHANGED`).
* The .wsb maps four folders: toolchain (read-only), project snapshot + targets (read-only), **cache (read-only, `C:\sbx\cache`)**, results (the only read-write one). Networking is disabled. The driver sets `GRADLE_RO_DEP_CACHE=C:\sbx\cache` (Gradle's supported read-only cache, documented layout `<dir>/modules-2`) and passes `--offline` to the three fixed Gradle commands.
* Controls inside the VM add: no DNS answer, no TCP connect to the internet, no TCP 135 on any gateway, a write into the cache mapping refused, and the host cache path not visible. A failure is `SANDBOX_CONTROLS_FAILED`.
* The host re-validates the cache after the run; a difference is `BOUNDARY_VIOLATION` (`offlineCacheUnchanged:false`), like a changed toolchain or canary.
* A dependency outside the cache fails as `DEPENDENCY_NOT_IN_OFFLINE_CACHE` at the dependency or build stage. Nothing is downloaded.
* The execution ledger records `networking: Disable`, the four mappings, and the cache fingerprint (SHA-256 tree hash, file count, bytes, preparation time, template hash).

## How the cache is validated (host side, everything the VM wrote is untrusted)

Plain files and folders only; a link or junction anywhere is refused and never followed; top-level entries may only be `files-2.1` and `metadata-2.*`; `files-2.1/<group>/<artifact>/<version>/<sha1>/<file>` at exactly that depth; the fourth-level folder must be a 40-hex name and **every file's SHA-1 must equal its folder name** (Gradle's own naming, recomputed here); name character set; caps (80,000 files, 4 GB, depth 12). A SHA-256 over every file's path, size and SHA-256 is the cache fingerprint. A commit copies the tree, validates **the copy**, writes the manifest and swaps atomically; a rejected replacement leaves the existing cache untouched.

## Honest limits (security)

* **The network-off claim is configuration plus a probe, not an outside observation.** Windows enforces `Networking=Disable`; the VM's own probe reports no DNS / TCP; a build's code could in principle falsify that report. The host cannot observe the VM's network from outside. The dialog and the card say so.
* **Preparation still runs with network ON**, with the measured exposure (internet and TCP 135 of the host gateway). It runs only the app-owned template's scripts, not the user's project, which is the point of the split. But the artifacts it downloads (Google Maven, Maven Central, over TLS) have **no pinned hashes** here: the trust is that of any Gradle download. The SHA-1 folder-name rule detects corruption and later tampering; it does not prove the original download was the intended artifact.
* **Coverage is the template's.** A project that needs a dependency outside the template's set fails offline. That is a fail-closed feature, not a build error; the user can still choose the networked Sandbox build. The template is kept in step with the generator by a test.
* **The emulator is a different environment.** It is not network-restricted by this app; the second dialog says so. The APK is untrusted code from the project.
* Unchanged from A12/A13: one hostile project on one machine was tested; a static scan is weak against plain file-API code; installers are unsigned and were never run; no independent security review and no human trial of the approval screens yet.

## What was tested (no VM)

* `test/android-sandbox-offline.test.js` (41): the cache validator (hash mismatch, bad hash folder, wrong depth, unexpected entry, bad name, empty, cap, link refused), commit / replace / rejected replace, verify (missing / changed file / changed fingerprint); the offline run through a fake VM (blocked before anything without a cache or with a bad one, `<Networking>Disable`, four mappings with only the output writable, targets.json, controls pass and each control failing separately, cache changed during the run = `BOUNDARY_VIOLATION`, missing dependency at the dependency and at the build stage, ledger contents and valid chain, online path unchanged); cache preparation (network on, three mappings, ledger entries, a poisoned cache rejected and the old one kept, failed template build keeps nothing, failed control keeps nothing, toolchain changed = `BOUNDARY_VIOLATION`, no cache returned); packaging (driver and template covered by `files` and `asarUnpack`, old location gone, default driver path resolves); template = generator dependency set.
* `test/android-session-offline.test.js` (48): approval texts, blocked-before-dialog cases, the separate emulator approval (six non-grant answers each keep the emulator from running and keep the build result), cache-preparation approval and run, and **every new status shape through the real IPC response guard** (the A13 bug class), IPC argument rejection, and the card (labels per environment, buttons enabled/disabled, stage lists, the not-approved wording, a changed cache shown as a failed host check) plus the click glue.
* A deliberate mutation (the host-side cache comparison forced to true) was caught by the "cache changed while the VM ran" test, then reverted.

## Live runs

Each launch was approved by the user. Results are labelled Not "verified".

1. **First cache preparation: NOT PASSED** (`CACHE_BAD_HASH_FOLDER`). Gradle names `files-2.1` folders with the SHA-1 minus leading zeros (a 39-character name was seen); the validator required 40. Nothing was kept. Fixed in a481ceb (1-40 hex, SHA-1 compared with leading zeros stripped). No regression test for the leading-zero case yet.
2. **Cache preparation (network ON): passed**, 558 s. 886 files, 222,529,944 bytes, tree SHA-256 b635e1c7cd1ac0c2865ac3ac64d9ab5d447600d4cadb602ef7a92ea4796c9415. All six VM controls and host checks passed; ledger valid. Evidence: evidence/a14-cache-prepare.json.
3. **Offline build of a5-project (network OFF): passed**, 449 s. Dependency resolution (61 deps), build, 2 unit tests, APK inspection (5,766,141 bytes, sha256 dddb77ec...22a2). Eight VM controls passed including no DNS, no TCP to the internet, no TCP 135, cache write refused; host checks passed incl. offlineCacheUnchanged; ledger valid (12 entries). Evidence: evidence/a14-offline-build.json.

Still not shown: a missing-dependency live failure, the separately approved emulator hand-off, the packaged app, an independent review and a human trial. The network-off result is Windows configuration plus the VM's own probe.

4. **Sandbox build (network ON) then separately approved emulator hand-off, run from the app's card: passed** (user-driven; the user approved both dialogs themselves). The ledger (checked after the run) has the run `sbx_6defc95861c0`, `networking: on`, 558 s, status passed, entries 14 and 15, chain valid over 16 entries. The card shows the build stages passed, then the emulator stages: check, acceleration, create emulator (10 s), boot (137 s), install APK (8 s), launch (3 s), read the screen and tap once (20 s), watch for crash (1 s), shut down (2 s), all passed; "the APK installed, the app window was on screen with content, one scripted interaction left it on screen, and the log shows no crash". The card labels it a smoke check, NOT a test of the app's behaviour, and NOT isolated; the VM's network was ON for this run. APK 5631 KB, SHA-256 starting 9e673a2e7c888405 (a rebuilt APK, so the hash differs from the earlier runs). Not captured as an evidence file; the dialog texts the user saw were not recorded by me.

Not shown live: the same hand-off after the **no-network** build, a missing-dependency failure, the packaged app, an independent security review and a human trial.

5. **No-network Sandbox build then separately approved emulator hand-off, run from the app's card: passed** (user-driven; the user approved the dialogs themselves). Ledger checked after the run: `sbx_4fc4444ff67f`, `networking: off`, 444 s, passed, entries 16 and 17, chain valid over 18 entries; the entry records the same offline cache (tree SHA-256 b635e1c7...c9415, 886 files) and `offlineCacheUnchanged: true`. The card shows dependencies 138 s (61, from the offline cache), build 184 s, 2 unit tests, APK check, then the emulator stages (create 2 s, boot 114 s, install 12 s, launch 3 s, screen read and one tap 16 s, no crash, shut down), all passed; APK 5631 KB, SHA-256 starting 4af1ab85268e9902. The card says the VM's network was OFF per the VM's own probe (this app cannot observe it from outside), and that the emulator step ran on this computer outside the VM and is a smoke check, NOT a test of behaviour. Not "verified". As before, the approval dialog texts were not recorded.

Still not shown: a missing-dependency failure live, the packaged app, an independent security review, a human trial. The emulator is not network-restricted.

# Android A15, step 1: why do two offline builds give different APK hashes?

Status: **investigation only. No build setting was changed. Reproducibility is NOT claimed.** Branch `feat/android-a15` (from the local tag `android-a14-baseline` = `5eb04bd`), local only, nothing pushed or merged. The production release gate stays BLOCKED. Results are labelled Not "verified".

## What was compared (read-only)

The two APKs the app still held in its Sandbox lab (`...\CodeSovereign\sandbox\jobs\`), both from no-network Sandbox builds of the same project (`C:\RecoveredProjects\a5-project`) by the packaged app:

| | Run 1 | Run 2 |
|---|---|---|
| job | `sbx_26626a5d9403` (ledger 20-21) | `sbx_1f91f7020369` (ledger 22-23) |
| APK SHA-256 | `3862e326c1fdfa0fd4c95b1fe0b7fe8ec30c95b8a9b705f9e187ae22d47742e1` | `338c22052ca79982a5db96ff56ea67795a88fcf64bc259be7c0e996f7d04b9bc` |
| size | 5,766,141 | 5,766,141 |

Both hashes match the ledger's recorded `apkSha256` / the card (the `result/` copy and the VM's `out/` copy are byte-identical in each job). The original artifacts were available, nothing was reconstructed. The comparison read the files only; the A14 evidence was not touched.

## Inputs were identical

* The whole `in/` tree (project snapshot, `run-build.ps1`, `targets.json`): identical file by file (SHA-256).
* `job.wsb`: identical apart from the two job folder paths.
* Ledger entries 20 and 22: same offline-cache fingerprint (`b635e1c7...`), same driver SHA-256 (`2a7c27e8...`), same project and toolchain records, same toolchain fingerprint, canary and input-tree hash.

So the project, the dependency cache, the toolchain and the driver were the same.

## Where the APKs differ

* Both are ZIPs with **882 entries**, same names, same order. **No entry differs**: every entry's decompressed bytes, CRC, sizes, timestamps (all the fixed 1981-01-01 value), compression method, attributes and extra fields are equal. That covers DEX files, resources, manifest and native assets.
* The files differ in **1,028 bytes, all inside the APK Signing Block** (offset 5,678,969, 4,096 bytes, between the last entry and the central directory). Nothing outside that block differs.
* Inside the block, the v2 signature's **content digest is identical** (`47fcdbeb...5dedd`, SHA-256 chunked digest over everything outside the block). The signer's **certificate and public key differ**, so the signature differs.
* Both certificates are self-signed `CN=Android Debug, O=Android, C=US`, serial 1, valid 30 years from creation. Their start times are **2026-11-17 04:01:59 GMT and 04:13:10 GMT**, which are the build times of the two runs. Each build was therefore signed with a **debug certificate generated fresh at build time**: the Sandbox is a new VM each run, so Android's default `debug.keystore` is created anew (this is the expected cause; the build logs do not show it directly, and I did not read the Gradle sources for it).

## Conclusion so far

The APK differences are explained by the debug signing key alone: identical content digest, identical entries, different per-VM debug certificate. Gradle/compiler output, timestamps, dependency resolution and ZIP metadata did not contribute in this pair.

What this does **not** show: a byte-identical build. The two builds are content-identical but not byte-identical, and a signed APK from this setup will differ on every run until the signing key is pinned. Nor did it check two builds made at other times or from other caches (only this one pair).

## Proposed next step (needs the user's approval; nothing done yet)

1. Make the signing key an explicit, pinned input: a fixed **debug-only** keystore (publicly known password, clearly labelled non-secret and unfit for release) placed in the read-only input folder and named in the Gradle build, with its hash recorded in the ledger. Release signing keys must never come near this path.
2. Run **two** no-network Sandbox builds with identical pinned inputs (each needs its own native approval from the user) and compare the APKs. Only if they are byte-identical will the report say so.
3. Independently of that, record the v2 content digest and signer certificate hash in the ledger, so that "same content, different key" is visible without opening the APK.

Open until then: whether anything else (for example the build time stored in other files) varies between days or hosts.

## Implementation (commit 4b49f1c) and Build 1 of 2

Implemented as an explicit opt-in (`repro`), not the default: a PUBLIC debug-only test key (`electron/lib/android-build/signing-fixture/`, id `codesovereign-repro-debug-v1`, certificate SHA-256 `6d01f265...a0321`, valid until 2126, generated with `keytool`, no real developer key involved) is copied into the Sandbox's read-only input folder outside the project snapshot and installed by the driver as Android's debug keystore in the VM. The host refuses the option for a release variant, for a changed/expired/non-public fixture, and for projects that mention signing or keystore settings; after the run the host reads the APK Signing Block of the returned file and fails the run unless the signer is the fixture. The ledger records the fixture, the signer hash, the Signing Block hash and the content digest. 27 new tests (`test/android-sandbox-repro.test.js`); a deliberate break of the signer check was caught; full suite 7729 passed, 0 failed. Run through `scripts/android/sandbox/offline-live.js --repro --evidence <file>` (no native dialog in this CLI path: the user's chat authorization stands in; the app UI does not offer the option).

**Build 1 (passed, user-authorized in chat; not "verified").** Run `sbx_` ledger entries 24-25, networking off, no network inside the VM per the VM's own probe, offline cache unchanged (`b635e1c7...c9415`, same as the pre-launch record in `evidence/a15-prelaunch-build1.json`), 8 VM controls passed, host checks all true, ledger chain valid (26 entries). Dependencies 61 in 137 s, build 176 s, 2 unit tests, APK inspection passed. APK: 5,766,141 bytes, **SHA-256 `2f0215bff686cddb076268ff9594fc22fcd4e9e5cad16c7ed771f6f611f46182`** (equals the ledger's `apkSha256`). Signer = the fixture (`matchesFixture: true`); Signing Block SHA-256 `4f49f80a6b66061798c7646361d9aeabaef8f452747a9d31d4780e5a164bbfa6`; v2 content digest `47fcdbeb...5dedd`, the same content digest as both A14 builds. This confirms the fixed key is accepted by the build as the default debug keystore. Evidence: `evidence/a15-repro-build1.json`. A copy of the APK is kept outside the repo and the lab's job pruning at `%LOCALAPPDATA%\CodeSovereign\a15-evidence\build1-app-debug.apk`.

Build 2 has not been run. Nothing is claimed about reproducibility until two APKs are compared.

## Build 2 held back: the toolchain fingerprint differs from Build 1's

Before launching Build 2 the pre-launch values were compared with Build 1's (`evidence/a15-prelaunch-build2.json` vs `a15-prelaunch-build1.json`). **Same:** project file list hash (16 files, `b53a0a72...`), offline cache fingerprint (`b635e1c7...`, 886 files), signing fixture (id, keystore hash, certificate hash), build configuration and the toolchain version matrix. **Different:** the host's whole-toolchain-folder fingerprint recorded in the ledger. Build 1's start entry has `d6ae5a24...:32410` (32,410 entries); the same function now gives `7e96e823...:38352` (38,352 entries), stable over repeated reads. By mtime nothing under the toolchain folder was modified after Build 1 started, so the cause is not identified. Earlier runs recorded 32,409 to 32,411 entries (A14), so the change is new. The fingerprint covers the whole folder, including the emulator state (`avd`, `android-user`) and the host's own `gradle-home`, which the VM can see read-only but whose Gradle state it does not use (the VM uses its own `C:\work\gradle-home`). Per the run condition "stop if anything has changed", Build 2 was **not launched**; the question of how to treat this is with the user.

## Toolchain fingerprint investigation (read-only; nothing was launched, modified or deleted)

**Finding: the difference came from where the fingerprint was computed, not from a change to the toolchain folder.** The same function (`fingerprint()` in `sandbox.js`), the same code and folder, on the same machine and user, gives two different answers depending on which process context runs it:

| context | whole-folder fingerprint |
|---|---|
| PowerShell terminal tab (the context that ran Build 1 and the A14 live runs) | `d6ae5a24f7747f208ba834957472ae2ac13081bb5b33e1f66e7ff86137d9f822:32410` = **exactly Build 1's ledger value** |
| my Bash tool (used for the pre-launch comparison that raised the alarm) | `7e96e823ae11c44fc27d935ec1998171e60a6f7477236266bdb6ec06273b2bba:38352` |

Evidence (full entry lists dumped in both contexts, 0 read errors in either, no links or junctions found):
* Names: **0 entries only in PowerShell, 5,942 only in Bash**. So the difference is all additions, none removed.
* All 5,942 are under `gradle-home` (the host's own Gradle state): `caches/8.13` 4,809, `caches/modules-2` 1,054, `caches/build-cache-1` 16, `daemon/8.13` 14, `notifications` 3, `kotlin-profile` 2 (and the like). `gradle-home` has 22,165 entries in Bash vs 16,223 in PowerShell. Entry counts for `jdk-17` (579), `gradle-8.13` (318), `sdk` (15,234), `avd` (33), `android-user` (8) and `_downloads` (6) are **identical** in both contexts.
* Per-component fingerprints (which include modification times) are equal in both contexts for `avd`, `_downloads`, `sdk/emulator` and `sdk/system-images`, and differ for `jdk-17`, `gradle-8.13`, `sdk` (and its `platforms`, `build-tools`, `cmdline-tools`, `platform-tools`, `licenses`). For the 32,410 entries present in both: 31,820 have a different modification time, with the Bash view systematically earlier than PowerShell by about 22,734,030 ms (6 h 19 min, not a whole-hour time-zone shift); 347 have a different directory/file size value (mostly directories). Names, types and file sizes of files otherwise agree.
* Nothing in the folder was created or modified after Build 1 started (birth and modification times, Bash view); the large groups (`gradle-home/caches/8.13` 17,626; `sdk/platforms/android-36` 14,198) were created 14-15 Nov 2026.
* Host-side `android-user/debug.keystore` exists (made by host-side local builds / the emulator step). It lives in the toolchain folder on the host, is not the Sandbox's key and is not used by the Sandbox build; it is one reason the whole-folder fingerprint moves by a few entries between host-side activity (A14 values were 32,409 to 32,411).

**What I cannot explain:** why the Bash tool's view of the same folder has different modification times and 5,942 extra Gradle-cache entries. I did not find a link, junction or enumeration-order cause (the lists are sorted; no read errors). The Bash tool probably runs under a different file-system view; I did not confirm that. Because the PowerShell context matches Build 1 to the last digit, and the run itself computes its fingerprints in the context that launches the VM, I treat the PowerShell value as the relevant one, not the Bash one.

**Build-relevant parts.** JDK, the Gradle distribution and the SDK have the same entry counts in both contexts; their per-component fingerprints differ only through modification times in the Bash view. I have no content-level (file hash) comparison with Build 1, only the metadata fingerprint, so "no build-relevant file changed" rests on the PowerShell whole-folder fingerprint matching Build 1 exactly, not on a content hash.

**Proposal (not applied; needs the user's decision).** Keep the whole-folder fingerprint as extra evidence, and add a separate build-input fingerprint over the files the build actually reads: the JDK, the Gradle distribution and the SDK packages (`platforms`, `build-tools`, `platform-tools`, `cmdline-tools`), excluding the host's `gradle-home`, `avd`, `android-user`, `_downloads`, `_staging` and the emulator. Compute it from file content hashes, not modification times, in the process that launches the VM. Record it in the ledger. Do not change the Build 1 baseline.

Build 2 has not been run; the Build 1 baseline is unchanged. Pre-launch values for Build 2 must be compared in the PowerShell context. As of this investigation the PowerShell value equals Build 1's.

## Build 2 of 2 and the comparison: byte-identical (under these exact conditions)

**Pre-launch checks (PowerShell context, `scripts/android/sandbox/a15-fingerprints.js pre`, all passed before any Sandbox started):** whole-toolchain fingerprint `d6ae5a24f7747f208ba834957472ae2ac13081bb5b33e1f66e7ff86137d9f822:32410` = Build 1's; project file list hash `b53a0a72...`, offline cache `b635e1c7...c9415` (886 files), signing fixture (id, keystore hash, certificate `6d01f265...a0321`), build configuration and tool-version matrix all equal Build 1's record. New content fingerprints (SHA-256 over sorted `path|D` / `path|F|size|sha256(bytes)` lines, links not followed, no exclusions inside the folders): `jdk-17` `c45a6382...` (579 entries, 318,034,993 bytes), `gradle-8.13` `8d743fac...` (318), `sdk/platform-tools` `1e0a4871...` (15), `sdk/platforms/android-36` `ece39549...` (14,198), `sdk/build-tools/35.0.0` `13f409f0...` (197), `sdk/cmdline-tools` `25cc3d21...` (330). Full values in `evidence/a15-prelaunch-build2-powershell.json`. There is no Build 1 content fingerprint (it did not exist then), so these are a new baseline checked before and after Build 2 only.

**Build 2** (`scripts/android/sandbox/a15-build2.ps1`, run `sbx_d5a78ea12033`, ledger entries 26-27, user-authorized in chat, CLI path with no native dialog): passed; networking off; dependencies 61 in 178 s, build 204 s, 2 unit tests in 106 s, APK inspection passed; the 8 VM controls passed (including no DNS, no TCP to the internet, no TCP 135, a refused write to the read-only cache); host checks all true (toolchain, canary, read-only input, plain output folder, offline cache unchanged); ledger valid over 28 entries. **Post-run recheck: all content fingerprints, the whole-folder fingerprint, project, cache and fixture unchanged** (`evidence/a15-postlaunch-build2-powershell.json`). Evidence: `evidence/a15-repro-build2.json`. APK copies are kept outside the lab at `%LOCALAPPDATA%\CodeSovereign\a15-evidence\build1-app-debug.apk` and `build2-app-debug.apk`.

**Comparison of the two complete APK files:**

| | Build 1 | Build 2 |
|---|---|---|
| size (bytes) | 5,766,141 | 5,766,141 |
| SHA-256 | `2f0215bff686cddb076268ff9594fc22fcd4e9e5cad16c7ed771f6f611f46182` | identical |
| signer certificate | `6d01f265...` (the fixture) | identical |
| Signing Block SHA-256 | `4f49f80a6b66061798c7646361d9aeabaef8f452747a9d31d4780e5a164bbfa6` | identical |
| v2 content digest | `47fcdbeb...5dedd` | identical |

Byte-for-byte: 0 differing bytes (`Buffer.equals` true). ZIP: 882 entries each, names, order, timestamps, CRCs, sizes, compression, attributes and extra fields identical, all decompressed contents identical. Ledger start entries for the two runs agree on the offline cache, driver hash, project record, toolchain record, signing fixture, toolchain fingerprint and input-tree hash; Build 2's finish entry records the same signer, Signing Block hash and content digest as the file. The Build 1 evidence was not altered.

**Result:** with the fixed public debug key, two offline Windows Sandbox builds of the same project, from the same cache, toolchain, driver and inputs, on this machine, produced **byte-identical debug APKs** (reproducible debug APK under the tested A15 configuration). This closes the A14 observation: the changing debug certificate was the only source of difference in that pair.

**What this does not show:** reproducibility on another machine, Windows version, toolchain or Gradle version, at another time or with a different cache; reproducibility of release or production-signed builds (the fixture is a public test key and proves nothing about who built the APK); that the build is correct or the app behaves correctly; independent verification of the network restriction (the VM's own probe plus Windows configuration only); any security review. Only two builds were made (one pair). The unresolved PowerShell/Bash file-system-view discrepancy documented above remains unexplained; the comparison used PowerShell-context values, the same context as Build 1. Run with `-ExecutionPolicy Bypass` for that one PowerShell process only (no Windows setting was changed). The release gate stays BLOCKED; no further build is authorized.

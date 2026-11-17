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

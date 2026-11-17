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

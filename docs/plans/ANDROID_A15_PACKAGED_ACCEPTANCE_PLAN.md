# Android A15: plan for a packaged-app reproducibility acceptance run

Status: **a plan only. Nothing in it has been run or authorized.** No Sandbox, emulator or build is started by writing this document. Each live step below needs the user's explicit go-ahead, and every approval dialog is the user's own. Results will be labelled Not "verified". The production release gate stays BLOCKED.

## Where things stand

* A15 showed two byte-identical debug APKs from the **CLI path** (`scripts/android/sandbox/offline-live.js --repro`, no native dialog, the user's chat authorization standing in). Evidence: `docs/plans/evidence/a15-repro-build{1,2}.json`, checkpoint `da171e2`.
* The packaged app has **no way to start the reproducibility mode**: `repro` exists only in `sandbox.js` (`run({repro:true})`). `session.js`, `session-ipc.js`, `preload.js` and the card do not offer or approve it. So a packaged-app reproducibility run is **not possible yet**, and this plan starts with the missing code.
* Provenance (commit after `da171e2`): the ledger now records which process started a run (`cli-node`, `electron-dev`, `packaged-electron`, with executable and archive SHA-256). That is what lets a packaged run be told apart from a CLI run in the evidence.

## Part 1: code to add first (no VM; tests only; separate small commits)

1. **Operation-bound approval.** In `session.js` add an option `repro` to the Sandbox start request and a native approval dialog that names, in plain words: the project, "no network" or "network on", the offline cache fingerprint (short), that the APK will be signed with a **public** test key (the key id and certificate hash) which proves nothing about who built it and must never be used for release, that only the debug variant is built, and that no emulator step is included. A different text from the normal Sandbox dialogs, so one approval cannot be mistaken for another. Fail closed: only `{granted:true}` counts; a denial starts nothing.
2. **IPC and bridge.** `session-ipc.js`: add the field to the `start` request schema (boolean, rejected if other types); `preload.js` pass-through; no new channel. The response guard must still reject path-like keys; new status fields use names the guard accepts (the A13 lesson), and a test sends every new status shape through the real handler.
3. **Card.** A distinct, opt-in button in the Sandbox group, labelled as a reproducibility experiment with a public test key; the result label shows "reproducibility mode, public test key" and the signer hash. Normal buttons unchanged.
4. **Host rules kept.** The mode stays refused for a release variant, for projects that define their own signing, and for a changed or expired fixture (already tested). Nothing in the renderer chooses the fixture path.
5. **Tests (deterministic, no VM):** dialog text content and that denial/other answers start nothing; the request reaching `sandbox.run` with `repro:true` only after a grant; IPC rejection of bad types; the card button states; status shapes through the real guard; mutation check on the grant gate.
6. Full regression suite, then rebuild the unpacked app (`npm run dist:dir`) and check the archive contents (the fixture folder is in `electron/**`).

## Part 2: live acceptance (each step needs a separate go-ahead; do not chain)

Pre-conditions, all checked in the **PowerShell terminal context** (the same one that ran Build 1), and any difference stops the run with no Sandbox started:
* whole-toolchain fingerprint (`d6ae5a24...:32410` today, or a freshly recorded value if the folder legitimately changed and the user accepts a new baseline), content fingerprints of the JDK, Gradle and the SDK packages (`scripts/android/sandbox/a15-fingerprints.js pre`), project `a5-project` file list hash, offline cache fingerprint (886 files), fixture certificate hash.
* The packaged exe is `release\win-unpacked\CodeSovereign.exe` rebuilt from the commit under test; its SHA-256 and the `app.asar` SHA-256 are noted before launch; the development app and its processes are stopped (only those).

Steps:
1. **Packaged build A.** The user clicks the reproducibility button, reads the dialog and approves it. Expected: pass; ledger start entry `provenance.kind = packaged-electron`, executable and archive hashes equal the noted ones, `buildConfig.reproducibilityMode = true`, `networking = Disable`.
2. **Packaged build B**, same project and inputs, separately approved.
3. **Compare** A and B byte for byte (SHA-256, size, signer, Signing Block hash, content digest, ZIP entries), and also against the CLI builds' APK (`2f0215bf...6182`). A match with the CLI result would show the packaged and CLI paths agree; a difference is investigated, not smoothed over (the first suspects: different driver or project snapshot bytes, line endings, a different build tool environment).
4. **Post checks:** the content fingerprints and whole-folder fingerprint unchanged after each run; host-observed checks all true; the ledger chain valid; no unexpected files in the output folder.
5. **Emulator hand-off (optional, separate approval):** install the APK from build B with the second dialog naming the exact APK hash and size and stating the emulator is not network-restricted. It is a smoke check, not a test of behaviour.

Evidence to keep (outside the repo or in `docs/plans/evidence/`, never overwriting earlier files): the card screenshots as sent by the user, the ledger entries, both APKs, the pre/post fingerprint files, the exe and archive hashes.

## What a pass would and would not mean

A pass would mean the packaged app reproduces the CLI result on this machine under this configuration, with explicit approvals. It would not show reproducibility on other machines, tool versions or at other times; it would not cover release or production signing; it would not independently confirm the network restriction (the VM's own probe plus Windows configuration only); it would not replace the independent security review; and the unexplained PowerShell-versus-Bash file-system-view difference stays an open finding. The release gate would remain BLOCKED.

## Stop conditions

Any pre-condition difference; any dialog the user does not recognise or declines; a ledger chain that fails to verify; a host-observed check that is false; an APK whose signer is not the fixture; a missing or changed fixture; anything that would need a change to a Windows security setting. On any of these: stop, report, and ask.

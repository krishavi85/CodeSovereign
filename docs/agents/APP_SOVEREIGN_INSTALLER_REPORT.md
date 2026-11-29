# Packaged-app and installer testing for the Sovereign agents

Baseline `75a4e63`. Branch `feat/app-sovereign-agents`, local only. Nothing pushed or merged; PR #17 and the native coding agent untouched; **no installer was run on this computer** (see "Not done"); no Windows account, ACL, firewall or policy changed. **The production release gate stays BLOCKED.**

## What was built and tested

`electron-builder` produced, locally and unsigned: the unpacked app (`release/win-unpacked`), the NSIS installer `CodeSovereign-0.1.0-alpha.5-x64.exe` (118,747,321 bytes) and the portable `CodeSovereign-0.1.0-alpha.5-portable.exe` (118,517,327 bytes). `release/` is git-ignored; the artifacts are not committed.

SHA-256 of the artifacts as built:
- x64 installer `7f0d2974e7a38a9da4158b3e6908391e0ce319c915ad25e2393a7051ffcc3a5a`
- portable `bf853af914be5b8e05e96e4a7bbd427f82ee644afbabb7d1f59ea759e3a52d13`

Fuses read from the packaged executable (`@electron/fuses read`): **RunAsNode Disabled, EnableNodeOptionsEnvironmentVariable Disabled, EnableNodeCliInspectArguments Disabled, EnableEmbeddedAsarIntegrityValidation Enabled, OnlyLoadAppFromAsar Enabled**. The Sovereign agents run under these settings, launched through Electron `utilityProcess`.

## Demonstrated (the acceptance harness, `electron . --acceptance-sovereign`, run **inside the packaged executables**, real Ollama `qwen2.5:7b-instruct`)

| Run | Result | Evidence |
|---|---|---|
| Unpacked packaged app (`win-unpacked\CodeSovereign.exe`) | **39/39** | `docs/evidence/app/packaged-acceptance.json` |
| Portable executable (`...-portable.exe`, the actual distributable form) | **39/39** | `docs/evidence/app/portable-acceptance.json` |
| Unpacked packaged app with **Node.js removed from PATH** | **24/24** (reduced scenario) | `docs/evidence/app/packaged-acceptance-no-node.json` |

The 39 steps are the same as the source run: both agents start together through `utilityProcess`, a real answer from the real model, Stop generating, chat restore after a stop and start, the approval panel as its own process in the isolated window (no bridge, no `require`, no `process`, navigation and `window.open` blocked), file access off by default, a refused broad folder, the confirmation dialog, a request that waits as a pending approval, the approval window opening by itself with the countdown, **byte-for-byte file content after approval**, verified receipt, deny, duplicate name, outside-folder requests, cancel while an approval waits, disable, and restart.

**Without Node.js** the app starts and runs both agents and the approval window normally; enabling file access is refused with: "File access needs Node.js 22 or newer installed on this computer (the file broker runs under Node's permission model). Install Node.js, then try again.", nothing is changed, and the agent keeps running without write tools.

## Defects found by packaging and fixed

1. **The approval panel launcher was left out of the build** (`agents/approval-panel.js` is outside the three agent folders). The packaged app reported "The approval panel is not part of this build". Added to `build.files`.
2. **The file broker cannot run from inside `app.asar`**: it is started under a real Node.js, which cannot read the virtual asar. The agents are now unpacked (`asarUnpack: agents/**/*`) and the app launches them from `app.asar.unpacked` (`electron/main.js`). With this the broker ran from the packaged app (the file-write steps passed).
3. The acceptance harness wrote its evidence inside the read-only asar; it now honours `CS_SOV_EVIDENCE`.
4. The NSIS-config check `scripts/verify-installer.js` needs `release/latest.yml`, which this local build does not produce (it needs a publish configuration); that script's static checks were **not** run. Hashes are recorded above instead.

## Not done, and limits

- **The NSIS installer was built but not run.** Installing changes this computer (files under the profile or Program Files, an uninstall entry, shortcuts); that needs the owner's go-ahead. `npm run installer:lifecycle` exists for the install, run, upgrade and uninstall steps; it was not executed. Whether the installed (not portable or unpacked) copy behaves the same is therefore unproven, though it contains the same files.
- The builds are **unsigned** (`Get-AuthenticodeSignature` reports NotSigned): Windows SmartScreen will warn. No signing certificate was used or created.
- The default Electron icon is used (the build says so).
- **File access still requires Node.js 22+ on the computer**: a limitation, not a defect. Removing it would need shipping a Node runtime or running the broker another way (a design change that has not been made).
- A person has not driven the packaged build with their own clicks; the native dialogs are answered by the harness, as before.
- Everything is application level; the agents, broker, panel and keys run as the signed-in Windows user. No OS isolation is claimed.

## Verification of the source tree

Full suite after these changes: **5213 passed, 0 failed** (`docs/evidence/app/full-suite-installer.txt`, second run).

**An intermittent failure was seen and is not explained.** The first full run after these changes ended 5199 passed, 1 failed: `sovereign-manager.test.js` threw "SovereignMind did not become ready (last state: stopped)" in the step that restarts the agent right after its process was killed outright (an earlier version of this report line wrongly quoted that failure as the result; it was committed before the suite finished and is corrected here). The same test then failed once in three isolated reruns and passed in the next six. A separate loop of 12 kill-and-restart cycles, and four such loops in parallel (48 restarts), all succeeded (about 200 ms each). So it is rare, depends on something in the longer test (earlier chats and cancelled runs in the same agent folder), and the cause was **not found**. To make the next occurrence explain itself, the manager's "did not become ready" error now includes the agent's last log line (with the agent folder path replaced). Treat the restart-after-hard-kill path as **possibly flaky** until that line is seen.

## Addendum: install, upgrade and uninstall run by the user (2026-11-09)

The user ran `scripts/installer-lifecycle.js` on their own computer, with the alpha.5 installer as the old build and an alpha.6 build of the same code (version override only, built into a temp folder) as the new one. Per-user, silent, into a scratch folder under `%TEMP%`, no elevation.

- First run: **12/14**. Both failures were the harness's own precondition: the alpha.6 installer had not been built yet (the command used `npx`, which PowerShell's script policy blocked), so "new installer exited 0" (status null) and "version moved forward" failed while everything else passed.
- Second run, with the alpha.6 installer present: **14/14**. Clean install of alpha.5 and the installed build booting (0 renderer errors, credential round-trip OK); upgrade in place to alpha.6 (version moved, user data marker and a user project with project memory untouched, upgraded build boots); uninstall (exit 0, application files removed, **no uninstall registry entry left behind**, user data marker and project not deleted).

Read-only checks afterwards showed the scratch app folder, the marker file and the Start Menu shortcut gone and no CodeSovereign process running. The script deliberately leaves its scratch project folder; an empty `C:\cs-install-test` folder from an interrupted manual install attempt was left for the user to delete.

This is the first proof that the **NSIS installer** installs, upgrades and uninstalls cleanly on a real machine. It does **not** show that the Sovereign agents work from an *installed* copy (the 39/39 acceptance was run in the unpacked and portable executables); that check is still pending. The builds remain unsigned (SmartScreen will warn).

## Addendum: the Sovereign acceptance inside an installed copy, run by the user (2026-11-09)

The user installed the NSIS installer (`CodeSovereign-0.1.0-alpha.5-x64.exe`, per user, silent) into a scratch folder under `%TEMP%`, ran `CodeSovereign.exe --acceptance-sovereign` from that installed copy (throwaway data folder, the user's real Ollama with `qwen2.5:7b-instruct`), and uninstalled. The output was pasted back:

- **39/39 steps passed**, app exit code 0 (`docs/evidence/app/installed-acceptance.json`): both agents through `utilityProcess` from the installed files, a real model answer (41 s on that run), Stop generating, restore after restart, the approval panel in its isolated window (no bridge, navigation and `window.open` blocked), file access off by default, a refused broad folder, the byte-for-byte approved write, deny, duplicate, outside-folder, cancel, disable, restart, and Claw alongside Mind.
- The uninstall ran and the install folder was removed (`Install folder removed: True`).

This closes the gap named earlier: the installer is now proven to install, upgrade (14/14) and uninstall on a real machine, **and** the Sovereign workflow is proven to run from an installed copy. Still true: the native dialogs were answered by the harness; the builds are unsigned; file access needs Node.js 22+ on the computer; and the intermittent restart-after-kill test failure is unexplained.

## Addendum: rebuild after the usability audit (2026-11-10)

The installer and portable executables were rebuilt from the committed code including the usability fixes (`f214e8a`). New SHA-256 (these replace the hashes above):
- x64 installer `bdc3b72754795508afafc6660dcc06161538fc5cd66536a4b9b0134ca5b6e296` (118,752,430 bytes)
- portable `43ca5c0008e19a85a558f8ba202e990f17987934b7f341014d920a541f41d2b4` (118,522,429 bytes)

The packaged `app.asar` was checked for the new code (status poll, "Stop agent", keyboard-reachable chat list, "Set up approvals…", elapsed-time text, plain-words errors, hidden model chip). The acceptance run inside the **rebuilt portable executable passed 39/39** (`docs/evidence/app/portable-acceptance-rebuilt.json`, run without installing). The rebuilt **installer** has not yet been installed and run on the user's computer; the earlier 14/14 lifecycle and 39/39 installed-copy results were for the previous build.

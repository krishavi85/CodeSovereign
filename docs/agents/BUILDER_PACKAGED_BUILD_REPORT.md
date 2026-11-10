# Packaged build with the builder integration (S1 to S4)

Date: 2026-11-10. Built locally with `npm run dist:win` (electron-builder 26.15.3, Electron 43.6.0, Windows x64). Nothing was installed, signed or published, and no installer was run.

## What was built

| Artifact | Bytes | SHA-256 |
|---|---|---|
| `release/CodeSovereign-0.1.0-alpha.5-x64.exe` (NSIS installer) | 118,790,192 | `1f940226a7a9b8e289da3dbf64cc531a2110df7eac8ded92204d3cfcd97db130` |
| `release/CodeSovereign-0.1.0-alpha.5-portable.exe` | 118,560,199 | `6eb272742d1f3535266bff55be34378398becd94e8e7a584e496e5eb56fbc8d6` |
| `release/win-unpacked/` | n/a | the unpacked app used for the runs below |

`release/` is git-ignored; the artifacts are not committed. The version string is still `0.1.0-alpha.5` (I did not bump it), so these files replace the 2026-11-09 build of the same name. Both executables are **NotSigned** (`Get-AuthenticodeSignature`), although electron-builder logs "signing with signtool.exe" lines; Windows SmartScreen will warn.

## Checked

- **New code is inside the package.** `app.asar` lists `dist/app.builder.js`, `dist/builder-plan.js`, `dist/builder-memory.js` and `electron/lib/builder-bridge.js`; `dist/app.builder.js` extracted from the asar is byte-identical to the source file. The agents (including the changed SovereignMind and SovereignClaw routes) are in `app.asar.unpacked/agents`.
- **Fuses** read from the packaged exe: RunAsNode, EnableNodeOptionsEnvironmentVariable and EnableNodeCliInspectArguments **Disabled**; EnableEmbeddedAsarIntegrityValidation and OnlyLoadAppFromAsar **Enabled**. (GrantFileProtocolExtraPrivileges is Enabled, as electron-builder leaves it; that is unchanged from before.)
- **Acceptance inside the packaged app** (`win-unpacked/CodeSovereign.exe`, throwaway user-data folder, real Ollama `qwen2.5:7b-instruct`, native dialogs answered by the harness):
  - `--acceptance-sovereign`: **65/65** (`docs/evidence/app/packaged-s1s4-sovereign-acceptance.json`).
  - `--acceptance-builder-ws`: **39/39** (`docs/evidence/app/packaged-builder-ws-acceptance.json`): real workspace, a plan proposed and run, three notes offered and approved/rejected/deleted through the app, SovereignClaw reminder to request to click to re-verify to event back.

## Not checked

- `npm run installer:verify` fails with "latest.yml not found": this build uses `--publish never`, which does not write `latest.yml`. I did not change the build config for that.
- The **NSIS installer and the portable exe were built but not run** in this session. The 2026-11-09 installer lifecycle result (install, upgrade, uninstall) belongs to the earlier build; it was not repeated for this one.
- No person has driven the packaged build with their own clicks. The harness answers the native dialogs.
- Packaged run on one machine (Windows 11, this account). Not signed; not tested on a clean machine or with Node.js removed from PATH.
- To make the evidence readable from inside the asar, `acceptance-builder-ws.js` now honours `CS_BWS_EVIDENCE` (like the sovereign harness's `CS_SOV_EVIDENCE`).

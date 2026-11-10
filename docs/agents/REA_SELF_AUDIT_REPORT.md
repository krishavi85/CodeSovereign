# REA self-audit of the packaged app (2026-11-10)

Tool: REA `analyze_javascript_application` on `release/win-unpacked/resources/app.asar` (sha256 `ce84f6b4c7d97c58856dcc6fde0d42b3617a9495488a159f06241f9df49a5939`). A whole-archive scan timed out at 240 s, so the pass was limited to five files: `package.json`, `electron/main.js`, `electron/preload.js`, `electron/lib/builder-bridge.js`, `electron/lib/sovereign-manager.js` (1,555 of 5,821 inventory items examined; 1,632 files out of scope; the graph is partial and says so). Only our own app was analysed.

## What REA reported (static, partial)

- 2 browser windows, 11 explicit web preferences, 1 preload, 1 context-bridge API with 138 exposed members.
- 350 IPC operations, 119 literal channels, 114 main-process handlers, 225 renderer transmissions, **224 paired, 0 ambiguous, 0 unpaired**; 2 dynamic channel expressions left unresolved.
- 1 utility process whose entrypoint was not resolved statically.
- **`sender_validation_observations: 0`.**

## Correction to an earlier statement

I first read the last line as "no handler checks which window sent the message". **That was wrong.** The check exists: `electron/lib/ipc-guard.js` (added in the earlier REA audit, commit `005dff9`) wraps `ipcMain.handle` and `ipcMain.on` once, at the top of `registerIpc()`, and refuses any sender that is not the top-level frame of `dist/index.html`. REA counts sender validation per handler, so a wrapper reads as zero. The 114 handlers REA counted are exactly the 114 registrations `main.js` makes after the guard is installed.

## What I added so the claim is checked rather than assumed

- **Static test** (`test/ipc-guard.test.js`, now 18 checks): the guard is installed before every registration; all 114 registrations come after it; no bypassing registration style (`once`, `handleOnce`, `addListener`, `prepend*`) is used anywhere in `electron/`; no other file registers handlers; webviews are off, the window is sandboxed with context isolation, and sub-frames do not get the preload.
- **Live test** (`acceptance:sovereign`, now 67 steps, 67/67): a second window with the same preload showing a `data:` page is refused on all six probed channels (app info, recents, builder flags, audit, notes, sovereign status) with "IPC refused ... available to the application window only", while the same call answers the real application page. Ran from source.
- Full suite after this change: **5522 passed, 0 failed**.

## Still open (not fixed here)

- The 2 dynamic IPC channel expressions were not traced.
- `GrantFileProtocolExtraPrivileges` is Enabled in the packaged fuses (electron-builder's default); the app loads from `file://`, and I have not tested turning it off.
- The guard identifies the sender by the frame URL (the path of `dist/index.html`); it is not bound to one specific window object. A second window loading the same file would be trusted. No such window exists in the product code.
- The live probe ran from source, not from a rebuilt packaged app (the packaged asar contains the earlier harness).
- REA's sender-validation count will keep reading 0 for this design; it is a detector limit, not a finding about the app.

# SovereignMind write-folder settings (File Access) and approval acceptance

Baseline `0893af7` (the parent of this work also holds `93f2161`). Branch `feat/app-sovereign-agents`, local only. Nothing pushed or merged into a release branch; PR #17 and the native coding agent untouched; no Windows account, ACL, firewall or policy changed. **The production release gate stays BLOCKED** until independent security review and OS-isolation acceptance are done. Everything here is application-level control: the agent, file broker, approval panel and presenter key all run as the signed-in Windows user. No OS isolation is claimed.

## What was built

| Requirement | Implementation |
|---|---|
| 1 File Access section | Settings, Agents, "Sovereign agents (experimental)", under the SovereignMind row (`dist/app.sovereign.js`); a "Files: <folder>" chip in the chat header when on |
| 2 Off by default | `fileAccess()` reads Off with no folder; the agent has no write tools until enabled |
| 3 Native folder picker | `dialog.showOpenDialog` in the **main process**. The page cannot pass a path: `chooseFolder(name)` and `enableFileAccess(name)` carry only the agent name; the main process holds the chosen folder |
| 4 Show folder, permissions, mode | the On state lists the folder, what the agent can and cannot do, that every file needs approval, and "application-level controls… not OS-level isolation" |
| 5 Explicit confirmation | a second native dialog in the main process before anything is written to the agent's config |
| 6 Target ids inside the folder | existing `targetMode: 'ids'`: the model names application-issued ids (T1…) taken from files the **user** named, all inside the folder; a raw path argument is refused |
| 7 Preserve existing content | the overwrite tool is never enabled (no `allowOverwrite`); a duplicate name is refused before any approval. The UI says existing files are never replaced. A separately approved overwrite mode is **not offered** |
| 8 Operation-bound approvals | the existing panel, unchanged, in its own process and isolated window; enabling requires approvals to be set up first |
| 9 Receipts apart from model text | the blue receipts panel (ledger), plus the teal runtime-notes box |
| 10 Disable File Access | removes the grants from the policy (not just a flag), restarts the agent so every pending approval is dropped, and verifies the agent has no write tools |

Folder validation (`validateFolder`) refuses: a drive root, the Windows, Program Files and ProgramData trees, the user profile and Users folder, AppData, Desktop, Documents and Downloads themselves, any folder that **contains** one of those, the application or its agent data (either direction), network paths, relative paths, missing folders and files. The agent checks the workspace again at start (its own `checkWorkspace`).

Re-validation at execution time: the agent re-resolves every target against the workspace on each write, the broker re-checks, the policy grant is bound to the folder, and each approval is bound to the exact operation. On every Start the app re-validates the saved folder; if it is gone or changed, file access is switched off with a visible notice (it does not turn itself back on if the folder returns).

## Defect found by the real run and fixed

The file broker is started as a child of `process.execPath`. Inside the app that is Electron, not Node, so **file writing could not have worked in the real app** (the first write ended with no approval). Found only by the real Electron acceptance. Fix: the app finds a real Node.js 22+ on the computer, passes it to the broker, and **refuses to enable file access with a clear message if none exists** (no fallback to direct writes). The agent also gained `GET /v1/files/status`, and the app now reports file access as available only when the write tools exist **and** the broker is running and confined. Consequence: **a user without Node.js installed cannot use file access** (to be addressed in installer work).

## Demonstrated in the real application (Electron, real agent, real broker, real panel window)

`electron . --acceptance-sovereign` (**37/37**, `docs/evidence/app/electron-acceptance.json`). Native dialogs were answered by the harness (the one thing it cannot click); the approval **was clicked in the real isolated window**. With a scripted model for exact tool calls:
- file access off by default; the native picker refused the user profile with reasons; a dedicated folder was accepted; declining the confirmation left it off; confirming enabled it with the running agent reporting the tools;
- a pending approval appeared and nothing was on disk; the window showed the file name and exact content; clicking "Approve this exact request" accepted it; **the file on disk was byte-for-byte the approved content** (62 bytes: UTF-8, newline, quotes, angle brackets); the receipt read verified with no runtime note;
- deny: nothing written, and the model's false "created" claim raised a typed runtime note; duplicate name: bytes unchanged, no approval asked; outside-workspace requests (`../escape.txt`, a Windows path, a raw path argument): nothing written, no approval; cancel while an approval waited: run cancelled, no file;
- disable with an approval pending: access off, grants removed, no write tools, the waiting approval dropped, a later request blocked; stop and start: same folder and same create-only tools restored, and a write still waited for a fresh approval.

With the **real model** (`scripts/app-agents-live-write-check.js`, `qwen2.5:7b-instruct`, plain Node, `docs/evidence/app/live-write-check.json`): the model called the write tool, the panel showed the exact request, the (scripted) person approved, one file `notes.txt` existed with exactly `Hello from the live check.`, and the receipt read verified. This is one run of a small model; it will not always call the tool.

## Supported by automated tests only

`test/sovereign-fileaccess-e2e.test.js` (31, real agent and panel processes, scripted model): the same workflow plus a missing or broken Node refusing the enable and restoring the config, the 12 refused folder kinds, a custom authorization policy never being replaced, restart with a deleted folder switching access off with a notice and not returning on recreation, and nothing sensitive in what the page can read. `test/sovereign-ui.test.js` (UI states, escaping, no page-supplied folder, second confirmation present) and `test/sovereign-manager.test.js` (17 IPC channels).

## Not demonstrated

- A person clicking the native folder picker and confirmation dialogs (the harness answers them).
- The **application restart** itself: stop and start of the agent, and a fresh manager reading the saved config, were exercised; a full close and reopen of the Electron window was done earlier for chats but not scripted for file access.
- The packaged installer (no Node.js on the machine would mean file access cannot be enabled).
- A longer-running write test with a large content or many files through the real model; batch writes through the real model.

## Remaining limits

- Application-level controls only; same-user processes can read the agent's tokens, the presenter key and the config. The security mode is stated in the UI.
- The approval panel is the existing local prototype: it proves what is shown is what is bound, not that a human read it.
- The write folder is chosen by the person; a "dedicated folder" is advised, not enforced beyond the refusals above.
- `GET /v1/sessions/:id` (raw) and `text` stay legacy.

## Next priorities (from the brief)

1. Installer testing (build, install, run the acceptance against the packaged app, including the no-Node case).
2. A broader SovereignClaw / SovereignMind usability audit.
3. The Windows isolation rehearsal and independent security review remain the release blockers.

## Addendum: defects found in the user's first real run (2026-11-09) and fixed

The user's first real write request ended with "denied and timed out". The agent log showed the approval requested at 16:24:42 and declined at 16:26:42, exactly the 2-minute wait, with no decision. The app had made the waiting request too easy to miss, and further digging found a second defect:

1. **The approval window did not open by itself.** Now the first time a pending request is seen on the chat screen, the existing isolated approval window opens once per request; if it is already open it is brought forward (same panel, no new link). The page still has no approve or deny control.
2. **No visible deadline.** The "Waiting for your approval" banner now shows a live "Expires in m:ss" countdown. Found by the real run: the agent sends the expiry as an ISO date and the first version only read numbers; fixed and tested with ISO, epoch and expired values.
3. **The wait was only 2 minutes.** App-managed file access now waits 5 minutes (still bounded, single-use; an expired request is declined, never approved).
4. **Stop did not end a run that was waiting for approval until the approval timed out** (with the longer wait it ended as `failed: RUN_TIMEOUT`). `Runner.cancel` now declines the approvals that belong to the cancelled run at once, so Stop ends the run promptly with status `cancelled`. This touches `agents/shared/runner.js` (additive; SovereignClaw uses the same file). Tested: cancel while an approval waits returns in under 8 seconds, the approval is gone, and a late approval cannot make the file appear.

Verification: Electron acceptance now **39/39** (new steps: the approval window opened by itself with the banner and countdown shown; asking for it again keeps one window); sovereign file-access end to end 33 checks; UI 40 checks; full suite in `docs/evidence/app/full-suite-approval-visibility.txt`.

## Demonstrated by the user, in the real app (2026-11-09, 4:20 PM)

After the approval-visibility fixes, the user ran the workflow by hand in the real application (screenshots supplied by the user, not produced by a harness):
- the approval window **opened by itself** when the request arrived, over the chat which showed the "Waiting for your approval" banner, a "Review approvals 1" button and "Stop generating";
- the window showed the exact request: operation `file (write_workspace_file)`, target `file:C:/SovereignTest/notes.txt`, session and run ids, the expiry, the content hash, and the complete arguments (`content: "Hello from my first approved write."`, `target: "T1"`);
- the user pressed **Approve this exact request**; the chat then showed the model's reply and an **Execution receipts** panel with `write_workspace_file` **verified** and `C:/SovereignTest/notes.txt` **verified**;
- Windows Explorer showed one file `notes.txt` in `C:\SovereignTest` (09-Nov-26 4:20 PM) and Notepad showed exactly `Hello from my first approved write.` (35 characters, UTF-8), and the user's own `Get-Content` printed the same text.

This is the first end-to-end run of the approve, execute and receipt path by a person. What a person has **not** yet exercised: the deny, duplicate-name, outside-folder, disable and restart cases (covered by the Electron acceptance harness and automated tests), and the native folder-picker and confirmation dialogs were used for set-up in this run but not recorded here.

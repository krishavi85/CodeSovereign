# Sovereign agents in the desktop app: Settings and Mind chat

Branch `feat/app-sovereign-agents` (worktree `C:\RecoveredProjects\CodeSovereign-app-agents`), built from `fix/ui-polish` with `feat/mind-m3-16-windows-isolation` merged in. Local only. Nothing pushed; not merged into `fix/security-review`, `main` or any release branch; PR #17 untouched. **Experimental. The agents' release gate is still BLOCKED.**

## What was built (plan phases P1 to P4)

| Piece | Where | Behaviour |
|---|---|---|
| Agent code and packaging | `agents/` (merged), `package.json` `build.files` | the three agent folders are packaged; evaluation data and PowerShell provisioning scripts are excluded |
| Manager | `electron/lib/sovereign-manager.js` | status (stopped / running / unhealthy / not in this build), start, stop, session list, transcript, send. Agents are children of the app (Electron `utilityProcess`, so the packaged `runAsNode` fuse can stay off) and end with the app. The owner token is read from the agent's own folder at call time and used on loopback only |
| IPC and preload | `electron/main.js`, `electron/preload.js` | nine guarded `sovereign:*` channels (same trusted-frame guard as the rest). No token and no path is ever returned. The enable switch is stored in the app state and defaults to **off**; everything except status is refused while off |
| Settings card | `dist/app.sovereign.js` | "Sovereign agents (experimental)" in Settings, Agents: enable switch, one row per agent with status, Start/Stop, and a plain security note |
| Mind chat screen | same file, new rail button (shown only when enabled) | session list, composer, and answers where the model's words and the runtime's notes are **separate boxes** |

## Verified

- `test/sovereign-manager.test.js` (25 checks): the **real SovereignMind process** is started, queried, chatted with (mock model server) and stopped through the manager; refusal while the switch is off; no token or folder path in anything returned; notes not marked `source: runtime` and the legacy joined `text` never pass; stale `runtime.json` reads as stopped; a live process that does not answer reads as unhealthy; the nine IPC channels, the `utilityProcess` launch and the packaging patterns are checked in source.
- `test/sovereign-ui.test.js` (15 checks): the real renderer file in a stub DOM: model text and notes in different elements, a forged "verified" line stays in the model bubble and creates no notes box, HTML in model text or notes is escaped, states (off, stopped, running, model server unreachable, browser preview without the bridge).
- Browser preview, with a stateful mock of the bridge: enabling, Start, the new rail button, a chat turn whose model text contained HTML and a forged receipt while the runtime note said "NOT complete"; screenshots checked by hand.
- Electron `--smoke`: the app starts with the new main and preload code, 0 renderer errors.
- Full suite: **5123 passed, 0 failed** (`docs/evidence/app/full-suite-sovereign-agents.txt`).

## Not verified, and limits

- **The packaged installer was not built or run.** `utilityProcess.fork` of a script inside the asar is the intended production path and is **untested**; tests launch with plain Node. The preview used a mock of the bridge, so the real bridge to a real agent from inside Electron's window was not exercised end to end.
- The mock model server stands in for Ollama; no live model was used. With no Ollama the agents start but cannot answer; the UI shows "model server not reachable" when the agent reports it.
- Approvals (plan P5) are **not** implemented: any action that needs a privileged approval is not available from the app. File writing, Telegram, webhooks and the scheduler stay off. SovereignClaw has status and start/stop only (P6).
- Everything is application level. The agents run as the signed-in Windows user; other processes running as that user can read their token files. The UI says so. No OS isolation is claimed.
- Cancel is implemented in the manager and IPC but has no button, because a send blocks until the run ends and the run id is only known afterwards.
- The earlier duplicate fixes (home status line, Artifacts tab label) are in the parent branch `fix/ui-polish`.

## To try it
Run the app from `C:\RecoveredProjects\CodeSovereign-app-agents` (`npm start`), open Settings, Agents, turn on the experimental switch, press Start on SovereignMind, then use the new shield icon in the left rail. Ollama must be running with the configured model.

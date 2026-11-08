# Plan: bring SovereignMind and SovereignClaw into the CodeSovereign desktop app

Status: **plan only, nothing implemented.** Written on branch `fix/ui-polish` (from `fix/security-review`, `04f18d5`). Agent code is on `feat/mind-m3-16-windows-isolation` (`42affac`).

## 1. Where things stand (observed)

- The app branch has **no `agents/` directory**. The agents exist only on feature branches, as headless services: `node agents/<name>/bin.js` starts an authenticated HTTP API on loopback (Mind default port per `spec.defaultPort`, Claw `47601`, Claw gateway `47611`), writes `runtime.json` (pid, port) and creates `api-token`, `owner-token` and an approver secret in the agent's home folder.
- The app already integrates two local agents, **OpenClaw** and **Hermes Agent**, through one pattern: a main-process manager (`electron/lib/openclaw-manager.js`, 313 lines) driven by `ipcMain.handle('openclaw:*')`, exposed in `electron/preload.js` as `window.<api>.openclaw.*`, and shown as a row in Settings → Agents (catalog in `dist/engine.js`, `AGENTS`). The renderer never runs commands or holds secrets.
- The renderer's CSP `connect-src` allows only a few fixed localhost ports. Going through IPC (as OpenClaw does) avoids touching the CSP.
- The Sovereign agents speak their own API (`/v1/sessions`, `/v1/sessions/:id/messages`, approvals, receipts), **not** an OpenAI-compatible one. They cannot be added as another "provider"; they need an adapter and their own screens.

## 2. Principles (from the security work so far)

1. **Off by default, labelled experimental.** A setting "Enable experimental Sovereign agents" must be on before anything starts. The release gate for the agents is still BLOCKED.
2. **Tokens never reach the renderer.** The main process holds `api-token` and `owner-token` and exposes only narrow IPC calls. The approver secret stays out of the app in the first version (see decision D3).
3. **No claim of OS isolation.** The UI says plainly that the agents run as the signed-in Windows user. File-writing stays disabled unless the user turns it on; the dedicated-broker mode is not offered until the M3.16 isolation rehearsal has been done.
4. **Authoritative status is never rebuilt from text.** Answers are shown with the M3.16 contract: `answer.modelText` and `answer.runtimeNotes` in separate, labelled containers; `text` is not used.
5. **No merge into a release branch.** The work lives on its own branch that merges the agent branch; it does not touch `fix/security-review`, `main`, PR #17, or the native coding agent.

## 3. Work breakdown

| Phase | Deliverable | Notes / checks |
|---|---|---|
| P0 | Decisions D1 to D4 (section 5) | blocks P1 |
| P1 | Branch `feat/app-sovereign-agents` off `fix/ui-polish`; bring in `agents/`, their scripts and tests by **merging** `feat/mind-m3-16-windows-isolation` (not copying); packaging: add `agents/**` to `build.files` and `asarUnpack`; run them with Electron's own Node (`ELECTRON_RUN_AS_NODE=1`) so no system Node is required | package size check; full suite still green |
| P2 | `electron/lib/sovereign-manager.js`: `detect`, `start(name)`, `stop(name)`, `status(name)` (reads `runtime.json`, `/livez`, `/health`), log tail; spawn with the repo's `killtree` for clean stop; per-agent home under the app's data folder (`userData/agents/<name>`); IPC `sovereign:*` in `main.js`; `window.sovereign` in `preload.js` | unit tests with a fake agent process (start, crash, double start, stop, port busy, stale `runtime.json`); same IPC-guard rules as other handlers |
| P3 | Settings → Agents: two rows, **SovereignMind** and **SovereignClaw**, with the same chips as OpenClaw (Not installed / Stopped / Starting / Running / Unhealthy), Start / Stop, the model name, and the honest security note; an "Experimental" toggle; logs link | verified in the browser preview with a mock `window.sovereign`, and in the Electron smoke run |
| P4 | A **Sovereign** chat screen: session list, send, and answers rendered with `answer.modelText` and `answer.runtimeNotes` in separate containers (via `/v1/sessions/:id/transcript`); legacy `text` is never shown | forged-receipt cases reuse the M3.16 adoption tests plus a renderer test |
| P5 | Approvals: show pending approvals from Mind in the app and let the person approve or deny | **needs D3**; the safe route is the existing loopback approval panel opened from the app (one-time launch link), not the app holding the approver secret |
| P6 | Claw: status and start/stop only in the first release (Telegram and the gateway stay off until an administrator authorizes them); no Mind receipts introduced there | Claw has no claims layer, so nothing to render |
| P7 | Acceptance: Electron `--smoke`, browser preview screenshots of every new state, full suite, a written report with what is and is not verified | no live Telegram; no Windows provisioning |

## 4. What this does not do

- It does not make the agents safe against other processes running as the same Windows user (the W1 finding).
- It does not enable the file-write broker, Telegram, webhooks or the scheduler by default.
- It does not replace OpenClaw or Hermes, which keep their rows.
- It does not touch `agents/shared` or SovereignClaw's code.

## 5. Decisions needed from you

- **D1. Scope of the first release.** (a) Settings status and start/stop only (P1 to P3, smallest, shows both agents), (b) plus the Mind chat screen (P4), (c) everything through approvals (P5).
- **D2. Which agent first.** SovereignMind is recommended: it has the answer contract and the approval flow. Claw first would only show status.
- **D3. Approvals.** Open the existing loopback panel from the app (recommended; the secret stays out of the app), or build native approvals later.
- **D4. Where the work lands.** A new branch `feat/app-sovereign-agents` that merges the agent branch (recommended), kept out of `fix/security-review` and release branches until the isolation rehearsal and human review are done.

## 6. Risks

- The agents need a local model server (Ollama, default `127.0.0.1:11434`); without one they start but cannot answer. The row must say so instead of showing "Running" as success.
- Packaging the agents adds their size and puts security-sensitive code into the installer; that is why the toggle is off by default and the branch stays separate.
- Port clashes and stale `runtime.json` after a crash need explicit handling (P2 tests).
- A same-user process can read the agent's token files; the app cannot fix that, and the UI note must not imply otherwise.

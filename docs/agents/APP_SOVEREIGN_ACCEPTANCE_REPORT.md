# Sovereign agents in the app: application acceptance

Baseline `cfed077`. Branch `feat/app-sovereign-agents` (worktree `C:\RecoveredProjects\CodeSovereign-app-agents`). Local only: nothing pushed, nothing merged into a release branch, PR #17 and the native coding agent untouched, no Windows account, ACL, firewall or policy change. **The production release gate stays BLOCKED** (same-user credential boundary and Windows broker isolation unmeasured; no independent human security review).

## What was added since cfed077

| Item | Where |
|---|---|
| Stop generating: `send` uses the agent's streaming endpoint to learn the run id; `cancel(name, sessionId)` ends only that run, the agent keeps running; a "Stop generating" button replaces Send while a reply is produced | `electron/lib/sovereign-manager.js`, `dist/app.sovereign.js` |
| Chat persistence: the agent's own store keeps chats; the app reopens the last chat if it still exists (browser storage, in try/catch); a killed agent reads as stopped and restarts | manager, UI |
| In-app approvals: the **unchanged** approval panel runs as its own process, started by the manager; its one-time launch link goes only from the manager into an isolated Electron window (sandboxed, no preload, no node integration, non-persistent partition, new windows and leaving the origin denied, permissions denied). "Set up approvals" registers a presenter key only after a native confirmation dialog in the main process | `electron/main.js`, manager |
| Approvals in the chat view: a button with a pending count, a "Waiting for your approval" banner; the page has **no** approve/deny control, only a button that opens the separate window | UI |
| Receipts panel: a new Mind route `GET /v1/sessions/:id/receipts` returns only what the ledger recorded (tool, state, per-file outcome); shown in its own blue panel, apart from the model bubble and from the teal runtime-notes box | `agents/sovereignmind/index.js`, UI |
| Acceptance tooling | `scripts/app-agents-live-check.js`, `electron/acceptance-sovereign.js` (`npm run acceptance:sovereign`) |

## Demonstrated (real processes, real Ollama `qwen2.5:7b-instruct`)

**Inside the real Electron app** (`electron . --acceptance-sovereign`, 18/18, `docs/evidence/app/electron-acceptance.json`): throwaway data folder; real preload bridge and guarded IPC; both agents started through **Electron `utilityProcess`** (the path the packaged app uses); SovereignClaw and SovereignMind running together; a real question answered by the real model; **Stop generating cancelled a real long generation** and the agent kept running; stop, start and **the chat restored**; the approval panel started as its own process and opened in the isolated window, which had no desktop bridge, no `require`, no `process`, a consumed launch fragment, **blocked navigation to another origin**, **denied `window.open`**, and closing it ended the panel process; nothing returned over the bridge contained a token or a folder path.

**Under plain Node through the same manager** (`scripts/app-agents-live-check.js`, 16/16, `docs/evidence/app/live-check.json`): both agents started at the same time (different processes, ports, four distinct tokens, each refusing the other's); a real answer; a real cancel and a following answer in the same chat; independent sessions; **Claw's gateway** (client created by the owner, a gateway message answered by the real model, Mind's owner token refused with 401); stopping Claw left Mind running; restart restored 8 turns.

Note: the harness registered the approval presenter by writing the file directly, because it cannot click the native consent dialog. That dialog and the buttons in the visible UI were **not** exercised by a person in these runs (the first Mind chat in the app was done by the user earlier).

## Supported by automated tests only (scripted mock model, real agent and panel processes)

`test/sovereign-approvals-e2e.test.js` (23): a privileged write requested by the model waits as a pending approval; the panel shows both exact targets; a **wrong shown-text hash is refused** and nothing is written; a decision without the panel token is refused; a replay of the launch link is refused; with the correct binding the approval is accepted, both files exist with exactly the approved content, the **ledger shows both verified**, a fully verified batch produces **no** runtime note; a second decision on the same request is refused; a **denied** write followed by the model's "created successfully" claim gives a typed runtime note while the ledger shows no verified file; closing the panel ends its process.
`test/sovereign-manager.test.js` (36) and `test/sovereign-ui.test.js` (26): cancel, concurrency (a second message in a busy chat is refused), persistence after stop, start and a hard kill, stale runtime files, token and path filtering, wiring, and the markup and escaping of notes, receipts, banner and approvals button.
Browser preview with a mock bridge: layout of the four separate elements (model bubble, runtime notes, approval banner, receipts) checked by eye.

**Not demonstrated:** an authorized file write by the **real model** (a 7B model asked to use the batch write tool with target ids was not attempted; the e2e test scripts the tool call); a person clicking through the approval window with a real request; the packaged installer (no build was made, so `asar` paths and the `runAsNode`-off launch of a packaged script are untested beyond `utilityProcess` from source); file-writing, Telegram, webhooks and the scheduler (still off); Claw chat (status and start/stop only).

## Results

Targeted: sovereign manager 36, UI 26, approvals e2e 23 (all pass). Full repository suite: **5164 passed, 0 failed** (`docs/evidence/app/full-suite-acceptance.txt`).

## Defects found by the real run and fixed

1. The Electron launcher in `main.js` did not pipe the panel's output, so the launch link could not be read ("cannot be read in this environment"). Found only by the real Electron acceptance; fixed (`stdio: 'pipe'` when asked, `onData`).
2. The acceptance harness destroyed its windows before writing results, which quit the app first. Fixed (results first).

## Remaining limits

- Everything here is application level. The agents, the panel, the presenter key and the tokens run as the signed-in Windows user; another program running as that user can read them. The UI says so. No OS isolation is claimed.
- The approval panel is the existing local prototype: it proves the displayed request is the bound one, not that a human read it.
- `GET /v1/sessions/:id` (raw) and `text` remain legacy; the app uses `answer`, the transcript route and the receipts route.
- Cancel works while an answer streams; a model call stuck before its first token is cancelled when the run reaches its next check.
- Windows isolation rehearsal (M3.16 VM plan) has still not been run.

## Next

Release gate unchanged. Suggested order: the VM rehearsal for broker isolation; a human review of `agents/shared`, SovereignClaw and the Windows file-system behaviour; then a live authorized-write run with a real model, once the write path is configured in the app.

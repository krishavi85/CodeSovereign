# Builder integration, slice S1: the planner brief

Branch `feat/app-sovereign-agents`, local only. Nothing pushed or merged; PR #17 and the native coding agent untouched; no Windows account, ACL, firewall or policy changed. **The production release gate stays BLOCKED** (no OS-level isolation, no independent review). This slice adds an optional, advisory feature; it does not close that gate and does not claim isolation.

## What it does

With the flag **Planner brief** turned on (Settings, Agents, "Builder integration"), the Welcome screen shows a **Planner brief** button. It sends SovereignMind a summary of the request and the project (file names, dependency names, README) and shows the reply as **"Planner notes (model-generated)"**: questions, risks, remembered decisions, an outline. The notes are advice. "Keep notes in the project" saves them as `.sovereign/planner-notes.md`; nothing else is changed. The contract, the orchestrator and the 14 gates are not touched, so "verified" is still decided only by the checks (plan rule 1). Design decision D3 was taken at its safe default: show-only, with an optional save; no merge into the contract.

## How the plan's rules are met

| Rule | Mechanism | Evidence |
|---|---|---|
| Off means off | Flags are held by the main process (`store`); the page can only ask. With the flag off `builder.brief` returns before any manager or network call | TESTED (zero manager calls, no audit row); LIVE (real app: refused, audit file not created, no channel in Mind's config, audit did not grow after turning it off again) |
| Page cannot flip a flag | Turning on needs a native confirmation in the main process; also refused while the Sovereign agents are off | TESTED; LIVE (declined dialog leaves it off; agents off refuses) |
| No privilege growth | A dedicated channel `builder` (origin `relayed`, 48-hex token, different from the owner token) is added to Mind's config; the token is accepted only on routes marked `channel:true`. The new route `POST /v1/advise` gives the model **no tools**: the memory lookup is done by the agent itself and handed over as data | TESTED against a real Mind process: token refused on sessions, memory, approvals, authz, files, health, shutdown; injected `memory_propose` / `skill_propose` produce nothing. LIVE: 401 on four owner routes; no memory proposal or approval after a real brief |
| Data stays bounded | The page sends a summary; the **main process re-redacts and caps it** (keys, bearer tokens, PEM blocks, `key=value` secrets, 40+ hex and 48+ token-like strings; `.env`, key files, `node_modules`, `.git`, `..` paths dropped; request 4000, files 200, deps 80, README 8000). The agent validates again | TESTED; LIVE (a planted `sk-live-...` key, a `.env` and an `id_rsa` path were sent: 2 files dropped, key absent from audit and reply) |
| Agent output is untrusted | The reply is parsed to bounded arrays of plain strings (8 items, 300 characters, redacted), shown escaped, never executed. Project text is framed as data between markers | TESTED (HTML escaped, wrong shapes dropped, forged runtime notes removed) |
| Audited | `<userData>/builder-audit.jsonl`: time, flag, sizes, SHA-256 of the payload, outcome. No request text, file names or advice | TESTED; LIVE |
| A failure never blocks a build | Down, slow, refused or unfinished agent returns `{ ok:false }` with plain words; the page says generating works as usual; Skip is always shown | TESTED; LIVE |

## Verification

- `test/builder-advise.test.js`: 13 checks on a real Mind process with a scripted model (scoped token, read-only, bounds, one session per project, forged notes).
- `test/builder-bridge.test.js`: 25 checks (flags, redaction, caps, audit contents, parsing, and the real channel lifecycle: add on, restart, brief, remove on off, old token refused, other channels preserved).
- `test/builder-ui.test.js`: 18 checks on the real renderer file in a stub DOM (flag off is byte-identical Welcome HTML, injected anchors still exist in `app.js`, escaping, Keep notes writes one file, failure and Skip paths).
- `npm run acceptance:sovereign` in the real Electron app with your Ollama `qwen2.5:7b-instruct`: the 18 new builder steps pass alongside the earlier 39. A real brief took 23 s and came back structured (5 questions, 3 risks, an outline); clicking the button in the real page showed the labelled panel.
- Full suite (`npm test`): **5287 passed, 0 failed**. Acceptance total: **57/57**.

## Found and fixed during the work

1. The first real brief **failed**: the 7B model called `memory_search` repeatedly and the runtime stopped it ("repeated identical tool calls"). Fix: the lookup moved into the route and the model gets no tools. Re-run: passes. This also tightens the read-only guarantee.
2. IPC `ok(...)` lets a result's own `ok:false` win, so a refusal reaches the page as `ok:false, off:true`. The page already treats it as "no advice"; the harness expectation was wrong and was corrected.

## Not demonstrated

- "Remembered decisions" were never exercised with real approved memory (the lookup path is covered only by empty-memory runs). 
- Quality of the advice with a 7B model is unmeasured; it is generic. Whether it helps users is untested.
- Not run through an installed or packaged build; the new files are plain `dist/` and `electron/` files, but the installer was not rebuilt.
- A person did not use the screens; checked by scripted clicks in the real window.
- Application-level controls only: Mind runs as your Windows account, so another program running as you can read the channel token in Mind's config. This is not OS isolation.

## Not built (later slices)

S2 plan proposal, S3 memory write-back, S4 Claw events, and any merge of notes into the contract.

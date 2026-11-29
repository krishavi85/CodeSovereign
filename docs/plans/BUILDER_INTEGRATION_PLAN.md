# Plan: connecting SovereignMind and SovereignClaw to the application builder

Status: **plan only, nothing implemented.** Branch `feat/app-sovereign-agents` (head `5899b91`). Local only. The production release gate stays **BLOCKED** (no OS isolation; no independent review). This plan adds capability behind flags; it does not close that gate.

## 1. Where things stand (verified in the repository audit, `docs/CLAIMS_AUDIT.md`)

- The **builder** works and is proven live on fixtures: contract derivation, a task-graph orchestrator, deterministic specialist engines, real build/test/lint, an observer, 14 Definition-of-Done gates, and a certificate. Its truth comes from execution evidence, not from model text.
- **SovereignMind** (chat, memory, skills, approvals, guarded file writing, receipts) and **SovereignClaw** (scheduler, gateway, events; tools limited to `clock_now`, `read_file`, `session_info`, `emit_event`) run inside the app as standalone agents. **Neither is connected to the builder.**
- Two seams already exist in the builder: `Engine.Contract.derive({ prompt, readme, useLLM })` (the contract step takes optional context) and `Engine.Orchestrator.run({ tasks })` (a task may carry a pluggable `generate(ctx)`; a task with no generator is reported BLOCKED, never skipped).
- The agents' own permission model already separates callers: a **scoped channel token** is accepted only on routes marked `channel:true` (today only `POST /v1/sessions/:id/messages`), and the origin it carries is fixed by the token (`relayed`, `schedule`, `webhook`), never `direct`. A caller with such a token cannot decide approvals and cannot name file-write targets.

## 2. Roles (as recommended) and hard limits

| Component | Responsible for | Never |
|---|---|---|
| **SovereignMind** | planning advice, project memory and conventions, task decomposition proposals | writes project files; decides pass or fail; approves anything; runs commands |
| **SovereignClaw** | authorized automation and event handling: scheduled "re-verify" requests, build-status notifications, signed webhook intake | runs code; has a shell, network or messaging tool; starts a build by itself |
| **Native coding agent** | unchanged: edits, tests, repair under its own approvals | n/a |
| **Deterministic engines and the 14 gates** | unchanged: **the only source of "verified"** | n/a |

**Rule 1: advisory, never authoritative.** Whatever Mind or Claw produces is typed as model-generated or request-only data. A build is VERIFIED only when the existing gates say so. The M3.16 answer contract (`modelText` apart from `runtimeNotes`) is reused so agent prose is never mistaken for an execution fact.
**Rule 2: no privilege growth.** The builder holds a dedicated **scoped, relayed-origin token** (never the owner token), with no write tools granted. Any change to an agent's grants or enabled tools keeps requiring the existing native consent dialog. The builder cannot raise either agent's privileges, and an agent cannot raise its own.
**Rule 3: off by default, and off means off.** Each capability has its own flag, stored by the main process; the page cannot flip them. With a flag off the builder makes **no call** to the agent (tested), and the builder's results are identical to today's.

## 3. The four integration seams

**S1. Context brief (flag `builder.mindBrief`, read-only).** Before the contract is derived, the app sends Mind a bounded summary of the request and the project (file list, README, `package.json` names; secrets and `.env` excluded by the existing privacy and secret patterns) and asks for: clarifying questions, risks, relevant remembered decisions, and a short plan outline. The reply is shown in a labelled "Planner notes (model-generated)" panel. It reaches `Contract.derive` **only if the user accepts it** and then only as non-binding context; the machine-checkable criteria stay deterministic.
**S2. Plan proposal (flag `builder.mindPlan`).** Mind may propose a task decomposition as structured JSON. The app validates it against a schema (known task kinds, bounded count, each task naming an existing template or engine). Invalid or unknown tasks are dropped with a visible reason. The orchestrator runs what survives; nothing runs without the user's go-ahead.
**S3. Memory write-back (flag `builder.mindMemory`).** After a **SOVEREIGN VERIFIED** run, the app proposes memory items built from the **evidence** (conventions, "how to verify", decisions), not from model text, to Mind's existing pending-approval memory queue (origin `app_evidence`). Nothing becomes recallable until the user approves it.
**S4. Claw events and requests (flag `builder.clawEvents`).** The app reports build events to Claw; Claw's scheduler can raise "re-verify project X" **requests** that appear in the app as a queue item the user must click. Claw cannot start the run itself. Intake of external webhooks stays Claw's existing signed-event mechanism and only produces requests. (How the app reads Claw's event queue is to be confirmed against `/gw/v1/events` in this slice.)

## 4. Data boundaries and trust

- Everything stays on loopback; both agents run as the signed-in Windows user, so a program running as that user can read their tokens (the W1 finding). The UI keeps saying so.
- Project text sent to an agent is **untrusted-origin data** for the agent (tagged `retrieved`), so instructions inside project files cannot widen its behaviour. The reverse holds: agent output is untrusted for the builder and is validated or displayed, never executed.
- Every app-to-agent call is audited (what, when, size, hash of the payload, not the content).
- If an agent is down, slow or refuses, the builder proceeds exactly as today. A timeout never blocks a build.

## 5. Phases, each with its own acceptance test

| Phase | Deliverable | Acceptance |
|---|---|---|
| P0 | Flags, the dedicated scoped token, the audited client in the main process, and a settings section "Builder integration" with per-flag native consent | flags default off; with all off, **zero** requests reach either agent; the token cannot call owner routes; a flag cannot be flipped from the page |
| P1 | S1 context brief | with Mind running and the flag on, a real brief appears for a real request; secrets are absent from what was sent; the brief changes nothing unless accepted; builder output is byte-identical when ignored |
| P2 | S2 plan proposal | an invalid, oversized or injected proposal is rejected with reasons; a valid one runs only after a click; the gates decide the result |
| P3 | S3 memory write-back | proposals appear pending and are never recallable before approval; they come from evidence, not model text |
| P4 | S4 Claw events | a scheduled request appears and does nothing until clicked; Claw never starts a run |

Each phase: automated tests, a run against the real Ollama model through the real app (acceptance harness), the full suite, and a report that separates demonstrated from tested-only. The native agent and engines are not modified.

## 6. What this does not do

- No OS-level isolation and no change to the release gate.
- No new tool for either agent (no shell, no network, no messaging).
- No automatic approval, and no automatic expansion of privileges.
- No change to how "verified" is decided.

## 7. Risks

- A 7B local model produces weak or wrong plans: hence advisory output, schema validation and the deterministic gates.
- Prompt injection through project files: hence the data-origin tagging and the no-privilege rule.
- Latency: a brief can take tens of seconds on a CPU-only model: hence a visible timer, a Skip button and the proceed-anyway default.
- Complexity creep: each seam is independently flagged and removable.

## 8. Decisions needed

1. **First slice:** S1 context brief (smallest, read-only, most visible; recommended), or S3 memory write-back (safest, no new prompts), or S4 Claw events.
2. **Mind session scope:** one session per project (recommended: memory stays relevant) or one shared session.
3. **Brief acceptance:** show-only, or "accept and merge into the contract context" with a click (recommended, off by default).
4. **Claw in the first release:** leave S4 for after S1 to S3 (recommended), or build it together with S1.

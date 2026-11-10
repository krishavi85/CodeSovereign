# Builder integration, slice S4: SovereignClaw events and re-verify requests

Status: implemented on branch `feat/app-sovereign-agents`, local only (nothing pushed). Off by default (flag `builder.clawEvents`). Application-level controls only; this is not OS isolation, and the production release gate stays BLOCKED.

## What it does

- **Out:** after a plan run or a re-verify, the page reports a fixed-shape result (`project`, `outcome`, `kind`, `checksMet`, `checksTotal`) as an event `builder.build` in SovereignClaw. The run that handles the event is given **no tools**.
- **In:** SovereignClaw's scheduler can fire a job named `reverify:<project>`. The app reads those firings back as **requests**: a project name and a time. A request appears in the Welcome page and in Settings, Builder integration. **Nothing runs until the person clicks "Re-verify now"**, and only for the project that is open.
- **Reminders:** Settings can add a daily or weekly reminder for the open project (native confirmation) and remove it. Without that the scheduler could only be driven by hand through its owner API.

## Rules and where they are enforced

| Rule | Enforcement | Test |
|---|---|---|
| Claw cannot start a run | Requests are data. The only code that starts the run is `reverify()`, reached from the click handler after the main process has marked the request handled. No timer calls it | `builder-claw-ui` (source guard; not-open project runs nothing), `builder-plan-ui` (two run sites, both behind clicks) |
| Only the scheduler can raise a request | An event counts only if type is `schedule.fired`, source is exactly `schedule:job-<16 hex>`, the id is `evt-<16 hex>`, `payload.jobId` equals the source, the job still exists with the same name, the name is `reverify:` + a plain project name, and the event is under 14 days old and not from the future. Look-alike events posted through the control API (source `api`) or a webhook (`webhook:`) are ignored | `builder-claw` (14 forged shapes; real Claw look-alike) |
| One request, one run | Resolving marks the event and the older firings of that project handled; a second resolve is refused. Several firings show as one request ("N earlier folded in") | `builder-claw` |
| Narrow reach | The Claw owner credential stays in the main process. `clawCall` allows five fixed calls (list events, list jobs, add event, add job, delete one job by id shape). Gateway clients, webhooks, Telegram, run-now, single events, other methods and the other agent are refused before any request | `builder-claw` (9 refusals on a real process) |
| Events out carry no authority | Fixed type, fixed prompt, fixed payload keys; project names limited to 48 plain characters; counts must be integers with met ≤ total. The event is queued with an **empty tool list** (new optional `tools` field on `POST /v1/events`, owner route, validated against the agent's real tools) | `builder-claw` (8 malformed reports; stored `tools: []`) |
| Reminders are the builder's own | Created jobs have a fixed name, schedule (daily/weekly), prompt and only `clock_now`. Only `reverify:*` jobs are listed or removable from the app; other Claw jobs are invisible to it | `builder-claw` |
| Flag, consent, audit | Own native confirmation text; the flag does not touch SovereignMind's channel; every call audited with sizes and fingerprints only | `builder-claw` |

## Differences from S1 to S3 (honest)

- S1 to S3 use a scoped, relayed-origin channel token that can reach only the builder's routes. **S4 uses the app's existing owner credential for SovereignClaw**, narrowed by a five-call allowlist in the main process. SovereignClaw's config shape (`channels` is an allowlist object, not a token list) has no scoped-token mechanism, and changing that was out of scope. The narrowing is enforced in our code, not by the agent.
- One agent change: `POST /v1/events` accepts an optional `tools` list (narrowing only).

## What re-verify touches

The click runs one `verify` step through the normal orchestrator. A real run showed it refreshes evidence under `.sovereign/`, the generated `README.md`, the `delivery/` folder and `logs/access.log` (50 files); no source, test, database or package file changed. The page text and the native confirmation now say so. It is **not** read-only.

## Results

- Full suite **5492 passed, 0 failed** (new: `builder-claw` 29 checks incl. a real SovereignClaw process; `builder-claw-ui` 20).
- `acceptance:builder-ws` **37/37** in a real throwaway workspace with the real model and a real SovereignClaw: a reminder was made in the real scheduler, its firing was read back as one request, the request showed in the real page, nothing ran or changed on disk while it waited, the click re-verified through the real builder (about 22 s; 14 of 14 checks, certificate SOVEREIGN VERIFIED, matching the builder's records on disk), SovereignClaw received the result as a tool-less fixed-shape event, the request was consumed and could not be resolved twice, and the audit holds fingerprints only.
- `acceptance:sovereign` **65/65**, `acceptance:build` **26/26**, closed-loop `acceptance` **39/39**.
- **Found by the real run and fixed:** (1) the first real run did not show the request because the harness's page had moved to the IDE view (the request is only on the Welcome page and in Settings; stated under Limits); (2) the harness assertion that re-verify changes "only evidence files" failed: it also refreshes `README.md`, `delivery/` and `logs/access.log`. The claim, the page text and the native confirmation now say that, instead of implying a read-only action.
- A bug found by the unit tests: `schedule(null)` threw instead of refusing; fixed.

## Limits

- Requests are polled (on load and every 60 s while the page is open) and shown on the Welcome page and in Settings. A person in the IDE view sees them only in Settings.
- Each reminder firing makes the local model write one sentence (existing Claw behaviour). Each reported result does too, with no tools.
- Webhook intake of requests (the plan's "signed events") is **not** built; only scheduler firings count. Webhook events are ignored.
- A reminder only works while SovereignClaw is running and the app is open to notice it; missed firings follow Claw's own catch-up policy (skip by default).
- The re-verify uses the project that is open. A request for another project asks you to open it first and runs nothing.
- Evidence in the page and main process is trusted as in S3: a compromised page could send a false result event; it can only add a fixed-shape, tool-less event.


---

## Update 1: closing gaps found afterwards

- **Requests are visible outside Welcome and Settings.** When a request is waiting and the person is on another screen (for example the IDE), a small button appears at the bottom right ("N re-verify requests from SovereignClaw - open Settings to review"). It only opens Settings; it resolves and runs nothing.
- **Results of the normal Generate path are reported too** (kind `generate`), through the same pass-through observer described in the S3 report. Reports for plan runs and re-verifies now come from that observer, so each run is reported exactly once.
- **Accessibility of the new controls:** every repeated Approve / Reject / Delete / Re-verify / Dismiss / Remove button has an aria-label naming its target; all are real buttons; the panels are `aria-live="polite"`. Checked by string tests, not with a screen reader or a keyboard-only walk-through by a person.
- Results after this round: full suite **5516 passed, 0 failed**; real-workspace acceptance **39/39**; sovereign 65/65; build 26/26; closed loop 39/39.

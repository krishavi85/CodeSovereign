# Builder integration, slice S2: plan proposal

Branch `feat/app-sovereign-agents`, local only. Nothing pushed or merged; PR #17 and the native coding agent untouched; no Windows account, ACL, firewall or policy changed. **The production release gate stays BLOCKED.** Application-level controls only; Mind runs as your Windows account, so this is not OS isolation.

## What it does

A second flag, **Plan proposal** (Settings, Agents, "Builder integration"; own native confirmation, independent of the Planner brief), adds a **Propose a plan** button on the Welcome screen. SovereignMind proposes a list of build steps; the app keeps only steps that fit a fixed schema and shows the rest as discarded with reasons. **Nothing runs until you click "Run this plan".** The click hands the surviving steps to the builder's normal `Engine.Orchestrator.run`, and the page shows each step's status and the Definition-of-Done count exactly as the builder reports them. The page makes no "verified" claim of its own.

## The schema (`dist/builder-plan.js`, one file used by the main process and the page)

- Only four fields survive per step: `id`, `name`, `agent`, `dependsOn`. Code, prompts, templates, scaffold specs, generators and file lists are stripped and reported as "ignored".
- `agent` must be one of nine of the builder's own specialists: product, architect, scaffold, design, integration, test, security, verify, docs. **release, deploy and repair are never startable by a proposal** (the orchestrator calls repair itself for a failing check).
- At most 12 steps; ids `[A-Za-z][A-Za-z0-9_-]{0,30}`, no duplicates; names one line, 3 to 80 characters; at most 6 dependencies, all inside the plan. A step depending on an unknown, dropped or its own id is dropped, and so is everything depending on it. Dependency cycles are dropped as a whole.
- It is validated three times: in the main process when the reply arrives, in the page when it is received, and again in the page at the moment of the click.

## Rules from the plan

| Rule | How | Evidence |
|---|---|---|
| Advisory, never authoritative | Result shown is the orchestrator's own status per step plus `Engine.DoD`; no judgement added | TESTED (page text has no "verified"); LIVE |
| No privilege growth | New route `POST /v1/plan` on the same scoped, relayed channel; tool-free; the allow-list of specialists lives in the app, not the agent | TESTED against a real Mind process; LIVE |
| Off means off | `mindPlan` is separate from `mindBrief`; with it off no request is made and nothing is audited; the channel is revoked only when both flags are off | TESTED; LIVE (refused, audit unchanged, channel stays while the brief flag is on) |
| Nothing runs without a click | The only `Orchestrator.run` call is inside `runPlan`; a proposal arriving changes no file; one run per proposal | TESTED; LIVE (project file count 5 before and after showing the plan) |
| Audited | `kind:"plan"` rows: counts accepted/dropped/ignored, sizes, SHA-256; no step names or request text | TESTED; LIVE |

## Verification

- `test/builder-plan.test.js` (24): the schema (allow-list matches the real roster, smuggled fields, ids, deps, cycles, caps, HTML names, non-lists), the bridge, the `/v1/plan` route on a real Mind process, and the whole path.
- `test/builder-plan-ui.test.js` (20): nothing runs on arrival, only `{id,name,agent,dependsOn}` reach the orchestrator, a tampered page state is re-validated at click time, failures, late replies, escaping.
- `test/builder-advise.test.js` (14, one added): a caller that gives up no longer leaves the project's session busy.
- Real-app acceptance (`npm run acceptance:sovereign`, your Ollama `qwen2.5:7b-instruct`): **65/65** (S1 18 + S2 8 new, on top of the earlier 39). Full suite: **5332 passed, 0 failed**.
- The live run proposed 8 steps (37 s earlier run: 12). After the click the real builder reported: Define project scope ALREADY_MET, Identify features COMPLETE, Create basic directory structure COMPLETE, Design database schema COMPLETE, Integrate tags into app **FAILED**, Test tag functionality ALREADY_MET, Verify user experience **FAILED**, Document setup ALREADY_MET; **Definition-of-Done 9 of 14 checks met**. That is the gates' verdict, not mine: this plan did not produce a verified app.

## Found and fixed during the work

1. The schema validator crashed when a step depended on another step dropped in the same pass (found by the test). Fixed.
2. A completed proposal could be run a second time. Fixed: one run per proposal.
3. One live proposal call ran into the 130 s wait ("aborted") and left the project's session busy, so every later request was refused as busy. Fixed: the agent cancels a run at 100 s and when the caller disconnects. (The disconnect test passes; I did not confirm that it fails without the fix.)
4. When nothing usable came back the page showed only a generic message. It now lists the discard reasons.

## Not demonstrated or weak

- **Plan quality is poor with a 7B model.** The first live proposal had no dependencies at all (every step independent); another had a step "Implement tag functionality in JavaScript" assigned to the design specialist. The schema checks form and safety, not sense.
- The first real proposal call took 130 s and failed; proposals took 21 to 37 s otherwise. Reliability across many requests is unmeasured.
- Steps like Scaffold can write files in the open project when you click Run. This was run in the acceptance page's throwaway project, not on a real one.
- Run from a plain page (not a desktop workspace), the builder cannot execute build/test evidence, so FAILED on Integrate and Verify is partly expected there. Not run against a real desktop workspace.
- Not run through a packaged build; the installer was not rebuilt.
- No person used the screens; checked by scripted clicks.

## Not built

S3 memory write-back, S4 Claw events, and any merge of notes into the contract.

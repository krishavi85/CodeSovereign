# Builder integration S2 in a real desktop workspace

Branch `feat/app-sovereign-agents`, local only. Nothing pushed or merged; your own projects were not touched (the workspace was a throwaway temp folder, since deleted). The production release gate stays **BLOCKED**; application-level controls only.

## Method

`npm run acceptance:builder-ws` (`electron/acceptance-builder-ws.js`, new): a throwaway folder containing only a two-line `README.md` is opened as a **real disk-backed workspace** (same trust and workspace modules as a user's session). The Plan proposal flag is turned on (the native confirmation was answered by the harness), the page is reloaded, and the real page asks the real SovereignMind with your Ollama `qwen2.5:7b-instruct` for a plan for: *"A small notes app with tags: a Node.js HTTP server with a JSON API, an in-memory store, a simple HTML page and tests."* Showing the plan is checked against disk; the button is clicked; the builder (real `Engine.Orchestrator`, real npm, observer) runs; the page's report is then compared with the disk and with a separate `npm test`. Evidence: `docs/evidence/app/builder-ws-acceptance.json`.

## Result: 9/9 checks pass, and one important problem

| Check | Result |
|---|---|
| Folder opens as a real disk-backed workspace | pass |
| Mind starts with the real model; flag on | pass |
| A real plan appears in the real page | pass, **after 3 attempts** (first two returned nothing usable) |
| Showing the plan changed nothing on disk | pass (1 file before, 1 after) |
| The run finished (36 s) and the page lists per-step statuses | pass: 7 ALREADY_MET, 4 COMPLETE, **1 FAILED** ("Write JSON API handlers") |
| Files appeared only after the click | pass (1 to 227 files) |
| Page shows the builder's Definition-of-Done count, no verified claim of its own | pass: **14 of 14 checks met** |
| Independent `npm test` agrees with the builder's "tests succeed" | pass (exit 0; 4 tests, including a load burst) |

Everything the plan feature promises worked: nothing ran before the click, the page claimed nothing of its own, and the builder's tests criterion matched an outside run.

## The problem: the app that was built is not the app that was asked for

The generated project is the builder's **default projects/tasks application** (tables `users`, `sessions`, `projects`, `tasks`; services `project.js` and `task.js`). A search for "note" and "tag" in the source, migrations and page finds nothing. The product spec it wrote says the objective is **"A new project."**, which is the README text. So "14 of 14 checks met" means the default app satisfies *its own* contract; it says nothing about notes or tags.

Why (read from the code, not yet fixed): `Engine.Contract.derive` reads the project's README, and the scaffold step builds from the contract/default spec. The request typed on the Welcome screen is passed to `Orchestrator.run` as `ctx.objective`, but only the *architect* specialist uses it, and this proposal put "Scaffold" first with no architect step, so the objective never reached the contract. Separately, the one FAILED step did not lower the Definition-of-Done count, which is computed from the project, not from the steps.

This is a limit of how S2 hands work to the builder, not a model hallucination, and it applies to any plan that does not start with the architect. It also shows why "the checks decide" needs the checks to be about the request: a green gate on the wrong app is still green.

## What this does and does not show

- Demonstrated: the click-to-run path works end to end in a real workspace; the page's report matches disk and an independent test run; no files before the click.
- Not demonstrated: that a proposed plan produces the app the person described. In this run it did not.
- Plan quality: 12 steps, several mis-assigned (for example "Implement in-memory store" to the Product specialist); dependencies existed this time. Only 1 in 3 attempts gave a usable plan.
- One run, one request, one model. Not run on a real project of yours, not through a packaged build.

## Recommended next step (needs your decision)

Make the request reach the contract: on "Run this plan", derive the contract from the typed request first (`Engine.Contract.derive` with the prompt), so the gates measure the app that was asked for. This changes how the builder derives its contract, so I have not done it; it would also close the same gap for the normal Generate path only if that path is already doing this (not checked here).

---

## Update: the request now reaches the contract (fix, re-run 12/12)

**Change.** On "Run this plan" the page first derives the Product Contract from the typed request (`Engine.Contract.deriveFromPrompt`, offline, no model: the same step the normal Generate path starts with). The contract is stored, so the builder's gates read it, and its scaffold spec and the contract go to the specialists in the run context. If the request cannot become a buildable web contract (or deriving fails), **nothing runs** and the page says why, instead of building the default app and checking that. The Product specialist (`dist/engine.agents.js`) now keeps a contract already derived from the request, and otherwise derives from the objective instead of the README line; before, it re-derived from the README and overwrote the contract. The result panel states which contract the checks measure.

**Result in a real workspace (same request, same model, 68 s, 12/12 checks).** Generated data model: table `notes` (no projects/tasks). Stored contract objective: the typed request, not "A new project.". The panel says: "Contract derived from your request: note; 8 requirements." Builder: 14 of 14 checks met; independent `npm test` exit 0 and it agrees with the builder's tests criterion. Steps: 4 COMPLETE, 4 ALREADY_MET, 0 FAILED. Files appeared only after the click (1 to 225). Evidence: `docs/evidence/app/builder-ws-acceptance.json`.

**Still wrong or unproven.**
- **Tags were not built.** The request asked for "a notes app with tags"; the contract found one entity (`note`), and the generated schema has only `notes (id, body, createdAt)`. The checks are green for that contract, so 14/14 still does not mean everything asked for exists. Entity extraction from free text is the deterministic rule engine's limit, not the model's.
- The model plan again took 2 attempts to produce a usable one.
- One request, one model, a throwaway project; not a packaged build.

**Tests.** 7 new page checks (derive happens before the run and offline; the run receives contract, spec and objective; refusal when not buildable or on error; Product specialist source); full suite **5339 passed, 0 failed**.

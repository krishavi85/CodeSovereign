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

---

## Update 2: tags are now extracted (re-run 12/12)

**Cause.** `entitiesFromPrompt` takes entities from a fixed candidate list (`note`, `task`, ...) plus verb patterns ("manage X", "track X"). Nothing read "a notes app **with tags**", so `tag` was never found.

**Fix** (`dist/engine.contract.js`, `genericEntities`): plural nouns right after "<app, system, tool, tracker, board, list, api...> with", including coordinated lists ("with labels, photos and reviews"), are taken as things the app stores. Plural only, because singular phrases are usually features ("with search", "with dark mode"). The stop list grew by the usual feature words (filter, tab, theme, setting, option, notification, export, import, integration, menu...). The existing "<A> ... <B>" rule then makes a tag refer to its note (`noteId`).

**One existing test expectation changed on purpose:** `contract-entities.test.js` required "a task tracker with tags" to yield only `task`. It now yields `task,tag`, with `task` first. That assertion was a regression guard for another change, nothing else in the repository depends on that prompt, and keeping it would have meant tags were an entity in one phrase and not in another.

**Tests.** 5 new entity checks (the real request gives `note,tag`; a tag refers to its note; features such as search, dark mode, auth, charts, filters stay out; a plural list is captured; a singular "with reminder" is left alone). Full suite **5344 passed, 0 failed**. Closed-loop `npm run acceptance`: **39/39** (generation not broken).

**Real workspace, same request and model (69 s, 12/12).** Contract: "note, tag; 9 requirements". Generated schema: `notes` and `tags` (`tags.noteId` references `notes(id)` with ON DELETE CASCADE); `server.js` and `public/index.html` mention tags; builder 14 of 14; independent `npm test` exit 0; steps 4 COMPLETE, 6 ALREADY_MET, 0 FAILED. The plan again needed 3 attempts.

**Limits that remain.**
- The generated `test/api.test.js` has no tag-specific test, so "tests pass" says nothing about tags working end to end; the checks measure the contract's generic requirements per entity.
- "recipe" in "a recipe app with labels" is still missed (singular noun before "app"); only plural nouns after "with" are added.
- The rules are heuristics on English text. A request phrased differently ("notes you can tag") will still miss tags.

---

## Update 3: the generated project's tests now cover every entity (tags included)

**Gap.** The scaffold's generated tests (`test/db.test.js`, `test/api.test.js`) exercised only the first entity, so in a notes-and-tags project "tests pass" said nothing about tags.

**Change** (`dist/engine.scaffold.js`, `tests()`): when a project has two or more domain entities, two more test files are generated, in dependency order (a referenced entity is created before the one that references it):
- `test/entities.test.js`: every entity rejects an empty create (when it has a required field) and stores a valid row; for each reference to another entity, a row pointing at a missing parent is rejected, and, where the reference cascades, deleting the parent removes the children.
- `test/entities-api.test.js`: every entity can be created and listed through the HTTP API (with sign-in when the project has it).
Single-entity projects get no new files.

**Proof the new tests have teeth** (`test/scaffold-entity-tests.test.js`, 15 checks): a notes-and-tags project is generated with and without sign-in, written to a temp folder, and its own `node --test` run (exit 0). The data layer is then broken three ways, and the generated tests must fail each time: references no longer checked; deleting a note leaves its tags; the server stops routing `/api/tags`. A demo-spec case (the builder's own project/task app, with owner references) is included.

**Bug found by the wider acceptance runs, and fixed.** My first version referenced an undefined owner variable in the relation tests when an entity had an owner reference. The notes-and-tags tests passed, but the full suite and `acceptance:build` (21/26) failed on the demo project. Fixed, and the demo-spec case now guards it.

**Results.** Full suite **5359 passed, 0 failed**; `acceptance:build` **26/26**; closed-loop `acceptance` **39/39**; real-workspace run **12/12** (tables `notes`, `tags`; contract "note, tag; 9 requirements"; builder 14 of 14). The workspace's own `npm test` now runs 6 tests, including "every entity (note, tag) validates and stores", "tag.noteId must point at an existing note, and is removed with it" and "api: every entity (note, tag) can be created and listed", all passing.

**Limits.** These tests check storage, references, cascade and routing per entity; they do not test any behaviour specific to what a note or tag *means* (for example filtering notes by tag), because the contract does not describe such behaviour. Python-backend projects still get only the accessibility test. Only the Node stack was run.

---

## Update 4: behaviour tests in the generated project

**What "behaviour" means here.** The contract says nothing about what a note or tag *does* beyond storing it, so there is no request-specific behaviour to test (for example "filter notes by tag" is not in the contract). What the generated API does promise, and what a user relies on, is: an item can be changed and then removed; incomplete input is refused; children can be listed by their parent and go with it; one user's items are private. These are generated and run per entity.

**Change** (`dist/engine.scaffold.js`, `tests()`): one file per domain entity, `test/behaviour-<entity>.test.js` (any project with at least one entity, Node stack), each its own process so the server's per-IP rate limit is never shared. Each test starts the real server, always stops it (even when an assertion fails; a first version could hang), and checks through HTTP:
- change then remove: `PATCH` returns and stores the new text; `DELETE` returns ok; a removed item is a 404; removing it twice is a 404;
- an incomplete create returns 400 and stores nothing;
- for each reference to another entity: `GET /api/<children>?<parentId>=N` returns only that parent's children (two parents, two children, unfiltered shows both), and deleting the parent removes its children;
- when the project has sign-in and the entity has an owner: a second, non-admin user sees an empty list, gets 403 reading, changing and removing the first user's item, an anonymous caller gets 401, and the owner still has it.
Second rows differ in text so unique indexes (the demo project has one) do not collide.

**Proof the tests have teeth** (`test/scaffold-entity-tests.test.js`, now 24 checks): the generated notes-and-tags project's own tests pass; then three more deliberate breaks each make them fail, and undoing them makes them pass again: the owner check removed from the note service; the tag list ignoring `?noteId=`; a change to a note not being stored. (Earlier breaks: references unchecked, no cascade, tags route gone.)

**Results.** Full suite **5368 passed, 0 failed**; `acceptance:build` **26/26**; closed-loop `acceptance` **39/39**; real-workspace run **12/12**. The generated notes-and-tags app now runs **11 tests** of its own, all passing, including "tags can be listed by noteId, and go when their note goes". That app has no sign-in, so the ownership test was not generated for it; it is covered only by the temp-folder generation with sign-in.

**Limits.** These are generic API behaviours, not product behaviour; request-specific behaviour (search, tag filters in the page, ordering) needs the contract to describe it, which it does not. The browser page itself is not tested. Python-backend projects are unchanged. Equality filters only (`?field=value`); no ranges or text search exist in the generated API.

---

## Update 5: page tests in the generated project

**Gap.** The generated tests covered the data layer and the HTTP API, but nothing ran the generated browser page (`public/index.html` + `public/app.js`).

**Change** (`dist/engine.scaffold.js`): a `test/page.test.js` is generated for projects with the plain (vanilla) frontend on the Node stack. It runs the page's own `app.js` in Node against the **real server**, inside a tiny DOM stand-in (about 40 lines, no browser, no dependency; the stand-in is built from the project's own `index.html`). It checks:
- every entity has a form, a list and an error area, and every field is labelled;
- with sign-in: with no token the sign-in panel shows and **no entity data is requested**, a bad token does not open the app, a good token does and names the signed-in user;
- empty lists say so; filled lists show each row with a delete button and its text;
- submitting each form creates the item, refreshes the list, clears the form and shows no error;
- an incomplete submit shows the server's message, stores nothing and re-enables the button;
- the delete button removes the item on the server and refreshes the list;
- text typed by a user is shown escaped (`&lt;img`), never as a live tag.

The test is written as real code inside the scaffold (so it is syntax-checked) and emitted with `Function.prototype.toString`.

**Proof the tests have teeth** (`test/scaffold-entity-tests.test.js`, now 38 checks): five breaks of the generated page each make the project's own tests fail, and undoing them makes them pass: the page stops escaping text; the delete button no longer deletes; the form posts to the wrong address; a refused submit shows no error; the lists are visible before sign-in. (My first version of the error-display break hit the sign-in form's identical line instead of the entity form's, passed, and was fixed to target the right one: a weak mutation, caught by checking that the break was real.)

**Regression found by the wider acceptance runs, and fixed.** `acceptance:build` dropped to 23/26: the generated project's own security scan (the `securityGatesPass` gate) flagged `readFileSync(path.join(__dirname, '..', ...))` in the page test as path traversal (it flags `..` inside any file-read call). The paths are now built outside the read call. A new guard in the scaffold test scans the generated project, test files included, and requires no high finding and a score of at least 80 (it is 88).

**Results.** Full suite **5382 passed, 0 failed**; `acceptance:build` **26/26**; closed-loop `acceptance` **39/39**; real-workspace run **12/12**. The generated notes-and-tags app now runs **18 tests** of its own, all passing, including the page tests.

**Limits.** This is not a browser: no layout, CSS, focus or real event behaviour, and the stand-in only supports what the generated script uses. Pages from the framework frontends (non-vanilla) and the Python backend get no page test. The i18n script and the optional MFA, passkey and OAuth controls are not exercised. The tests check that the page does what its script says, not that it looks right.

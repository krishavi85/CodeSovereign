# A16 plan: intelligent Android specification and contract engine

Status: **a plan. Nothing in this document is implemented**, apart from the small priority fix described under "Already done". No build, Sandbox or emulator is started by it. The production release gate stays BLOCKED. The word "verified" is not used for results.

## Why this comes first
The trial showed a compiled APK can be the wrong application: the rule-based contract called a native expense tracker "buildable, nothing unsupported" while the generator produced a generic in-memory list. Every later phase (UI, data, backend, repair, testing) is judged against the contract, so the contract must say exactly what is being built, what is not, and how each claim is checked.

## Already done (commit `1fce82e`, small and reversible)
For `target: android` the existing contract now: types the product as `android_application`; stores data `device-local` (not Postgres); drops web-only requirements (REST CRUD, migrations) and invented entity words ("native"); detects 16 capability families (dashboard, typed amounts and dates, categories, edit/delete, persistence, summaries, search, filtering, theme, navigation, authentication, backend/API, notifications, charts, export/import, camera/maps); records every capability the Android generator cannot build as `unsupported[]` with a reason; adds one requirement per capability with **empty `implementationFiles`**; reports `androidCoverage.completeness` (`generic-skeleton-only` for the trial prompt). `ANDROID_GENERATOR_CAPS` is the one place that says what the generator builds. This is keyword-based and coarse; A16 replaces the detection, not the honesty rule.

## Goals (each with how it is checked)
| Goal | Design | Independent check |
|---|---|---|
| **Accurate platform detection** | one classifier with explicit evidence: platform words, tooling words, negations ("not a web app"), conflicts reported to the user; Android/iOS/web/desktop/multi never guessed from defaults | table-driven tests on a prompt corpus incl. adversarial phrasings; ambiguity yields a blocking question, not a default |
| **Structured functional requirements** | requirement = `{id, statement, capability, actor, preconditions, data, acceptance[], priority, status}` where `acceptance[]` are executable-checkable items (unit-test case, UI-flow step, static-source predicate) | each requirement must have at least one acceptance item, or it is marked `untestable` and reported |
| **Screens and navigation** | spec lists screens (name, purpose, data shown, actions) and a navigation graph (start, edges, back behaviour); generator emits exactly these | graph validator (no dead ends, one start); resource/manifest check against the spec |
| **Business logic and data models** | typed entities (fields, types, constraints, derived values: totals, monthly grouping), operations (create/edit/delete/query), rules (validation, formatting, currency) kept as pure Kotlin functions so JVM tests can run them | generated JVM unit tests per rule and per query; mutation of a rule must fail a test |
| **Persistent storage** | spec chooses `framework-sqlite` or `shared-preferences` (offline-cache constraint), with schema version and migration notes; repository interface separate from UI | restart-persistence test (Robolectric-free: repository against an in-memory SQLite driver on the JVM is not available without dependencies, so the plan records "emulator test needed" honestly) |
| **Dependency requirements** | per-capability dependency list checked against the pinned allow-list (A18); anything outside it is `unsupported` or `needs-network-build` | allow-list validator before generation |
| **Explicit unsupported-feature reporting** | three buckets: `implemented`, `partial` (with the gap), `unsupported` (with reason and what would be needed); a request is never replaced by a generic screen; the summary and the approval dialog show the buckets | contract test: every prompt feature appears in exactly one bucket; no feature disappears |
| **Requirement-to-source traceability** | generator emits markers (`// REQ-AND-012` on the files/functions that implement it) and a machine-readable `traceability.json`; `implementationFiles` is filled only from files that exist in the project and contain the marker | verifier re-reads the project, checks each claimed file and marker, and fails any "implemented" claim without evidence |
| **Native coding agent and Dual-Brain integration** | see below | role-separation tests (no privileged tool use by brains) |
| **Independent functional acceptance** | acceptance suite built from the requirements by a component that did not write the code (deterministic where possible, otherwise Brain A with a fresh context); executed by the build/test pipeline, results mapped back per requirement | per-requirement table: passed / failed / not tested, with the evidence path |

## Components (reuse first)
1. `Engine.Contract` (existing): keep as the entry point and schema owner; add an Android branch `Engine.AndroidSpec` instead of growing the web path.
2. **Platform and intent classifier** (rules first, model second): reuse `Engine.Intent`; rules decide when they can, a model is asked only for ambiguity, and its answer is validated against a schema.
3. **Capability catalogue**: data file listing each Android capability, its detection phrases, the screens/entities/rules it needs, its dependencies, its generator support level and the acceptance templates. `ANDROID_GENERATOR_CAPS` becomes derived from this file plus a test that every `supported` entry has template source in `Engine.Mobile`.
4. **Spec builder**: request + catalogue -> typed spec (entities, screens, navigation, rules, storage, dependencies, theme) + `unsupported[]` + `assumptions[]` + `blockingQuestions[]`. Model-assisted for entities and rules, schema-validated, never trusted blindly.
5. **Spec review step**: the user sees and approves the spec (buckets, screens, data, assumptions) before generation; nothing is built from an unapproved spec.
6. **Generator** (A17+): `Engine.Mobile` component library consuming the spec; markers and `traceability.json` emitted with the code.
7. **Verifier**: re-reads the generated project and checks traceability, dependency allow-list, forbidden APIs, signing/network scans, resource consistency; produces the per-requirement evidence table. Runs before any build.
8. **Acceptance runner**: maps requirement acceptance items to JVM unit tests and UI-flow steps; emulator steps only after the separate approval.

## Dual-Brain and native agent integration (local models, CPU-only, 32 GB)
- **Brain A (planning)**: the spec builder and spec review, repair planning. Candidate model: the larger local model (`gpt-oss:20b`, 13.8 GB) **if it proves workable on this CPU**; otherwise the 9B model for both roles. This is a hypothesis to measure, not a decision.
- **Brain B (implementation)**: fills named slots (rules, formatting, queries) per file through the existing Ollama adapter; one file per call; 16k context.
- **One model resident at a time** via the existing lease; the model is unloaded before Sandbox/emulator steps (memory budget in the roadmap).
- **No privilege**: brains return text; the host validates and writes files; no shell, network, filesystem or deployment tools for brains (existing rule). The native agent edits files through the existing approved-write path only.
- **Independence**: the verifier and acceptance suite are not produced by the model that wrote the code in the same context; Brain A re-derives acceptance from the requirement text only.
- **Fallback**: with no model connected, the rule-based path still produces the spec and the honest buckets (as now), and refuses to claim more.

## Unsupported-feature policy (hard rules)
1. Never silently replace a requested capability with a generic one.
2. A capability is `implemented` only when its source exists, contains its marker, and its acceptance items exist; `tested` only when they ran.
3. If the spec has any `unsupported` item, the approval and the final report list them first.
4. A request for something the generator cannot build at all (for example an authenticated backend today) yields a clear plan to extend or a refusal to pretend, never a generic screen.

## Tests (no VM)
Prompt corpus (expense tracker, calculator, notes, habit tracker, login + API, photo app, an iOS request, a web request, ambiguous and contradictory prompts): platform, buckets, entities, screens, dependency flags. Traceability tests (claim without marker fails). Schema tests for the spec and for model replies (malformed, oversized, injected instructions). Mutation tests on the verifier. Model-assisted tests use recorded replies, so the suite runs offline and deterministically.

## Progress
* **Milestone 1 (capability catalogue and spec schema): done in code, unit-tested, no model, build or generator change.** `dist/engine.androidspec.js` (`Engine.AndroidSpec`): a 16-capability catalogue (detection, needs, generator support, evidence files, unsupported reason and planned phase, acceptance checks), the offline dependency allow-list, a typed spec schema and a strict validator that enforces the honesty rules (no implemented claim without source files and acceptance items; every unsupported capability reported; dependencies on the allow-list; references resolve; navigation graph reachable; hostile keys, oversized or path-like values refused). `Engine.Contract` reads the catalogue (an inline fallback remains, guarded by a drift test). Tests: `test/android-catalogue-spec.test.js` (94). Three deliberate mutations were caught.
* **Milestone 2 (rule-based platform classifier and spec builder): done in code, unit-tested, no model, build or generator change.** `dist/engine.androidspec.build.js`: `classifyPlatform` (android / ios / web / desktop / cross-platform / ambiguous / ambiguous-mobile / unknown; explicit evidence only; negations such as "not a web app" or "not for iOS" honoured; conflicts, a bare "mobile app" and no evidence become blocking questions, never a silent default) and `buildSpec` (a typed spec that passes `validateSpec`: entities, screens, a reachable navigation graph, rules, storage, dependencies on the allow-list, theme, one requirement per capability, every unsupported capability reported with the catalogue reason; text comes from the catalogue, so a request cannot inject content; the baseline list-screen capability is implemented only when the generator's real file list is supplied). `Engine.Contract` attaches the spec and report to Android contracts, carries platform questions into `blockingQuestions`, and its target detection now honours negation (it used to type "Android app, not for iOS" as iOS). Tests: `test/android-spec-builder.test.js` (84); three deliberate mutations were caught. Known limits: keyword rules (no model), entity and screen templates cover only the catalogue capabilities, a request can still be misread (for example "account" in a banking sense triggers authentication).
* Milestones 3 to 6 below are not started.

## Milestones inside A16
1. Capability catalogue and the spec schema (data only) + tests.
2. Rule-based platform classifier and spec builder (no model) with buckets.
3. Spec review UI/dialog text and the approval path (reuse the native-confirm pattern, fail-closed).
4. Verifier with traceability checks (works on today's generator output: it must report 9 of 9 unsupported for the trial).
5. Model-assisted spec refinement behind a schema and a lease, evaluated on the prompt corpus with the local models; measured quality and speed recorded.
6. Acceptance-item generation (JVM tests first).

## What A16 does not do
No new generator features (A17), no dependency expansion (A18), no database/auth/backend (A19), no repair loop (A20), no emulator test automation (A21), no release signing (A22). No build or emulator is run without approval.

## Risks and open questions
- A 9B model may not extract reliable entities and rules from vague prompts: keep rules first, ask the user questions, never guess silently.
- Keyword detection mislabels prompts (for example "share" or "account"); the catalogue needs negative examples and a review of false positives.
- `gpt-oss:20b` on CPU may be too slow for interactive use: measure before assigning it a role.
- Acceptance items written by the same model family share blind spots: prefer deterministic templates for known capabilities.
- The spec is only as good as the user's review: the approval screen must be short, plain and show what is missing first.

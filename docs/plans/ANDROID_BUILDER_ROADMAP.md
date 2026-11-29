# Android AI application builder: implementation roadmap (A16 to A23)

Status: **a plan, not features that exist.** Written after the A16 generator trial (`ANDROID_A16_GENERATOR_TRIAL.md`). Nothing here is built, and no step starts a build, Sandbox or emulator without the user's approval. The production release gate stays BLOCKED. The word "verified" is not used for results.

## Principles
1. **Reuse, do not rebuild.** Engine.Contract (request to requirements), Engine.Mobile (project files), the Dual-Brain controller and Ollama adapter (`electron/lib/dual-brain`), the native agent, the approval/ledger/Sandbox stack (A11 to A15), Model Studio approvals and the learning infrastructure stay the backbone. New code is glue, a component library, validators and a repair loop.
2. **No silent downgrade.** A requested feature is either implemented, partially implemented with the gap stated, or reported unsupported. The trial found the opposite today (see the trial report): a rule-based contract said "buildable, nothing unsupported" for a request of which almost nothing was built.
3. **The model proposes, deterministic code disposes.** Every model output passes validators (schema, path rules, dependency allow-list, forbidden APIs, signing/network scans) before it reaches a project. The model never gets filesystem, shell, network or deployment privilege (Dual-Brain rule); the host applies files after approval.
4. **Local and small.** Target: CPU-only, 32 GB RAM, one model resident at a time (the existing lease), no mandatory paid API. Measured on this PC: `qwen3.5:9b` Q4 about 6.7 GB resident, CPU-only. `gpt-oss:20b` (13.8 GB) is available but heavier. Plans must work with a 9B model and a 16k context.
5. **Untrusted by default.** Generated apps are untrusted code: built only in the Sandbox, tested in the emulator only after a separate approval (the emulator is not network-restricted: finding A8).

## Architecture (what plugs into what)
- **Spec stage.** Request -> `Engine.Contract.derive` (rules) and optionally an LLM pass -> a *typed app spec*: entities with typed fields, screens, navigation, features (search, filter, summaries, theme, ...), persistence, and an explicit `unsupported[]` and `assumptions[]` list. The spec is shown to the user and approved before generation. Brain A (planning) owns this stage.
- **Generation stage.** Spec -> `Engine.Mobile` component library (Kotlin, View-based, framework SQLite, no external dependencies unless the allow-list says so) -> small, per-file model fill-ins for domain logic and copy (Brain B, one file at a time to fit a small context). Deterministic templates produce everything structural.
- **Dependency and security stage.** Pinned allow-list with SHA-256 per artifact; the offline cache is rebuilt from the allow-list; project scan for signing, network and forbidden APIs (existing `policy.js` plus extensions).
- **Build stage.** The existing Sandbox pipeline (offline, host-audited mappings, ledger with provenance, reproducible debug mode).
- **Test stage.** JVM unit tests of the business logic generated with the code; emulator UI tests (Maestro or UI Automator) after a separate approval.
- **Repair loop.** Build or test failure -> a bounded, structured failure report (stage, code, first N error lines, never paths) -> Brain B proposes a patch -> validators -> user-approved rebuild. Hard limits: attempts, tokens, time.
- **Release stage (later).** Release signing with a user-owned key and AAB packaging, only through explicit approvals; the public test key never signs these.

## Phases
| Phase | Objective | Main work (reuse in brackets) | Exit evidence |
|---|---|---|---|
| **A15 completion** | Close critical Sandbox and evidence findings before running newly generated apps | done in this change: A1 (narrow mappings), A3/A4 (VM-gone wait, single-handle reads), A5 (last result in app data). Next: A2 labels, A8 emulator exposure, A6 cache authenticity, A13 ledger anchor, A9/A10 hand-off hardening | tests plus a live hostile run for each; independent review still required |
| **A16** | Natural-language Android generation that does not lie | typed app spec + `unsupported[]`; fix platform typing (Android, not web), entity extraction (no "native" entity), storage choice (SQLite, not Postgres); spec approval dialog [Engine.Contract, Intent] | capability matrix for the expense-tracker prompt shows every requirement as implemented, partial or unsupported, with no silent downgrade |
| **A17** | UI and UX generation | component library: Material 3 theme with dark/light, dashboard card, list with swipe actions, forms, dialogs, empty states, navigation (bottom bar / single activity + fragments), accessibility labels; design tokens in `values/` and `values-night/` [Engine.Mobile, engine.design/a11y] | generated screens render in the emulator (separate approval); screenshot evidence |
| **A18** | Dependency resolver and offline cache expansion | allow-list with pinned SHA-256 (fixes A6), resolver that proposes additions, cache preparation from the allow-list, per-dependency size and licence notes, verification-metadata for Gradle [sandbox-cache.js, cache-template] | an app using an allowed library builds offline; a library outside the list is refused with a clear message |
| **A19** | Persistence, authentication, backend | SQLite repository layer with migrations (framework API, no kapt); optional local auth (PIN/biometric via framework); backend/API client behind explicit approval and a network policy; no secrets in the project [engine.backend/auth as spec sources] | CRUD, migration and restart-persistence tests; auth flow tests; no network without approval |
| **A20** | Autonomous compile and repair loop | structured failure parser (Gradle/Kotlin errors to a bounded report), patch proposal in unified-diff form, validators, attempt budget, evidence log; Dual-Brain lease/handoff keeps one model resident [dual-brain, android-build/session] | a seeded failing project is repaired within the budget; failures stay failures |
| **A21** | Emulator and functional UI testing | generated UI test flows per feature (add, edit, delete, filter, summary, theme toggle), screenshots, logcat crash scan, result matrix per requirement [emulator.js, Maestro flow] | per-requirement pass/fail table; honest "not tested" entries |
| **A22** | Release signing and AAB | user-owned keystore handling (never in the repo or ledger), `bundleRelease`, signing config outside the project snapshot, release checklist, no use of the public test key | a signed AAB for a test key owned by the user; gate stays BLOCKED until independent review |
| **A23** | Prompt-to-application integration and acceptance | one guided flow with approvals at each trust boundary, resumable state, final report with evidence; human trial of the approval screens; independent security review | accepted acceptance suite on three different prompts; release gate decision by the user |

## Model-driven generation on a small local model (design notes)
- **Per-file generation**, each call with the spec slice, the file's interface, and a short list of already generated signatures (not full files). Cap about 2k output tokens per call; 16k context is enough.
- **Structured output**: files delimited by headers or JSON-lines; the host rejects anything outside the allowed paths and extensions (see the trial: the probe format worked or not as recorded in the trial report).
- **Constrained dependencies**: the prompt states the allow-list; a validator rejects any import or dependency outside it before a build is spent.
- **Template first**: structure, navigation, theme and data layer come from templates; the model fills *named slots* (validation rules, formatting, grouping logic). This keeps CPU generation time in minutes, not hours.
- **Speed budget**: Sandbox builds take 8 to 11 minutes each, so a repair loop is only practical with static validation first (a Kotlin syntax and resource linter on the host) and at most 3 to 5 rebuilds.
- **Memory budget**: 32 GB total: Windows plus the app plus one 9B Q4 model (about 7 GB) plus the Sandbox (6 GB) plus the emulator (about 4 GB) fits only if the model is unloaded (lease release) before the Sandbox/emulator start.

## Security work that gates running generated apps
1. A3/A4 (done in code, live test pending), A5 (done), A1 (live test passed once).
2. Before newly generated apps are built or tested: A8 (emulator reaches the host adb server) and A10 (package taken from the APK, not from the project) so a generated app cannot mislead the smoke test; A2 wording; A6 for the dependency policy.
3. Independent security review and a human trial of the approval screens remain required for the release gate.

## What this roadmap does not promise
No date, no claim that a 9B model produces correct apps, no claim of production readiness. Each phase ends with evidence the user can inspect, and with the failures kept in the record.

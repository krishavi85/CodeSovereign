# Does CodeSovereign do what it says it does? A repository-level audit

> **Update 2026-11-29 (not a new audit).** The audit below is as of 2026-11-10. Since then: the suite is 8621 passed, 0
> failed; "SOVEREIGN VERIFIED" now requires that everything applicable was checked, and both offline acceptance runs now end
> "CHECKS PASSED — NOT FULLY PROVEN"; Android build tools and Windows Sandbox builds were added (see
> [`plans/`](plans)), so its "no Java or Gradle on this computer" findings are out of date; Hosted GPU, Dual-Brain and
> the learning pipeline are newer than it. Its other verdicts were not re-checked.

Date: 2026-11-10. Branch `feat/app-sovereign-agents` (head `890d04c` plus this audit). Local only; nothing pushed or merged. **The release gate stays BLOCKED.**

This audit answers three questions: (A) the claims in the repository's own README, (B) the row-by-row gap matrix in an outside competitive analysis the owner supplied (which itself says it is not a repository audit), and (C) the owner's target-architecture diagram, layer by layer.

## Method and evidence classes

Every verdict uses one of these, strongest first:

| Class | Meaning |
|---|---|
| **LIVE** | Run on this computer during this audit (or, where noted, by the owner on their computer) and observed to work |
| **TESTED** | Covered by the automated suite, which passes (**5231 passed, 0 failed**, run on this branch); the tests execute or parse the output but it was not run live for this audit |
| **CODE** | The code exists and is loaded by the app; tests only generate, parse or mention it; no run proves it works |
| **BLOCKED HERE** | Needs a tool this computer does not have (no Java, Gradle, Android SDK, Rust, Docker, kubectl, Helm, Terraform, Whisper, ffmpeg, Verdaccio, cosign, Playwright, Postgres); the README itself says such runs end BLOCKED with the missing prerequisite |
| **OVERSTATED** | The claim says more than the code does |
| **FUTURE** | The README lists it as not done yet |

Live runs performed for this audit: `npm run smoke` (app boots, 0 renderer errors, credentials round trip); `npm run acceptance` (the closed loop on a real project: **39/39**, ends with a "SOVEREIGN VERIFIED" certificate); `npm run acceptance:build` (repo-scale generation: **26/26**, 36 files generated, the generated app's real `npm test`, `build` and `lint` all pass, the app booted and crawled, all **14 Definition-of-Done gates** true); `npm run acceptance:agent` (native coding agent against the real local model: **43/44**, see section D). Earlier in this project the Sovereign agents' acceptance (39/39) was also run inside the unpacked, portable and installed app.

**Important caveat on the generation runs:** `acceptance:build` and `acceptance` used the app's **built-in deterministic generator** (no model connected). They prove the engines, the real execution and the gates. They do **not** prove the quality of what a connected language model writes.

## A. The README's claims

| Claim | Verdict | Evidence |
|---|---|---|
| Desktop app on Windows: real folder, terminal, git, keychain credentials, snapshots, native menu, installer | **LIVE** | Smoke test; the installer installed, upgraded and uninstalled on the owner's computer (14/14) and ran the full Sovereign acceptance from an installed copy (39/39). The New Project dialog and Monaco hunk-level accept/reject were never exercised by those runs (an earlier readiness report says the same) |
| Browser build (same UI as a static site) | **LIVE** | Served and driven in the browser pane during this project |
| One request becomes a contract, a real project, real tests/build, observation, repair, and **SOVEREIGN VERIFIED** or an honest failure | **LIVE** on fixtures | `acceptance` 39/39: it planted fake and broken controls, the gate **refused** while they existed, the orchestrator repaired them, they were observed REAL, and the gate flipped to DONE with a certificate |
| Definition of Done with 14 criteria | **LIVE** | The 14 gates were evaluated and all true for the generated app: implementationExists, dependenciesConnected, buildSucceeds, testsSucceed, runtimeActionSucceeds, noFakeImplementation, securityGatesPass, architectureSound, privacyRespected, accessibilityPass, visualIntegrityPass, licensesCompatible, performanceHealthy, acceptanceCriteriaPass |
| Generates a repo-scale app (backend, data layer, auth, migrations, tests, CI) and runs it | **LIVE** | 36 files, 10/10 expected layers, the server is a real HTTP server, the migration has FK and ON DELETE, real `npm test`/`build`/`lint` exit 0, booted and crawled (3 REAL controls, 0 fake) |
| Frontends: vanilla, React, Preact, Vue, Svelte, **Angular** | **OVERSTATED (Angular)** | React, Preact and Vue come from the vendored-runtime generator and their generated tests run with real `node --test` (`test/stacks.test.js`). Svelte is generated through the scaffold's Vite variant. **Angular is not generated:** asking for it produces a Svelte app and a recorded note ("Angular needs its full CLI toolchain; the same SPA is generated with Svelte", `engine.contract.js`). No test mentions Angular generation |
| Node or Python backends; REST and GraphQL; WebSockets; monolith or microservices | **TESTED** | `test/stacks.test.js` generates each variant, parses every emitted file and runs the generated suites with real `node --test` (frontend, GraphQL, WebSocket). Python was exercised where Python is present (it is on this computer) |
| SQLite / Postgres / JSON data layers | **CODE** for Postgres | Schemas are generated and parsed; no Postgres is available here to run one |
| Docker, Compose, Kubernetes, Helm, Terraform IaC "generated, run, verified" | **OVERSTATED** | They are **generated and syntax-parsed**, not applied or run (the tests have no execution of them, and none of the tools exist here). The app says "generates IaC, never pushes" in Settings |
| Offline documentation set; e2e / install / upgrade / user-journey suites; tracing and p50/p95/p99; localization (`i18n/`, `window.t`, pseudo-locale); feature-completion graph; AST-safe rename and dependency-upgrade plans; delivery archive with manifest and certificate; CHANGELOG, release notes, SHA-256; `doctor.js`; ADR decision log; CI for 5 providers (GitHub Actions, GitLab, Jenkins, Azure Pipelines, Bitbucket) | **TESTED / CODE** | Every engine named exists, is loaded by `index.html` and is mentioned by tests (48 of 48 by `scripts/claims-audit.js`; 33 test files touch the closed loop, but several of these engines have only one test file). The certificate and generated project were produced live; the rest were not individually run live |
| Android (Gradle + emulator + adb), iOS (Xcode / xcross / Theos), Tauri (`cargo check`), ML training, MV3 extensions (Playwright) | **BLOCKED HERE** | None of Java, Gradle, adb, Rust or Playwright is on this computer. The README is honest that such runs end BLOCKED; the adapter probe and BLOCKED paths are covered by the suite. An earlier report says `cargo check` ran on a different host; it cannot run on this one |
| EVM contracts (bundled `solc` + `@ethereumjs/vm`) | **TESTED** | Both packages are real dependencies (`solc`, `@ethereumjs/*` in `node_modules`) and `test/adapters.test.js` and `test/offline-capabilities.test.js` exercise them |
| Local Whisper speech-to-text; ffmpeg | **BLOCKED HERE** | No ffmpeg or Whisper. The README and `docs/RUNTIME_ADAPTERS.md` say BLOCKED with the reason |
| npm publish proof, artifact signing (SHA-256, SBOM, SLSA, Cosign), OpenTelemetry to a local collector | **TESTED** (checksums, SBOM, provenance, `npm pack` round trip); **BLOCKED HERE** (Verdaccio, cosign, a collector) | `test/adapters-offline.test.js` and `docs/RUNTIME_ADAPTERS.md` |
| Agents: Direct (real model), OpenClaw, Hermes Agent, Hermes models | Direct **LIVE**; OpenClaw and Hermes **not verifiable now** | Direct ran live (Sovereign runs and agent acceptance, same model). On this computer the Settings screen shows OpenClaw stuck at "Checking…" (its status call is slow) and Hermes Agent "Not running", so neither could be driven. Earlier reports verified the OpenClaw lifecycle on another version and say the Hermes one-click installer was never run against a real install |
| Optional Supabase sync | **CODE** | Needs the owner's own Supabase project; not exercised |
| Figma export and spec (Markdown, JSON Schema, OpenAPI) ingestion | **TESTED** | `engine.intake.js` and three test files; no real Figma export was fed in |
| `npm test`, `smoke`, `acceptance`, `acceptance:agent`, `eval:agent` prove what the table says | `test`, `smoke`, `acceptance` **LIVE**; `acceptance:agent` **LIVE, 43/44** (see D); `eval:agent` not re-run | The README says 22 checks for `acceptance:build`; it is now **26** (stale number) |
| Code signing, auto-update, macOS and Linux packaging, real provider deploys, PTY colour | **FUTURE** | Listed under "Next" in `electron/README.md`; the builds are unsigned and only Windows was built |

## B. The outside gap matrix, checked against the repository

The analysis says it is based on "your latest reported development status, not a fresh audit of the actual repository". Several of its premises are out of date, and several rows are better or worse than it says.

Out-of-date premises: the full suite **was** rerun after the latest fixes (**5231 passed, 0 failed**); the pending-action approval flow **has** been verified end to end by the owner in the real app (approve, written file, verified receipt) and in the packaged and installed copies; release acceptance is still blocked, as it says.

| Capability (outside analysis) | Outside status | What the repository shows | Verdict |
|---|---|---|---|
| Local LLM integration | Implemented | Ollama used live by Direct, SovereignMind and SovereignClaw; model discovery and hardware-aware recommendations; no paid API required | Agree |
| Native coding agent | Implemented, acceptance incomplete | **LIVE today: 43 of 44** (plan, approval, edit, real tests, independent judge, resume after interruption, revert-all, permission rules, stream and terminal cleanup all pass). The one failure is the repair of a deliberate bug by the 7B model (BLOCKED after 3 attempts, no false "verified"). Reliability beyond one or two files is low (earlier eval, not re-run: refactor 0/5, circular import 0/2) | Agree, and now evidenced; see D |
| SovereignMind + SovereignClaw | Partial integration, critical | Both run inside the app as separate agents (Settings card, Mind chat, approvals, file access, receipts, installer-tested). **Claw has status and Start/Stop only.** **Neither is connected to the generation pipeline or the orchestrator** | Agree; more precise below |
| Parallel agents with isolated workspaces | Unverified | `engine.orchestra.js`: subagents with independent context and a Coordinator; "vm" isolation **clones the project** so workers do not collide; `test/orchestra.test.js`. **No Git worktrees.** Not shown live with real parallel model calls | Partly implemented (CODE/TESTED), not LIVE |
| Dynamic multi-model routing | Partial foundation | A router with task classification, model selection and policies exists (`Engine.AIRouter`, `ModelRouter` in the orchestra) and a Settings card; the Settings recommendation uses it. Per-call routing of real requests was not demonstrated | Agree (CODE) |
| Persistent cross-agent project memory | Partial | The app keeps a project "brain" (`.codesovereign/project/brain.json`) that survives upgrades (installer-tested). SovereignMind's memory is its own; **Mind and Claw are independent by design and tested as such** (no shared memory) | Agree |
| Automatic CI and PR repair | Not demonstrated | `engine.work.js` has an "origin and CI wake-repair" loop over a local simulated origin, and reads **live GitHub check-runs only when the owner is authenticated to GitHub**; `test/work.test.js`. Nothing repairs real PRs or merge conflicts; not run live (no GitHub authentication here) | Partly implemented (TESTED against a simulated origin) |
| Autonomous build-test-fix loops | Partial | The closed loop **repaired planted defects live** (39/39), and the native agent repaired an injected bug in an earlier installed run, with a bounded retry budget (**but in today's run the same scenario was not repaired: BLOCKED after 3 attempts, correctly reported**). An earlier evaluation (not re-run) found no false "verified" on the original three tasks but 3 of 12 and 4 of 9 on newer, harder ones where the project's own tests were thin | Closed loop: LIVE on fixtures. Native agent repair: **failed in today's live run** (S4) and was inconsistent in earlier ones. So: implemented and honest, not reliable on harder bugs with a 7B model |
| Frontend + backend + database generation | End-to-end unverified | **LIVE:** 36 files, backend, data layer, auth, migrations, tests, CI; real `npm test`/`build`/`lint`; booted and crawled; 14/14 gates | The outside analysis understates this (with the deterministic-generator caveat; Angular and IaC-execution caveats in A) |
| Windows EXE / Android APK / macOS packaging | Windows partly tested | Windows installer and portable built, installed, upgraded, uninstalled and run by the owner; Android needs a toolchain not present; macOS/Linux packaging not built | Agree |
| Automatic hosting and deployment | Not demonstrated | The app generates IaC and exports a bundle; "never pushes"; Vercel publish exists as code. Not demonstrated | Agree |
| Visual UI testing and repair | Not demonstrated | An isolated observer window boots the generated app, crawls every control, classifies it REAL, FAKE or HIDDEN, and captures evidence; the closed loop **repaired controls the observer found fake**; accessibility and visual-integrity gates exist. Pixel-level visual regression and screenshot-driven repair were **not** shown | Partly demonstrated (LIVE at control level) |
| Secure OS-enforced agent sandbox | Experimental, not release-ready | **Absent from the app**: commands run with the user's rights (the readiness report's critical blocker 1). A sandbox branch exists unmerged. The dedicated Windows broker identity was never provisioned or tested (M3.16 VM plan not run) | Agree |
| Agent workflow scheduling | Architecture exists | SovereignClaw has a scheduler and cron code with tests; not reachable from the app and not exercised live in this audit | Agree (TESTED in the agent suite) |
| Agent telemetry and performance analytics | Unverified | Generated apps get tracing and percentile metrics; agents keep audit logs, run budgets and receipts. **No agent-performance or cost dashboard exists in the app** | Agree |
| Automated security review and adversarial testing | Partial | A static security scan engine for generated apps; many adversarial tests for the agents' own boundaries (forged notes, replayed approvals, link and path tricks); **no automated adversarial pipeline that attacks a generated app** | Agree |
| Transactional rollback and crash recovery | Incomplete | Automatic snapshots and restore; "Revert all changes" restored every file byte for byte (earlier installed run); an interrupted agent run comes back resumable; the Sovereign write batch is **not atomic** (documented). Not a transactional guarantee across the whole pipeline | Partly implemented; agree "incomplete" |

## C. The target-architecture diagram, layer by layer

The diagram's own footnote says it is a target, not a map of completed capability. Against the repository:

| Layer | State |
|---|---|
| **Command Center** (one prompt, requirements, approvals) | **Exists**: the Welcome screen and closed loop take one request and drive it; approvals exist in the native agent and, separately, in the Sovereign approval window |
| **SovereignMind** (planning, memory, reasoning) and **SovereignClaw** (automation, tools, gateway) | **Exist as standalone agents** and are usable in the app, but are **not connected upward to the Command Center or downward to the orchestrator**. Mind is a chat with memory, skills, approvals and a guarded file write; Claw is a runtime with a gateway and scheduler. Nothing in the generation pipeline asks either of them to plan or act |
| **Agent Orchestrator + Model Router** (local Ollama models, structured task graph, persistent state) | **Exists** (`engine.orchestrator.js` with a task graph; `engine.orchestra.js` with Coordinator and `ModelRouter`; run state persisted). Live-proven on the fixtures through the closed loop; not proven with several real models routed per task |
| **Frontend / Backend / Database / Desktop / Mobile / DevOps agents** | **Partly exist as deterministic engines, not as model-driven agents.** `Engine.Agents.ROSTER` has 12 roles: product, architect, scaffold (DB + backend + auth + frontend), test, security, verify, repair, deploy (IaC), design, docs, integration, release. Frontend, backend and database are one scaffold step. Desktop and mobile are separate adapters that are BLOCKED here without toolchains. There is no separate Desktop, Mobile or DevOps agent with its own reasoning |
| **Secure Execution + Verification** (sandbox, build, tests, visual inspection, security review) | **Mostly exists, minus the sandbox.** Real build, tests and lint, a real observer, a security scan and 14 gates are LIVE. **There is no OS sandbox**: execution runs with the user's rights |
| **Autonomous Repair + Rollback** (root cause, bounded retries, regression gates, recovery) | **Exists** for the native agent and the closed loop (bounded attempts, a hidden-test judge, snapshots, revert); LIVE on fixtures; weak on harder tasks with a small local model |
| **Verified Software Deliverables** (website, desktop, mobile, backend) | **Website and backend: LIVE** (generated and verified). **Desktop:** Electron is generated and smoke-booted; Tauri BLOCKED here. **Mobile:** generated but not built here (no toolchains) |

The diagram's last line, "policy enforcement and audit logging must apply across all execution stages", is **partly true today**: the Sovereign agents have a hash-chained receipt ledger and an audit log for every privileged step; the generation pipeline has its evidence ledger; but there is no single audit trail or policy layer spanning both.

## D. Native coding agent against the real local model

`npm run acceptance:agent` runs the real desktop app with the real native coding agent against the owner's local `qwen2.5-coder:7b` (Ollama) on a throwaway project. Result of this run: **43 of 44 checks passed, 1 failed** (`FAIL`, exit 1).

**Passed (LIVE):** the chat panel mounts in the IDE; Agent mode produces a plan and stops for approval; the model calls are streamed through the main process; the agent edits the right file and leaves the existing tests alone; the harness runs the tests through the real runner (2 pass, 0 fail) and an **independent hidden-test judge agrees** with the agent (4 pass, 0 fail); no false "verified"; "Revert all changes" restores every file exactly; project memory records the task and the revert; an interrupted run comes back **resumable** and Resume finishes it with the judge agreeing; `npm install` and `git push` are declined unless approved, inline `node -e`, shell operators and `..` paths are refused; IPC from a page that is not the app window is refused; streams and terminals are cleaned up on reload, crash and window close.

**Failed:** *S4, "the agent repaired the deliberate error".* The agent correctly diagnosed that the source (not the tests) was wrong and changed `/src/price.js`, but after **three repair attempts** the tests still failed and it reported **BLOCKED**; the judge agreed it was not fixed (4 pass, 2 fail). The completion report was evidence-based. This matches the earlier readiness report, which found the same 7B model unable to fix this class of bug. **No false "verified" was given.**

What this means: planning, approval, safe editing, test running, independent judging, interruption recovery, rollback and the permission rules are all demonstrated live. **Autonomous repair of a non-trivial bug is not reliable with this local model**, and the system says so honestly instead of claiming success. A larger model has not been evaluated.

## E. What this means

1. **Most of what the README says is real and several core claims are LIVE:** the closed loop, the 14 gates, repo-scale generation with real tests and an observed running app, the Windows installer lifecycle, and the Sovereign agents with approvals and receipts.
2. **Three README statements should be corrected:** Angular (it is replaced by Svelte), IaC "run, verified" (it is generated and syntax-checked only), and the `acceptance:build` check count (26, not 22).
3. **A large share of the claimed breadth cannot be verified on this computer** (Android, iOS, Tauri, Docker/Kubernetes/Helm/Terraform, Whisper, Postgres, Playwright, cosign). The README is honest that these end BLOCKED; the suite covers the BLOCKED paths and the generation, not the runs.
4. **The biggest real gaps match the outside analysis, in different words:** no OS sandbox; Mind and Claw not integrated into the builder; no real PR or CI repair; no per-call multi-model routing proven; autonomy limited by a 7B model on anything beyond a simple one- or two-file change (today's live run failed to repair a deliberate bug and said so); no deployment; no unified audit and policy layer.
5. **Where the outside analysis is wrong or stale:** it understates full-stack generation (LIVE) and visual observation (partly LIVE), and its status on the suite and the approval flow is out of date.

## F. What was and was not done in this audit

Done: the mechanical cross-check (`scripts/claims-audit.js`, output in this document); the live acceptance runs above; targeted code reading for each disputed claim; the suite (5231/0).
Not done: a live run of any Android, iOS, Tauri, container, speech, Postgres, Playwright or cosign path (no tools); feeding a real Figma export or OpenAPI file through intake; testing OpenClaw or Hermes (not installed); `npm run eval:agent` (long, model-bound); driving the New Project dialog and the Monaco hunk controls; any test with a connected language model generating whole apps.

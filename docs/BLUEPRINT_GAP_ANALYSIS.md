# Blueprint gap analysis

> **Dated analysis.** Parts have changed since: `Engine.UltraMode` was removed, and "SOVEREIGN VERIFIED" now requires that
> everything applicable was checked (otherwise "CHECKS PASSED — NOT FULLY PROVEN"). Ratings below were not redone.

Measures the current codebase against the two blueprints:

- `CodeSovereign_GodMode_Master_Blueprint.docx` — 72-section "everything it must do"
- `CodeSovereign Universal Prompt-to-Application Build Flow.docx` — the 20-stage pipeline

**Ratings:** ✅ real · 🟨 partial (works but shallow / not wired as a gate) · 🟧 stub (UI or plan only, no execution) · ⬜ missing.

**Note (post-removal):** `Engine.UltraMode`, its rail entry, its acceptance
harness, and the "Build with Ultra Mode" button were removed from the running
app — see `docs/ACCEPTANCE.md`. It never called the same generation path the
Agent screen uses and produced a fixed template regardless of the prompt. The
entries below that reference Ultra Mode describe the pre-removal state and are
now historical; the shared engines it sequenced (`Engine.Contract`,
`Engine.Scaffold`, `Engine.Ledger`, `Engine.DoD`, `Engine.Orchestrator`, …)
remain in place and are still exercised directly by `npm run acceptance`.

---

## 0. State of the app — honest standing

The core thesis (**verified outcomes, not files**) is **done and proven**: one
prompt → contract → plan → generate → run in the right runtime → observe →
repair → 14-criterion Definition-of-Done → `SOVEREIGN VERIFIED` / `PARTIAL` /
`BLOCKED` / `FAILED`, all offline, all evidence-backed. Four acceptance harnesses
(`node test/run.js` 1032, `acceptance` 38, `acceptance:build` 26,
`acceptance:ultramode` 68) prove it end to end in the real Electron renderer.

The last several sessions closed the breadth items from the blueprint's own
list: **§43-46** ops depth (tracing / crash capture / p50-p95-p99 / memory-leak
gate), **§49** documentation factory, **§19/20** the single delivery archive,
**§19** e2e / install / upgrade test generation, **§65** user-journey testing,
**§48** localization, **§60/§62** safe-refactor + dependency-upgrade engines,
**§63-64** the feature-completion graph + builder, **§11** Figma/HTML design
input, **§57-58** the ADR decision ledger, **§67-68** the zero-mock gate + the
cross-gate certificate. Each ships as one `dist/engine.*.js`, wired into
`Sovereign.analyze()`, and folded into the delivery archive.

**At / near 100% for the core loop:**

| Area | Where it landed |
|---|---|
| Proof engine (contract · ledger · DoD · certificate · ADR ledger) | **14 gates** — the 8 core + **architecture/layering** (`engine.archrules.js`), **privacy/PII** (`engine.privacy.js`), **WCAG accessibility** (`engine.a11y.js`), **visual integrity** (`engine.visualcheck.js` — multi-breakpoint render), **licence compatibility** (`engine.depintel.js`), **performance health** (`engine.perfcheck.js` — p95 + memory-leak); zero-mock + no-fake enforced; every consequential + rejected choice recorded as an ADR (`engine.decisions.js`) |
| Repo-scale generation | Node **and** pure-stdlib Python backends; vanilla / React / Preact / Vue / Svelte / Angular frontends (vendored VDOM); GraphQL executor; RFC 6455 WebSockets; monolith **and** microservices (gateway + per-domain services + compose) |
| Deployment IaC | 10 targets — docker · compose · **kubernetes** · **helm** · **terraform** · fly · render · railway · vps · static (does not push — needs creds, by design) |
| Ops | every generated backend: `/healthz` · `/readyz` · `/metrics` (Prometheus — now with p50/p95/p99 latency, error + crash counters, heap gauge) · JSON access logs · **per-request tracing** (`x-trace-id`, span timings, `/debug/traces`) · **crash capture** (`uncaughtException`/`unhandledRejection` → `logs/crashes/`) |
| Cross-platform packaging | Windows NSIS + portable · **macOS dmg/zip (x64+arm64)** · **Linux AppImage+deb** — CI jobs on native runners |
| **Runtime-adapter targets** | **native Android** (real APK + headless emulator), **native iOS** (staged: source + static universal, build/sim via Xcode/xcross/Theos), **EVM contracts** (bundled solc + local chain — compile/deploy/transact/assert), **ML training** (real PyTorch run + checkpoint + metric). A missing host runtime → `BLOCKED <REASON>` / `PARTIAL`, never "unsupported" |

The offline-capability plan closed the rest with **local / self-hosted proof
targets** — a capability is not "unsupported" just because a hosted service is
absent:

- **Audio → transcript** — `engine.audio.js` routes to a local Whisper
  (whisper.cpp / faster-whisper via `ffmpeg`); missing binary/weights →
  `BLOCKED <REASON>` + the install command, never unsupported.
- **Screenshot → component tree** — `engine.vision.js` is a real offline CV
  pipeline (canvas connected-component region detection → bounding boxes →
  classification → containment tree → layout graph → HTML reconstruction), with
  the palette/band heuristic as fallback. Full model-grade inference still wants
  a multimodal model; the offline path is genuine, not a stub.
- **npm publish** — `engine.registry.js` proves `npm pack` → clean-consumer
  install → `require()` for real (Verdaccio for the full local-registry path).
  `npmjs.com` publish stays `BLOCKED_CREDENTIAL_REQUIRED`.
- **Artifact signing** — `engine.signing.js` produces SHA-256 checksums + an
  SPDX-2.3 SBOM + SLSA provenance with no tool; `cosign sign-blob`/`verify-blob`
  when the binary is present. GitHub-release upload stays token-gated.
- **OpenTelemetry** — `engine.observability.js` wires a dependency-free OTLP/HTTP
  exporter + a ready collector config/compose; the adapter sends a probe span
  and confirms it lands. `/debug/traces` + `/metrics` + `logs/crashes/` are the
  always-on local record. Self-hosted Sentry is an optional deep adapter.
- **Native desktop** — `engine.desktop.js` generates a real Tauri (Rust core +
  `cargo check`/`cargo test`) or Electron (headless boot smoke + electron-forge)
  project; the packaged build is `BLOCKED <TOOL>_REQUIRED` when the toolchain is
  absent.
- **Browser extension** — `engine.extension.js` generates MV3 (WXT / Plasmo /
  plain), static-validates the manifest, builds (a store-only zip needs
  nothing), and drives the unpacked extension via Playwright + Chromium.

Genuinely still credential-gated (the plan agrees): the *final external publish*
step — `npmjs.com`, a signed GitHub Release, a hosted Sentry/APM account.

The blueprint's own guidance (§ "Recommended Build Priority") is to
**deepen the loop around the proof engine, not chase the 68 framework features** —
which is what the last several sessions did.

---

## 1. The thesis — what actually makes it unique

Most AI builders stop at *prompt → files*. This codebase already has the one
thing they lack and the blueprint calls the "defining differentiator": a **real,
offline, evidence-based verification substrate**.

| Already real and rare | Where |
|---|---|
| Runs the user's project for real — `npm test / build / lint / typecheck` through a trust-gated proc bridge, structured evidence per gate | `electron/lib/proc.js`, `dist/desktop/desktop-exec.js`, `.sovereign/execution-evidence.json` |
| Drives the *running* app in an isolated window, crawls every control, classifies each **REAL / MOCK / BROKEN / SKIPPED** | `electron/lib/observer.js`, `dist/desktop/desktop-observe.js`, `.sovereign/runtime-trace.json` |
| Aggressive simulation / fake-feature detection (~20-rule signal table + intent inference) | `dist/engine.mockscan.js` |
| Repository-scale AST + connection graph + drift fingerprint | `dist/engine.ast.js`, `dist/engine.sovereign.js` |
| Autonomous repair loop with checkpoint + rollback + level verification | `dist/engine.recovery*.js` |
| Persistent project memory + interaction-traceability matrix | `.sovereign/` file set |
| **End-to-end acceptance proof** the eight engines work together | `electron/acceptance.js`, `docs/ACCEPTANCE.md` |

**What the blueprint says uniqueness still requires** (its own P0 list, § "Recommended Build Priority"):

1. Product Contract + Requirement DAG — turn intent into explicit, testable requirements with dependencies
2. Evidence Ledger — every PASS/FAIL claim traceable to a test / runtime observation / file / artifact
3. Ultra Mode coordinator — one closed loop: plan → implement → run → observe → repair → re-verify
4. Definition of Done — block "complete" when code exists but runtime behaviour is absent

All four now exist as a first vertical slice — `dist/engine.{contract,ledger,dod,orchestrator}.js`,
proven end-to-end by the acceptance run (`docs/ACCEPTANCE.md` §8): the DoD gate
refuses a fixture with planted MOCK/BROKEN controls, the orchestrator generates
the real slices, and the gate flips to **SOVEREIGN VERIFIED**. What remains is
breadth — richer generators, an LLM-driven front end, and P1–P3 below. The
uniqueness play stays the same: deepen the loop around the proof engine, **not**
chase the 68 framework / platform features.

---

## 2. Capability matrix — blueprint

### A. Product & Architecture (§1–5)

| § | Capability | State | Notes |
|---|---|---|---|
| 1 | Universal project creation (every surface) | ✅ | `Engine.Scaffold` generates a complete full-stack **web** repo from the contract; the runtime-adapter path (§70b) generates + verifies **native Android**, **native iOS** (staged), **EVM contracts**, **ML training**, **native desktop** (`engine.desktop.js` — Tauri: Rust core + `cargo check`; Electron: headless boot smoke + electron-forge) and **browser extensions** (`engine.extension.js` — MV3, WXT / Plasmo / plain, static-validated + Playwright load-unpacked). **One generator path**: the "Build" button (`Engine.Agent.run`) now derives a contract and, for any real web app (≥2 entities, or auth / background jobs, or ≥8 requirements), scaffolds the full repo via the same `Engine.Contract → Engine.Scaffold` path Ultra Mode uses. Only a genuinely trivial single-artifact request (a timer, a calculator, a chart — no entities, no backend) falls back to the flat-SPA templates in `engine.js` `_plan`. |
| 2 | Intent engine | ✅ (text) | `dist/engine.intent.js` `Engine.Intent.resolve()` — **model-first**: when a provider is connected the model reads the request and returns a structured understanding (typo-corrected text, project goal, application category, target platforms, actors, capabilities, an **entity-model hint**, decisions still owed, design language). The rule-based `Normalizer` + `Classifier` always runs as the backbone — the model can only *refine* the fuzzy fields, never remove a safety or stack decision. `Engine.Contract.deriveFromPrompt` consumes it (`contract.intent.source` = `model+rules` / `rules`; the model's data model, deduped + typed, feeds the entities). Deterministic + offline with no key. `test/stacks.test.js` §15. **Non-text intake**: `dist/engine.intake.js` (`Engine.Intake`) parses an attached **Markdown spec / JSON Schema / OpenAPI** doc → entities (from "Data model" sections + tables + `properties` / `components.schemas`), requirements (must / shall / should sentences), API routes (from prose or `paths`); `deriveFromPrompt({ documents })` distils it into the prompt **and** injects its entities as an explicit hint that overrides rule inference. `test/intake.test.js` (12 checks). |
| 3 | Requirement completeness (requested→implied→missing→verified) | ✅ | `engine.requirements.js` — 13 domain packs, archetypes, contradictions, weighted scoring, progressive questions, **plus `verificationRecord()`**: one durable per-requirement record tying the contract to the Evidence Ledger — each requirement carries its **origin** (requested / implied), its machine-checkable criteria + the **evidence ref** behind each, a **status** (verified / partial / failing / unmet / unverified) and a last-checked timestamp; **missing** = domain-implied checklist items with no matching requirement and no code; a bounded coverage **history**. Written to `.sovereign/requirements-verification.json`, run in `Sovereign.analyze()`, shown as the "Requirements — verification record" panel. `test/spec-hardening.test.js` §3. |
| 4 | Autonomous architecture engine | ✅ | The **contract** is the architectural model that drives generation: entities → a data layer + per-entity service modules; journeys/api-table → routes; auth/jobs/websocket/microservices → the corresponding infra. `Engine.Scaffold.specFromContract` emits exactly that layered repo. The layering **rules** are then enforced (`Engine.ArchRules` → the DoD `architectureSound` gate) and each layer's connection is verified end to end (`Engine.Wiring.trace`). `engine-universal.js` still produces the client/gateway/backend/data component object + `architecture.md` for the Universal composer. |
| 5 | Full repository generator | ✅ | `dist/engine.scaffold.js` — a spec → a **complete, runnable, tested** dependency-free full-stack repo: backend + data layer + SQL migrations + auth + frontend + unit/integration tests + build/lint/migrate scripts + CI + Dockerfile + `.env.example` + README. Proven by `npm run acceptance:build` (generate → analyze → **real npm test/build/lint** → observe → DoD **SOVEREIGN VERIFIED**, 26/26). Wired into `Engine.Orchestrator` (`task.scaffold`). **Stack breadth** (all verified by generating → running → observing, `test/stacks.test.js`): React / Preact / Vue / Svelte / Angular component frontends via a vendored ~220-line VDOM+hooks runtime, no build step (`engine.frontends.js`); a pure-standard-library **Python** HTTP backend — `http.server` + `sqlite3` + `hashlib.scrypt` + `unittest`, no pip (`engine.pybackend.js`); a zero-dependency **GraphQL** executor — queries + mutations + args + variables + nested selections (`engine.graphql.js`); a real **RFC 6455 WebSocket** server (`engine.realtime.js`); **microservices** — an API gateway + one HTTP service per domain resource + `docker-compose.prod.yml`, with a generated test that boots every service on real ports and round-trips a request through them (`engine.microservices.js`). `specFromObjective()` uses `Engine.AI` for the data model when connected. |

### B. Execution & Runtime Truth (§6–9)

| § | Capability | State | Notes |
|---|---|---|---|
| 6 | Real execution engine (install/lint/typecheck/test/build/run + evidence) | ✅ | `runEvidence()` + proc bridge. Missing: `install` and `run/serve` as recorded gates; artifact packaging as a gate. |
| 7 | Runtime truth engine (enumerate + exercise + classify controls) | ✅ | `observer.js` crawl → REAL/MOCK/BROKEN/SKIPPED/DISABLED/HIDDEN. Missing: API/IPC/workflow-transition exercising; "every production control must have an observable effect" as a **release gate**. |
| 8 | Simulation / fake-feature detection | ✅ | `engine.mockscan.js`. Missing: wired as a hard **Zero-Mock release gate** (§67). |
| 9 | AST & semantic code intelligence | ✅ | `engine.ast.js` (acorn) + connection graph. |

### C. UI, Backend & Data (§10–16)

| § | Capability | State | Notes |
|---|---|---|---|
| 10 | Dependency intelligence (compare / abandoned / vuln / license / dedupe / safe-upgrade) | ✅ | `dist/engine.depintel.js` — over `package.json` + `package-lock.json` (+ `requirements.txt`): **abandonment** (a bundled table of ~25 superseded/sabotaged packages → the modern replacement: `request`→fetch, `moment`→dayjs, `node-sass`→sass, `colors`/`faker`→safe forks…), **duplicate/conflicting major versions** across the resolved tree (`npm dedupe`), **known-vulnerable pins** (a bundled advisory table for the common ones; `npm audit` in CI is authoritative), **safe-upgrade** (semver-aware: in-range vs a major bump). `analyze()` → `.sovereign/dependency-intel.json` + `dependency-report.md`; runs in `Sovereign.analyze()`. `test/stacks.test.js` §14. |
| 11 | UI generation from prompt / screenshot / Figma / wireframe | ✅ | `dist/engine.design.js` (`Engine.Design`) + `dist/engine.vision.js` (`Engine.Vision` — a real offline CV pipeline: connected-component region detection → bounding boxes → classification → containment component tree → layout graph → HTML reconstruction, feeding the render-and-compare loop via `Engine.VisualCheck.fidelity`). `ingest({kind, …})` normalises a reference design into a **design spec** (sections, components, colour/type/spacing tokens, text): **Figma frame JSON** — the user's own export, no API token, no network — parsed to viewport + component roles (button/input/nav/card from layer names) + tokens from fills/`style`/`cornerRadius`; **HTML/CSS markup** — sections + `<button>`/`<input>` + tokens from inline CSS. `applyTokens()` writes `public/design-tokens.css` (CSS custom properties) which the scaffold now links; `design-language.json` feeds the contract + `Engine.VisualCheck`. **Screenshot** → the image is stored as the visual-fidelity reference (so the built UI is pixel-diffed against it) **and** an offline pass runs — an offscreen-canvas colour histogram → dominant palette + a row-luminance banding → coarse layout sections (header / section / footer as % of height). Result: `PARTIAL` offline (palette + bands + `design-language.json`), `READY` when a multimodal model is connected (`Engine.Design.analyzeScreenshot()` for full inference), reason `VISION_MODEL_REQUIRED` names the missing capability — never silently dropped. Proven in a real browser (a synthetic 3-band image is segmented exactly). `analyze()` → `.sovereign/design-spec.json` + report. `test/design.test.js` (19 checks). |
| 12 | Visual validation (render → inspect clipping/overflow/contrast) | ✅ | `dist/engine.visualcheck.js` + `observer.visualProbe()`. The observer renders the running app at **mobile (375) / tablet (768) / desktop (1280)**, measures every element's box + computed style, and reports: page horizontal overflow, elements past the viewport edge, content clipped by `overflow:hidden`, covering fixed/sticky overlays, off-screen text, **zero-size interactive controls**, computed **contrast** below AA — with a screenshot per breakpoint. A static layer (no renderer) catches `overflow:hidden` on html/body, fixed pixel widths ≥ 500px, 100vw×100vh z-indexed overlays, missing viewport meta. `analyze()` → `.sovereign/visual-findings.json` + `visual-report.md`; new DoD criterion `visualIntegrityPass` — a **critical** defect (whole-page overflow, zero-size control, full-screen overlay) blocks release. `test/stacks.test.js` §13. |
| 13 | Screenshot fidelity mode | ✅ | `Engine.VisualCheck.fidelity(a, b)` — pixel diff of two PNG data URLs (offscreen canvas) → `{ changedPixels, ratio }`. `observer.visualProbe()` captures the reference set; a re-run compares. Used for "did the repair change the layout" and drift checks. |
| 14 | Backend builder (routes / services / validation / error handling / async infra) | ✅ | `dist/engine.backend.js` — real zero-dep HTTP server: routing table, JSON body parsing, per-entity CRUD service layer, ownership scoping, structured errors, static serving, in-memory rate limiter (120/min/IP → 429). `dist/engine.jobs.js` — durable job queue (`enqueue`/`claim`/`complete`/`fail`, 5 attempts, exponential backoff, dead-letter), a polling worker (`src/worker.js`, dispatches `src/jobs/<type>.js`), and an SSE hub (`src/events.js`, `/api/events`). `Engine.Scaffold` emits all of it + a passing `test/worker.test.js` when `spec.jobs`. **Not yet**: websockets (SSE only), uploads/payments/webhooks. |
| 15 | Database architect (schema / migrations / constraints / indexes / query analysis / N+1) | ✅ | `dist/engine.schema.js` — entity model → real SQL migrations (CREATE TABLE, FK + `ON DELETE`, `CREATE [UNIQUE] INDEX`, up+down) + a schema-enforcing data layer (types, required, max, defaults, auto-inc, FK existence, unique indexes, cascade delete) + N+1 / missing-FK-index analysis. JSON-backed for portability; the SQL is the real artefact for Postgres. |
| 16 | Auth & authz engine (password + RBAC + sessions + tenant scoping) | ✅ | `dist/engine.auth.js` — a real auth module: scrypt hashing (`node:crypto`, timing-safe), opaque session tokens, `requireAuth` / `requireRole`, per-request user, first-user-is-admin, a login/register UI. **Methods beyond password**, switched on by the contract (`contract.supportedStack.authMethods` from prompt keywords): **MFA** — RFC 6238 TOTP (`node:crypto` HMAC-SHA1) + one-time backup codes; login is incomplete until a valid code is supplied (`401 code:MFA_REQUIRED`). **OAuth** — server-side Authorization Code + PKCE for google / github; client id/secret from the environment only (a route with no secret answers `501` naming the exact env var). **Passkeys** — WebAuthn/FIDO2 with a bundled dependency-free CBOR decoder; registration stores the COSE public key, login verifies the assertion signature (ES256/RS256) with `crypto.verify` + a clone-detection counter check. **Authorization**: the generated REST services + routes now reject IDOR — an owned resource requires auth for list/get-by-id, a non-admin only sees/edits their own rows, cross-user access → `403`, anonymous → `401`. `test/authz.test.js` (9 checks) boots the generated server and runs the attacks for real (IDOR read/list/modify/delete, forged token, TOTP enforce, OAuth credential-gate, passkey challenge). |

### D. Security, Testing & Recovery (§17–24)

| § | Capability | State | Notes |
|---|---|---|---|
| 17 | Product security scanner (injection / XSS / CSRF / SSRF / secrets / headers / CORS / deps) on the *product* | ✅ | `dist/engine.security.js` — product security scanner over the workspace source: SQL/command injection, XSS (`innerHTML`/`document.write` with dynamic data), path traversal, hardcoded secrets (GitHub/OpenAI/Slack/AWS/PEM/JWT/credential literals), `eval`/`new Function`, weak crypto (md5/sha1, `Math.random` for security values), wildcard CORS, insecure cookies, committed `.env` values, **unauthenticated mutating routes**, missing rate limiting. `scan()` → `score = 100 − high·20 − medium·7 − low·2` → `.sovereign/security-findings.json` + `security-report.md`, folded into `decision-state.json`. Runs inside `Sovereign.analyze()`; `Engine.DoD` reads `bySeverity.high` as the authoritative security gate. `electron/SECURITY.md` still covers the shell's own IPC surface. |
| 18 | Privacy engine (sensitive-data flow, retention, export) | ✅ | `dist/engine.privacy.js` — PII / data-protection scan over the generated workspace: secrets or whole request bodies in logs, personal data or credentials in a query string, a credential field serialised into a response, an unsanitised user row returned where the model has a `passwordHash` column, sensitive identifiers (SSN / card / passport) stored as plain columns, server-side data egress to a third-party host, a user model with no erasure path, a PII-collecting product with no consent surface. `scan()` → `.sovereign/privacy-findings.json` + `privacy-report.md`. Runs in `Sovereign.analyze()`; HIGH findings fail the `privacyRespected` DoD criterion. |
| 19 | Testing factory (autogenerate unit/integration/e2e/a11y/install/upgrade/recovery tests) | ✅ | `dist/engine.testgen.js` — reads the open project's route table + schema + interaction inventory and writes real `node:test` files that `runEvidence()` executes: one API-contract test per endpoint, a chaos suite (§20), an a11y suite, **`test/e2e.test.js`** (a full user journey — health/ready → register → login → `me()` → create → list-contains → read → update → delete → 404 → logout → session dead, run against the booted server on the ref-free root resource), **`test/install.test.js`** (required npm scripts present, zero runtime deps, a clean checkout migrates + boots + `/healthz`+`/readyz` green, migrations idempotent), **`test/upgrade.test.js`** (seed a row on the "old" version → re-apply migrations → the row still stored **and** still served over HTTP). All proven green against a real generated server in `test/stacks.test.js` §18. |
| 20 | Adversarial test engine (disconnect net / kill backend / corrupt DB / expired tokens / malformed payloads) | ✅ | `dist/engine.testgen.js` `chaosSuite()` — generates `test/chaos.test.js`: malformed JSON body, oversized body (→ 413), unknown id, wrong method, expired/bogus token must not authenticate, mutation without auth → 401, 8 concurrent writes don't corrupt. Runs under `node --test` as part of the evidence gates. |
| 21 | Autonomous debugger (evidence → hypotheses → test → repair) | ✅ | `engine.recovery.js` — every patch step now carries an **explicit hypothesis** (`Engine.Hypothesis.form`: believed cause · the change · how it will be verified). After each cycle the loop checks whether the hypothesis **held** — did that exact finding (code@file) disappear with no previously-passing level regressing — and records held/failed per step. `.sovereign/recovery-loop.json` + `test/recovery-loop.test.js`. |
| 22 | Root-cause engine (cause → cascade → fix → prevention) | ✅ | `rootCauseFor()` gives cause/cascade/confidence; the loop now also emits **prevention** (`Engine.Prevention.forCodes`) — for each repaired defect class, the lint/CI rule that would stop it recurring (jsx-a11y/alt-text, no-console, the graph validator in CI, a parse gate before write, …), written to `.sovereign/recovery-prevention.json` and shown on the Recovery screen. |
| 23 | Repair All (dependency-aware ordering, re-run full chain) | ✅ | `Engine.Graph.repairOrder()` topologically sorts the patch steps so a file's dependencies are repaired **before** it (db → services → routes → server), breaking cycles gracefully; `plan()` applies that order. A fix on a foundation module lands before the leaves that import it, so it isn't re-broken or masked by a later patch. |
| 24 | Self-healing loop until acceptance criteria met | ✅ | `Engine.AcceptanceGoal.evaluate()` — the loop's success condition is now **"the product contract's acceptance criteria are satisfied against real evidence"**: Levels + the Evidence Ledger (every mandatory requirement `VERIFIED`, 0 criterion failures) + the Definition-of-Done gate. `loop()` stops on `goal.met`, not on a clean validator; a validator-clean run whose criteria are still unmet ends **`CRITERIA_UNMET`**, never `VERIFIED`. With no contract it degrades to the old Levels-only goal. Shown as "Recovery target — the contract's acceptance criteria" on the Recovery screen. `test/recovery-loop.test.js` (17 checks). |

### E. Autonomous Agents & AI (§25–31)

| § | Capability | State | Notes |
|---|---|---|---|
| 25 | Multi-agent software company (agents + orchestrator) | ✅ | `dist/engine.agents.js` — 9 specialist agents as real implementations wrapping the engines: `product` (Contract.derive), `architect` (Scaffold spec), `scaffold` (full repo), `test` (TestGen), `security` (Security.scan), `verify` (analyze + runEvidence + observe), `repair` (Recovery.run), `deploy` (Deploy.apply), `release` (DoD + certificate). `run(id, ctx)`, `pipeline(ctx)` runs the standard product order and writes `.sovereign/agents-run.json`. Every side-effecting agent checks `Engine.Autonomy.allows(...)` first. The `engine-universal.js TaskGraph` still feeds only a plan. |
| 26 | Agent conflict resolution / arbitration | ✅ | `Engine.Agents.arbitrate(conflicts)` — resolves by the blueprint hierarchy **product contract > architecture > security > performance > UI**; returns the winning side + a resolution note per conflict. |
| 27 | AI/ML development — model lifecycle, quantization, VRAM | ✅ | `dist/engine.modelmanager.js`: `estimate(params, quant, ctx)` (real GGUF byte-per-weight table + KV cache), `canRun(model, hw)`, a curated 26-model catalogue, real `ollama pull` via the proc bridge, **and `convertPlan()`** — a runnable HF→GGUF f16 + `llama-quantize` recipe (`scripts/model-convert.sh`) with a host-memory check against the estimate. Conversion needs the llama.cpp toolchain on the host — the recipe is exact and the gate is stated, not hidden. |
| 28 | Local AI router (Ollama / llama.cpp / LM Studio / vLLM / Jan / **OmniRoute**) | ✅ | `dist/engine.airouter.js` + `electron/lib/aihost.js`: discovers running local runtimes + their models over the vetted main-process proxy, `recommend(hw, task)` picks the largest model that fits (GPU vs CPU aware), `apply()` wires it into `Engine.LLM`, `route()` does the whole flow. **OmniRoute** (github.com/diegosouzapw/OmniRoute) is a first-class runtime + provider — one-click "Enable free AI" installs + starts `npx omniroute serve` and wires `model:"auto"` (no key, ~150 free provider tiers). Settings → **Local AI** card (model catalogue with per-host fit + `pull`, manual endpoint, wiring audit). |
| 29 | AI provider abstraction | ✅ | `engine.llm.js` registry (incl. keyless OmniRoute) + keychain + main-process proxy so **local** endpoints work despite CSP. `Engine.AI` is a single facade the app talks to: `ready()`, `ensure()` (auto-connect: local → OmniRoute), `chat()`, and `consumers()` — a live audit of every AI touch-point. For *generated apps*: `Engine.Orchestrator` `ai-provider` template emits a vendor-neutral `src/ai/provider.js` (Ollama-first) + `.env.example`; the LLM system prompt forbids hard-coding a vendor. **All 7 AI touch-points wired**: Agent, Orchestrator, Contract, Recovery (`aiSuggest` — model-drafted patch when deterministic generators no-op), Router, Requirements (`aiAssist` — folds AI archetypes + implied requirements into `requirements.json` / `requirements-ai.json`, and into the product contract), Universal normalizer (`aiNormalize` / `buildStateAsync` — an LLM reads the objective when connected, keyword rules otherwise). |
| 30 | Cost sovereignty engine (mandatory vs optional cost, zero-cost alternative) | ✅ | `dist/engine.cost.js`: ~50-entry knowledge table (AI / db / auth / email / payments / storage / search / vector / analytics / monitoring / hosting) → tier + `mandatory` + zero-cost alternatives. `analyze()` scans `package.json` + `.sovereign` externals → `.sovereign/cost-analysis.json` + `cost-sovereignty.md`; run in `Sovereign.analyze()`. Settings → **Cost Sovereignty** card. The **AI** row of the table points every paid model API at OmniRoute / local Ollama. |
| 31 | Offline development | ✅ | Whole app is offline: vendored parsers, local FS, local exec, local LLM option. |

### F. Hardware, Build & Release (§32–40)

| § | Capability | State | Notes |
|---|---|---|---|
| 32 | Hardware intelligence (CPU / RAM / GPU / VRAM / toolchains) | ✅ | `electron/lib/hardware.js` + `dist/engine.hardware.js`: `os` facts, `nvidia-smi` / `system_profiler` / Electron GPU report for the GPU + VRAM, `--version` probes for node/npm/pnpm/python/rust/go/java/docker/ollama/cmake. Read-only, cached. Browser mode falls back to `navigator` + WebGL renderer string. Feeds the AI router and (next) the build matrix. |
| 33 | Environment bootstrapper (detect/install Node/Python/Rust/Android SDK/…) | ✅ | `dist/engine.bootstrap.js` (`Engine.Bootstrap`). `plan()` reads the repo's runtime requirements (`package.json` engines / `.nvmrc` / `requirements.txt` / `runtime.txt` / `go.mod` / `Cargo.toml` / a Gradle wrapper) → a required-runtime list with minimum versions + a check command + the exact fix per tool (`nvm`, `pyenv`, `brew`, `winget`, rustup). `files()` emits **`scripts/doctor.js`** (dependency-free — verifies every runtime is present *and* at/above the minimum, exits non-zero if not; CI runs it too), **`scripts/setup.sh`** + **`scripts/setup.ps1`** (verify → install → migrate → sanity), and **`docs/DEVELOPMENT.md`**. It installs nothing itself — it verifies and tells the user the command. `analyze()` → `.sovereign/bootstrap.json`. `test/release-cicd.test.js` runs the generated `doctor.js` for real. |
| 34 | Cross-platform build matrix (truthful per-target status) | ✅ | electron-builder builds Windows (NSIS + portable), **macOS** (dmg + zip) and **Linux** (AppImage + deb) on native CI runners. **Generated apps**: web + native Android + staged iOS + desktop + extension + EVM + ML each verified by their adapter. `dist/engine.buildmatrix.js` `Engine.BuildMatrix.compute()` reduces all of that to **one board** — a row per target with the honest verdict (`PASS` / `PARTIAL` / `BLOCKED` / `NOT_RUN` / `NOT_REQUESTED`, never a blanket "supported"), the per-stage result and the blockers — written to `.sovereign/build-matrix.json` and shown as the **Build Matrix** panel. `test/spec-hardening` + `acceptance:ultramode`. |
| 35 | Packaging engine (EXE/MSI/DMG/AppImage/APK/IPA/Docker/npm/wheel/VST3) | ✅ | CodeSovereign itself: NSIS + portable + dmg + zip + AppImage + deb. Generated apps: Docker/Compose/K8s/Helm/Terraform IaC; Android debug APK (`gradle assembleDebug`); iOS `.ipa` on macOS (Xcode) or via xcross/Theos + zsign off-Mac; **desktop** via Tauri bundle / electron-forge (`engine.desktop.js`); **browser extension** `.zip` (`engine.extension.js`); **npm packages** proven publish+install locally via `engine.registry.js`. **Python wheel + VST3**: `dist/engine.packaging.js` (`Engine.Packaging`) — for a Python package it emits `pyproject.toml` (PEP 517/621, setuptools) + `MANIFEST.in` + build scripts, and the `packaging` adapter (`electron/lib/adapters.js`) runs `python -m build --wheel` → installs into a fresh venv with `--no-index` → imports the top package (PyPI publish stays `BLOCKED_CREDENTIAL_REQUIRED`); when the contract describes an audio plugin it generates a JUCE + CMake VST3 project (processor + editor + `CMakeLists.txt`) + `scripts/build-vst3.sh`, the compile `BLOCKED: JUCE_SDK_REQUIRED` off-toolchain with the clone command. `.sovereign/packaging-evidence.json`; `test/gap-closure.test.js`. |
| 36 | Installer engineering (install/upgrade/repair/uninstall/silent/rollback + verification) | ✅ | NSIS assisted installer + portable + differential `.blockmap`. `npm run installer:verify` checks the build outputs (artifact **size + sha512 vs `latest.yml`**, blockmap, `win-unpacked/` has the exe + `resources/app.asar`, the asar carries `electron/main.js` + `dist/index.html` with a matching version, the NSIS config is an assisted installer). **`npm run installer:lifecycle`** (`verify-installer.js --lifecycle`, Windows) then *runs it for real*: for the previous **and** the current build it does a **silent install** into a throwaway `%TEMP%` prefix (`/S /D=…`, per-user — the build is `perMachine:false`), **launches** the installed `CodeSovereign.exe --smoke` (asar version asserted against the build), and **silently uninstalls** (`Uninstall …exe /S _?=…`), asserting the app is gone — then force-removes the prefix and sweeps the per-user uninstall registry key. Verified green on Windows 11 (alpha.3 + alpha.5 cycles). The one genuinely-manual line left: *upgrade in place at the default location preserves `%APPDATA%\CodeSovereign` user data* — that inherently touches the real install path + user profile, so it stays a checklist item. |
| 37 | Release engineering (bump / changelog / tag / sign / checksums / notes / publish) | ✅ (offline) | `dist/engine.release.js` (`Engine.Release`). From the contract + the DoD verdict + the recorded assumptions: **`CHANGELOG.md`** (Keep-a-Changelog — Added from the mandatory scope, Verification from the DoD, Known-limitations from assumptions + excluded/unsafe + degraded), **`RELEASE_NOTES.md`** (a human announcement with the SOVEREIGN VERIFIED / PARTIAL status + how to run), **`scripts/release.js`** (dependency-free — version bump, CHANGELOG stamp, `git tag`, and **real SHA-256 checksums** via `node:crypto` of the shippable files; dry-run by default, never pushes), and **`.github/release.yml`** (auto-notes categories). `test/release-cicd.test.js` runs `release.js` for real (dry-run + `--write`). **Signing** is `dist/engine.signing.js` — SHA-256 + an SPDX-2.3 SBOM + SLSA provenance offline, `cosign sign-blob`/`verify-blob` when the binary is present (`test/adapters-offline.test.js` runs the checksum + SBOM chain for real). `npm publish` / GitHub-release upload need the user's credentials, by design. |
| 38 | Git intelligence | ✅ | `electron/lib/git.js` + checkpoint/stash in exec layer. |
| 39 | GitHub automation | ✅ | `engine.github.js` / `app.github.js` — connector + PR/issue helpers; **and** every generated repo ships `.github/workflows/release.yml` — a version tag (`v*`) → `verify` job (lint · migrate · test · build) → `deliver` job (SBOM + provenance + checksums via `scripts/sign.js`, assemble the delivery archive, `softprops/action-gh-release@v2` attaching the archive + SBOM + provenance + checksums + `.sovereign/release-certificate.md`, body from `RELEASE_NOTES.md`). Only the final release step is credential-gated — and by `${{ secrets.GITHUB_TOKEN }}`, which Actions provides itself (`permissions: contents: write`). `test/prod-diagnosis.test.js`. |
| 40 | CI/CD generator (GH Actions / GitLab / Jenkins / Azure / Bitbucket) | ✅ | GitHub Actions is emitted by the scaffold; `dist/engine.cicd.js` (`Engine.CICD`) fills in the rest — **`.gitlab-ci.yml`** (setup → verify → build stages), **`Jenkinsfile`** (declarative pipeline), **`azure-pipelines.yml`**, **`bitbucket-pipelines.yml`** — all with the real commands from `Engine.Adapters.detect()` (npm / pnpm / yarn / python / go / rust, migrate + lint + test + build) and a caching + artifact setup per provider. `analyze()` → `.sovereign/cicd.json` + a parse-check of each file. `test/release-cicd.test.js`. |

### G. Deployment, Operations & Quality (§41–49)

| § | Capability | State |
|---|---|---|
| 41 | Deployment engine (VPS / Docker / K8s / Vercel / Netlify / cloud / self-host / desktop-local) | ✅ `dist/engine.deploy.js` — 10 targets (docker · compose · **kubernetes** · **helm** · **terraform** · vps · fly · render · railway · static), each with label + cost + prerequisites. `preflight()` runs 7 readiness checks. `apply(target)` generates the IaC + a runnable `deploy/<target>.sh` and writes `.sovereign/deployment.json`. **Does not push** — that needs the user's credentials. |
| 42 | Infrastructure as code (Dockerfile / compose / Terraform / K8s / proxy / TLS / DNS) | ✅ multi-stage Dockerfile (non-root, healthcheck), `docker-compose.prod.yml` (app + Postgres 16), `fly.toml`, `render.yaml`, systemd + Caddyfile (TLS) for VPS. **Kubernetes**: namespace + configmap + secret + deployment (probes, resources) + service + ingress + HPA + a postgres StatefulSet, all valid YAML. **Helm**: a templated chart (Chart.yaml + values.yaml + templates). **Terraform**: `main.tf` (uses `templatefile` for cloud-init, no fragile nested heredocs) + variables.tf + tfvars example + `deploy/terraform.sh`. Covered by `test/stacks.test.js`. |
| 43 | Monitoring (logs / metrics / traces / health / crash / uptime / audit) | ✅ every generated Node backend (monolith + microservice gateway + domain services) ships `/healthz` (liveness + uptime), `/readyz` (data-layer reachability, 503 on failure), `/metrics` (Prometheus — uptime, request counter, responses by status class, method breakdown, RSS, **`app_request_latency_ms` p50/p95/p99**, **`app_errors_total`**, **`app_crashes_total`**, **`app_memory_heap_used_bytes`**), a one-line JSON access log per request, **per-request distributed tracing** (W3C `traceparent` in, `x-trace-id` out, per-span timings for every service call, a 100-entry `/debug/traces` ring buffer gated off in production), and **crash capture** (`process.on('uncaughtException'/'unhandledRejection')` → structured `logs/crashes/<ts>.json` + counter). `dist/engine.backend.js`; `test/stacks.test.js` ops(node) block. Pure-stdlib Python keeps health/metrics/logs. **`dist/engine.observability.js`** wires a dependency-free OTLP/HTTP exporter (`src/otel.js`) + a ready `otel-collector-config.yaml` + compose file to a **local** OpenTelemetry Collector — no SaaS account; the adapter sends a probe span and confirms it lands (`test/adapters-offline.test.js`). A hosted Sentry/APM DSN stays credential-gated. |
| 44 | Production diagnosis (correlate logs / code / version / DB / commits) | ✅ every generated backend stamps its build: `scripts/version.js` writes `version.json` (version · commit · branch · tag · dirty · builtAt · node, from git or `GITHUB_SHA`), the server loads it as `VERSION`, and **every access-log line + every crash record carries `commit` + `version`**, plus a new `GET /debug/version` (version · commit · branch · tag · uptime · pid · **live DB schema state** via `db.state()` — engine, tables applied N/M, migrated). `scripts/diagnose.js <traceId> | --since <t> | --last <n>` correlates a request / time window across the access log, the crash files in that window, the running version, and the DB state into one JSON report. `test/prod-diagnosis.test.js` boots the app and proves the correlation end to end. |
| 45 | Performance engineering (profile CPU/RAM/GPU/IO/DB/render/startup/bundle) | ✅ generated `test/perf.test.js` drives a real load run (`CS_PERF_N` requests, default 250), asserts **p95 < 3000 ms**, records p50/p95/p99 + error rate + heap growth to `.sovereign/perf-report.json`. `dist/engine.perfcheck.js` (`Engine.PerfCheck`) reads it in `Sovereign.analyze()` and classifies findings (errors-under-load / slow-p95 / memory-leak / memory-growth). New DoD criterion **`performanceHealthy`** — any critical finding blocks release. `test/stacks.test.js` §16. |
| 46 | Memory-leak detection | ✅ the generated perf test samples `process.memoryUsage().heapUsed` across the load run and runs a **linear least-squares fit** on the series; a sustained positive slope (> 200 KB/req) together with > 8 MB net growth is reported as a `memory-leak` critical finding by `Engine.PerfCheck`, failing `performanceHealthy`. |
| 47 | Accessibility as a release gate | ✅ `dist/engine.a11y.js` — a WCAG 2.1 AA static audit over the project's HTML + CSS: image alt (1.1.1), form labels (1.3.1/3.3.2 — a placeholder is not a label), heading order, **colour contrast** (1.4.3 — real relative-luminance ratio), **keyboard operability** of click handlers (2.1.1), a `<main>` landmark + skip link (2.4.1), link/button names (2.4.4/4.1.2), **visible focus indicator** (2.4.7 — flags `outline:none` with no replacement), target size (2.5.5), positive `tabindex`, duplicate ids, invalid ARIA roles/states. `audit()` → `.sovereign/a11y-findings.json` + `a11y-report.md`; runs in `Sovereign.analyze()`. New DoD criterion `accessibilityPass` — **critical** barriers (missing alt / no accessible name / unlabelled control) block any release; **serious** ones block when the contract asked for accessibility. The generators were made compliant (labels + `<main>` + skip link + focus styles + AA-contrast palette) so every stack scores ≥ 96/100. `test/stacks.test.js` §12. |
| 48 | Localization engine | ✅ | `dist/engine.localize.js` (`Engine.Localize`). Every generated app gets a real i18n substrate: a source catalogue `public/i18n/en.json` (universal UI strings + one key per entity + per field), empty stubs for each requested locale, a deterministic **accented pseudo-locale** (`public/i18n/pseudo.json` — placeholders preserved, ~30% padding for truncation testing), and a dependency-free runtime `public/i18n.js` (`window.t()` with `{var}` interpolation + minimal ICU `{n, plural, one{…} other{…}}`, `[data-i18n]` / `[data-i18n-attr]` DOM binding, `?lang=` / `localStorage` / `navigator.language` selection, RTL — sets `<html dir>` for ar/he/fa/ur/…). The vanilla scaffold + auth fragment now tag every visible string (`data-i18n`) and route dynamic strings through `t()`, so English still renders with JS off. **The React / Preact / Vue frontends** (`engine.frontends.js`) now route **every** user-facing string through `t(key, englishDefault, vars)` — the sign-in toggle, the empty-state text, the form `aria-label`, input placeholders, and the "Add {entity}" button (ICU `{entity}` interpolation, not string concat) — with matching keys in the catalogue; the i18n bridge gained `{var}` support. `analyze()` writes `.sovereign/localization-findings.json` — hard-coded-string leaks **(now scanned in the component `app.js`, not just the HTML — a `hardcoded-string-component` finding, serious when localization is requested)**, `t()`/`data-i18n` keys missing from the catalogue, per-locale coverage %, interpolation-var mismatches, missing RTL wiring — and, **when the contract asks for localization**, folds into the DoD `acceptanceCriteriaPass` gate. `test/stacks.test.js` §20 + `test/gap-closure.test.js`. |
| 49 | Documentation factory | ✅ `dist/engine.docs.js` (`Engine.Docs`) generates the full operator set from the scaffold spec + real `.sovereign/` evidence: **README.md** (project map, run steps, verification status folded in from the DoD + perf report), **docs/API.md** (every HTTP route — auth, CRUD per entity, list query params, status codes, request/response examples, rate limits, `/healthz` `/readyz` `/metrics` `/debug/traces`, GraphQL + WS when present), **docs/DATABASE.md** (tables, columns, types, refs, indexes, the real SQL migrations, JSON⇄Postgres note), **docs/DEPLOYMENT.md** (env-var table, build/migrate/start, one section per configured `Engine.Deploy` target with real commands), **docs/TROUBLESHOOTING.md** (symptom → cause → fix, each tied to something the repo actually does — `EADDRINUSE`, `429`, `503 /readyz`, `401/403`, slow p95, climbing `app_crashes_total`, heap growth). Wired into `engine.scaffold.js generate()`, the Ultra Mode `GENERATING` step, and `Sovereign.analyze()` (writes `documentation-index.json`). `test/stacks.test.js` §17. |

### H. Governance, Reverse Engineering & Evidence (§50–58)

| § | Capability | State | Notes |
|---|---|---|---|
| 50 | Architecture drift | ✅ | Graph fingerprint + `driftDetected` + diagram regeneration. **Contract rules** now enforced: `dist/engine.archrules.js` scans for frontend→DB / frontend→server-code imports, server env vars read in the browser layer, auth crypto in the frontend, a service opening its own DB connection, the data layer importing a higher layer (inverted dependency), one microservice importing another's filesystem, and a contract entity with no service module. HIGH findings fail the `architectureSound` DoD criterion. |
| 51 | Code-quality governance (max fn size / complexity / no circular / no dead code / no console / no TODO) | ✅ | `dist/engine.quality.js` `Engine.Quality` — a **configurable policy** (defaults, or `.sovereign/quality-policy.json`): max function/file length, cyclomatic-complexity estimate, max params, `console.log/info/debug` (warn/error always allowed), bare TODO/FIXME, circular imports + dead exports (via `Engine.GraphValidate`). `scan()` writes `.sovereign/quality-findings.json`; findings 2× over budget escalate to `serious`. **Opt-in gate**: with `"gate": true` (or a contract that asks for code-quality governance) it becomes a 15th `Engine.DoD` criterion (`codeQualityPass`) — otherwise informational and the criteria count is unchanged. `test/quality-audit.test.js`. |
| 52 | License intelligence (deps + models + fonts + assets, conflict with distribution model) | ✅ | `dist/engine.depintel.js` classifies every dependency's licence (SPDX-aware — handles `(A OR B)` / `A AND B` / `-or-later` / `WITH exception`) into permissive / weak-copyleft / strong-copyleft / **network-copyleft (AGPL/SSPL)** / commercial / unknown, using the lockfile's `license` field + a bundled table for packages that omit it. It flags **conflicts with the product's own distribution model**: a strong- or network-copyleft runtime dependency under a proprietary or permissively-licensed product → a **critical** `license-conflict` that fails the `licensesCompatible` DoD criterion. **Asset-manifest scan** (`assetLicenses()`): walks the workspace for bundled **fonts** (`.woff/.woff2/.ttf/.otf` + `@fontsource`/`typeface-` packages — a bundled table of ~16 common OFL/Apache families), **images** (raster only — generated scaffold assets excluded), and **ML model weights** (`.gguf/.safetensors/.onnx/.pt/.tflite/…`). Each is checked for a declared licence — a known font family, a font package, an adjacent `OFL.txt`/`LICENSE`, a `MODEL_CARD`, or a `CREDITS`/`ATTRIBUTION`/`THIRD_PARTY` manifest — and an undeclared one is a finding (advisory for fonts/images, **moderate** for model weights, which are often non-commercial or gated). → `.sovereign/asset-licenses.json` + folded into `license-report.json` + `dependency-report.md`. `test/gap-closure.test.js`. |
| 53 | Existing-app reverse engineering (what is it / how complete / shippable?) | ✅ | This is essentially what `Engine.Sovereign.analyze()` + observe + evidence *is*, for an imported repo. |
| 54 | Completion auditor (evidence-backed per-dimension %) | ✅ | `dist/engine.audit.js` `Engine.Audit.run()` — a **per-dimension %** (Requirements, Build, Tests, Runtime, Security, Accessibility, Performance, Code Quality, Documentation, Delivery) each rolled up from the artefact that actually measured it (`evidence-ledger.json`, `execution-evidence.json`, `runtime-trace.json`, the `*-findings.json` scans, the delivery manifest). A dimension with no evidence is **`unmeasured`**, never silently 100%; the overall % is the weighted average over measured dimensions, and `evidenceCoverage` reports how much of the total weight could be measured. Writes `.sovereign/completion-audit.{json,md}`; a **Completion Audit** panel on the Recovery screen shows the bars. `test/quality-audit.test.js` (18 checks). |
| 55 | Evidence ledger (CLAIM → EVIDENCE → CONFIDENCE, per claim) | ✅ | `dist/engine.ledger.js` → `.sovereign/evidence-ledger.json` — every requirement's claim with its evidence rows, assertion count, failure count and confidence. |
| 56 | Definition of Done engine | ✅ | `dist/engine.dod.js` → `.sovereign/definition-of-done.json` (**14** criteria that block) + `release-certificate.md`. |
| 57 | Sovereign memory (arch decisions / user decisions / rejected approaches / conventions / design language / security rules) | ✅ | `.sovereign/decision-state.json` + `project.json` + `changes.md` + `assumptions.md` **plus** `dist/engine.decisions.js` (`Engine.Decisions`) — the ADR ledger captures arch decisions, the contract's design language (`design-language.json`), and **rejected approaches** (rolled-back repairs, refused-unsafe + out-of-scope requests). **Conventions capture** is now explicit: `dist/engine.conventions.js` (`Engine.Conventions`) infers the house style actually in the code — indentation, quote style, semicolons, module system, declaration keyword, file- and function-name casing, `'use strict'`, async style (await vs `.then`), error-handling shape, test framework, and whether UI strings are routed through i18n — each with the sample size + a confidence, `unknown` when the signal is too thin. → `.sovereign/conventions.{json,md}`, folded into `decision-state.json` and harvested as a **Conventions ADR** so a later generation / repair pass matches the existing style. `Engine.Conventions.rules()` is the flat generator-consumable list. `test/gap-closure.test.js`. |
| 58 | Decision ledger (ADR-style) | ✅ | `dist/engine.decisions.js` (`Engine.Decisions`). `harvest()` turns every consequential choice — and the ones deliberately *not* made — into ADRs: contract assumptions (ambiguity → conservative default), framework/stack substitutions, the runtime target, requests **refused as unsafe** or **declined as out of scope** (`Rejected`), **automated repairs that regressed the evidence and were rolled back** (`Rejected` — exactly what §57 asked to capture), environment-limited verification, deferred major dependency upgrades (`Proposed`), and the final release decision (`VERIFIED`/`PARTIAL`/`BLOCKED`). Stable `ADR-NNN` numbering survives regeneration (matched on a content key); `record()` appends hand-written ADRs that are preserved. `analyze()` → `.sovereign/decision-log.json` + `docs/DECISIONS.md`. Runs in `Sovereign.analyze()`, folded into the delivery archive. `test/decisions.test.js` (13 checks). |

### I. Evolution, Feature Completion & Chaos (§59–68)

| § | Capability | State |
|---|---|---|
| 59 | Change impact analysis / blast radius | ✅ `Engine.Graph.blastRadius(changedFiles)` — BFS over the reverse-import graph, then classifies the affected set into source / tests / migrations / config / docs / infra, lists the routes + DB tables + components touched, and decides `needsMigration` / `needsRebuild` / `needsRedeploy` + a `risk` level, with a plain-English `summary` ("Changing 1 file touches 11 files (9 tests, 1 route). A redeploy is required. Risk: medium."). Writes `.sovereign/blast-radius.json`; a **Change Impact / Blast Radius** panel on the Recovery screen lets you pick any file and see the ripple. `test/blastradius.test.js` (12 checks). |
| 60 | Safe refactoring / staged migration (JS→TS, Electron→Tauri, …) | ✅ | `dist/engine.refactor.js` (`Engine.Refactor`). **AST-driven, conservative, self-checked.** `renameSymbol({file, from, to})` uses acorn to rename a module-scoped binding + every reference (object-shorthand `{x}` → `{x: y}`, `export {x}` → `export {y as x}`), and **refuses** with a machine-readable reason (`SHADOWED_OR_MULTIPLE_DECLARATIONS`, `PARSE_FAILED`, `RESULT_DID_NOT_PARSE`, …) rather than guess. `renameExport({from, to})` finds the defining file and rewrites every importer (plain `import {x}` → `import {y as x}`, aliased in place). `tsReadiness()` classifies CJS/ESM/mixed, flags `eval`/`with` blockers, and emits a 4-stage plan; `scaffoldTs()` writes the mechanical, reversible stage-1 (`tsconfig.json` with `allowJs` + `docs/TS_MIGRATION.md` checklist). `analyze()` → `.sovereign/refactor-plan.json` (long-function candidates + TS readiness). `test/refactor.test.js`. |
| 61 | Failure rollback (checkpoint → modify → verify → rollback) | ✅ `Snapshots` + git stash checkpoint in Recovery |
| 62 | Autonomous upgrade engine (framework/runtime/SDK w/ migration) | ✅ | `dist/engine.upgrade.js` (`Engine.Upgrade`). Offline, rules-driven: a bundled table of well-known upgrades (`express` 4→5, `react`/`react-dom` 17→18, `chalk` 4→5, `node-fetch` 2→3, `uuid` 8→9, `dotenv`, `jsonwebtoken` 8→9) each with a risk rating, release notes, and — where mechanical — a **codemod** (`app.del`→`app.delete`, `ReactDOM.render`→`createRoot`, drop `node-fetch` import, …). `plan()` reads `package.json` + folds in `dependency-intel.json` advisories, ordering security + low-risk first; `apply(name, {dryRun})` bumps the version and runs the codemod, returning the diff for the proof loop to verify (it never runs a package manager). `analyze()` → `.sovereign/upgrade-plan.json`. `test/refactor.test.js`. |
| 63 | Feature builder (implement the entire functional dependency surface) | ✅ | `dist/engine.features.js` (`Engine.Features`). `build(name, {auto})` finds the feature nearest to done, resolves its next **unblocked** facet, and routes to the generator that owns it — data/migration/service/API/UI → `Engine.Scaffold`, `test` → `Engine.TestGen`, `journey` → `Engine.Journeys` — then re-checks and reports the completion delta. Iterating `build(null, {auto:true})` drives a feature from nothing to code-complete. |
| 64 | Feature completion graph | ✅ | `Engine.Features.graph()` / `status()` turn each contract entity into a feature with 7 ordered facets — **data model → migration → service → REST endpoints → UI → automated test → user journey** — each with a repo detector (schema text, migration SQL, `src/services/<name>.js`, generic router, `data-entity=`, a test file naming the entity, a covered journey in `journey-evidence.json`). Output per feature: which facets are built, `completion` %, and the single **next actionable gap** (topologically ordered — a missing facet whose dependency isn't met is marked `blockedBy`). `nextTask()` picks the highest-value move (finish what's furthest along). `analyze()` → `.sovereign/feature-graph.json` + a ✅/· matrix in `feature-graph.md`. `test/features.test.js` (15 checks). |
| 65 | User-journey testing | ✅ | `dist/engine.journeys.js` (`Engine.Journeys`) compiles every `contract.journeys` entry (`"sign in → create a project → see it in the list → delete it"`) into an ordered op list, emits **`test/journeys.test.js`** — one `test()` per journey, named with its `JRN-` id + the `REQ-` ids it exercises, driving the **booted server** through the exact calls its frontend makes (register/login/`me()`/create/list-contains/delete/404/logout). A journey that starts at "sign in" gets an implicit register; a journey whose entity needs an unseeded related record falls back to endpoint-liveness. `analyze()` writes `.sovereign/journey-evidence.json` (covered / uncovered + requirements exercised); the DoD `acceptanceCriteriaPass` gate now also requires **every journey covered** once the test gate has run. Proven green against a real server in `test/stacks.test.js` §19. |
| 66 | Chaos mode | ✅ `dist/engine.testgen.js` `chaosSuite()` — see §20; generated `test/chaos.test.js` runs as a real gate |
| 67 | Zero-Mock release gate | ✅ | `Engine.DoD` criterion **`noFakeImplementation`** = `fakeControls.length === 0 && controls > 0` — a MOCK/BROKEN control observed in the runtime crawl (`engine.mockscan.js` + the observer classification) hard-blocks the certificate. The acceptance fixture proves it: the DoD refuses while the planted MOCK `Export CSV` / MOCK `Help` / BROKEN `Clear all` exist and only flips to VERIFIED once each is observed REAL. |
| 68 | Sovereign release certificate (cross-gate, evidence-backed) | ✅ | `dist/engine.dod.js` `certificate()` → `.sovereign/release-certificate.md` — one document rendering all 14 gate results, computed purely from `.sovereign/` evidence + the ledger. `**SOVEREIGN VERIFIED**` only when every criterion is `true`; `**SOVEREIGN VERIFIED — PARTIAL**` for a runtime target whose host-limited stages are BLOCKED; `**BLOCKED**` / `**NOT VERIFIED**` otherwise. Proven end-to-end by all three acceptance harnesses. |

### J. Autonomy Model & Pipeline (§69–72)

| § | Capability | State |
|---|---|---|
| 69 | Graduated control levels (Assist / Build / Engineer / Autopilot / Ultra) | ✅ `dist/engine.autonomy.js` — 5 levels, each a capability set over `write/generate/command/repair/observe/deploy/release/network`. `allows(action)` / `gate(action, fn)`. `Engine.Orchestrator.run()` checks `allows('generate'/'command'/'observe'/'repair')` before each side effect; `Engine.Agents` blocks disallowed agents; Settings → **Autonomy & Deployment** card sets the level (persisted). Default `engineer`. |
| 70 | Ultra Mode command (compact BUILD/TARGET/CONSTRAINTS/MODE declaration) | ✅ `Engine.UltraMode.start({ prompt, answers?, bounds?, useLLM? })` is the programmatic entry. A request that leads with a `BUILD:` line is parsed by `Engine.Contract.parseUltraDSL` as the terse command syntax: `BUILD:` → objective prose, `TARGET:` → pins `contract.target` (aliases: `solidity`/`web3`→evm, `tauri`/`electron`→desktop, `mv3`→extension, `apk`/`kotlin`→android, …), `CONSTRAINTS:` → folded into the prompt **and** kept as `contract.dsl.constraints[]`, `MODE: strict|balanced` → `contract.dsl.verifyMode`. Free-text requests are untouched (`contract.dsl === null`). The Ultra Mode screen shows a `BUILD/TARGET/CONSTRAINTS` chip with the parsed target + mode. `test/stacks.test.js` §1b (10 checks). |
| 70b | Multi-runtime verification router (native mobile / ML / blockchain / desktop / extension / audio / …) | ✅ `dist/engine.runtime-router.js` + `electron/lib/adapters.js` + `electron/lib/ios.js` + `Engine.Blockchain`/`Engine.Mobile`/`Engine.MobileIOS`/`Engine.ML`/`Engine.Desktop`/`Engine.Extension`/`Engine.Audio`/`Engine.Vision`/`Engine.Registry`/`Engine.Signing`/`Engine.Observability`. **Every** capability the plan lists as previously "unsupported offline" now routes to a **local / self-hosted** runtime — `contract.target` ∈ web · desktop · extension · android · ios · evm · ml-training, and the non-target capabilities (audio, vision, registry, signing, otel) attach to a web build. `test/offline-capabilities.test.js` (35) + `test/adapters-offline.test.js` (18 — real `npm pack` round-trip, real `cargo check`, real OTLP probe, real MV3 zip + Playwright load-unpacked). **EVM**: bundled `solc` + `@ethereumjs/vm` local chain — compile → deploy → transact → assert → `.sovereign/blockchain-evidence.json`. **Android**: `gradle assembleDebug` → real APK → headless emulator → adb install/launch → screenshot → logcat. **iOS** (staged, per `CodeSovereign_Native_iOS_Cross_Platform_Runtime_Spec.md`): `sourceGeneration` + `staticValidation` on every host; `build`/`signing`/`device`/`simulator` via Xcode (macOS) / xcross (Flutter-iOS) / Theos (plain-Swift) / source-only → `.sovereign/mobile-ios-evidence.json`; off-Mac → `PARTIAL` (SOVEREIGN VERIFIED — PARTIAL), never a blanket BLOCKED. **ML**: real `python train.py` → loss curve + hashed checkpoint + metric. A missing host runtime → `BLOCKED <REASON>` / `PARTIAL` + the exact install command. `test/adapters.test.js` (53) + `acceptance:ultramode` (iOS staged + ERC-20 closed loop + **Tauri desktop via the terse command syntax → PARTIAL** + **MV3 browser extension → PARTIAL**, both real in the Electron renderer). See `docs/RUNTIME_ADAPTERS.md`. |
| 34a | Truthful per-target / per-stage status (native mobile) | ✅ `electron/lib/ios.js` `ProjectInspector` + `HostProbe` + the 6-stage evidence schema is exactly this for iOS; the Android adapter records each step (`gradle-assembleDebug`, `emulator-boot`, `adb-install`, `launch`, `process-alive`, `runtime-observe`) with the APK size and a screenshot. Not surfaced as a dashboard yet. |
| 71 | The Ultra Mode pipeline (one closed loop intent→…→SOVEREIGN VERIFIED) | ✅ `dist/engine.ultramode.js` `Engine.UltraMode` — one coordinator, an explicit 15-state machine persisted to `.sovereign/ultramode-run.json` (resumes after an app restart with no regeneration), bounded (max repair attempts, run timeout, cancellation), snapshot-before-mutation + rollback-when-worse. It sequences the existing engines only: `Contract.deriveFromPrompt` → `Universal.buildPlan` → `Scaffold`/`TestGen`/`Deploy` → `Sovereign.analyze`/`runEvidence`/`observe` → `Ledger` → `Recovery` → `DoD` + certificate. A plain-browser run generates then ends `BLOCKED` (execution + observation unavailable) — never falsely verified. Proven end-to-end by `npm run acceptance:ultramode` (prompt → SOVEREIGN VERIFIED + resume + unsafe + iOS-staged PARTIAL + EVM VERIFIED) and `test/ultramode.test.js` (101 checks). See `docs/ULTRAMODE_CLOSED_LOOP.md`. |
| 72 | The defining difference (verified outcomes, not files) | ✅ demonstrated for a **from-scratch product** built from one natural-language request: `acceptance:ultramode` starts from an empty workspace + the acceptance prompt, generates a ~36-file full-stack app, runs its real `npm test/build/lint`, crawls it running, injects + repairs a defect through the normal repair path, and only then emits `SOVEREIGN VERIFIED`. A requirement is `verified` only when its acceptance criteria pass against real evidence — never because a file exists. |

---

## 3. Build-flow doc — the 20 stages

| Stage | State | Gap |
|---|---|---|
| 1 Prompt intake / composer | ✅ (text · spec doc · Figma · repo · **voice**) | free-text → `Engine.UltraMode.start({ prompt })`; a **spec document** (Markdown / JSON Schema / OpenAPI) → `Engine.Intake` → contract entities/requirements; a **Figma export / screenshot** → `Engine.Design`; an **opened repo** → `Sovereign.analyze()`; a **voice brief** → `Engine.UltraMode.start({ audio })` / `Engine.Contract.deriveFromPrompt(p, { audio })` — the audio is transcribed offline (whisper.cpp / faster-whisper via the runtime bridge; an audio file mixed into `documents` is split out automatically), the transcript is prepended to the prompt and drives the contract, and it is stored back as `run.prompt` for resume. A missing ffmpeg / whisper runtime / model → the run is `BLOCKED` with the **exact install command** (`FFMPEG_REQUIRED` / `WHISPER_RUNTIME_REQUIRED` / `MODEL_WEIGHTS_REQUIRED`) — never a guess; if a text prompt is also present the run proceeds on the text and records `contract.intake.audioBlocked`. `test/gap-closure.test.js`. Same resource caveat as §27 model-convert / §35 VST3: the capability is supported, the local weights are a host prerequisite. |
| 2 Prompt normalization | ✅ | `Engine.Intent` — model-first typo/grammar fix + structured normalize, deterministic `Universal.Normalizer` fallback; feeds `Contract.deriveFromPrompt` |
| 3 Application classifier | ✅ | `Engine.Intent` — the model picks the application category (17 options) when the rules are unsure; `Universal.Classifier` otherwise. Drives `product.type` + stack choice. |
| 4 Requirements engine | ✅ | `Contract.deriveFromPrompt` → machine-readable requirements with stable ids + machine-checkable acceptance criteria; each is **verified per-requirement** by `Engine.Ledger` against real evidence |
| 5 Feasibility & constraint analysis | ✅ | the contract records `target` / `unsafe` / `blockingQuestions` / `assumptions`; `Ultra Mode` acts on them. **`Engine.Feasibility.analyze()`** adds the estimate: a **complexity tier + effort band** and a **monthly hosting-cost band** derived from the contract shape (entities · requirements · auth · jobs · microservices · target), plus the contract's own **constraint conflicts** (`Engine.Requirements.contradictions`) → `.sovereign/feasibility.json`, shown as the **Feasibility** panel. |
| 6 Product specification (`/project-docs/*.md`) | ✅ | `product-contract.json` + `ultramode-plan.json` + `ultramode-report.md` are the driven spec, **and** `Engine.Docs.projectSpec()` materialises the contract as `/project-docs/{product-spec,requirements,architecture,api,constraints}.md` from the Ultra Mode / direct-contract path (not only the Universal composer) — run inside `Engine.Docs.analyze()`. |
| 7 Architecture generation | ✅ | `Universal.buildPlan` + the contract's entities/journeys/api table drive generation; `Sovereign.analyze` regenerates the diagrams from the real graph. The layering **rules** are declared in `/project-docs/architecture.md` (from the contract) and **enforced**: `Engine.ArchRules` scans every boundary → `.sovereign/architecture-findings.json` + the DoD `architectureSound` gate (a wrong-layer import blocks release), and `Engine.Wiring` verifies each layer is actually connected end to end. |
| 8 Technology stack selection | ✅ | `Contract` picks the supported stack from the prompt; `Scaffold` honours it. **`Engine.Feasibility`** now validates it against the host: the desktop probe reports `node · npm · git · docker · python · psql · …`, and the report says `ready` / `missing-tools` (with the exact install command) / `unknown` (bridge not open) — never silently OK. |
| 9 Project blueprint (repo structure) | ✅ | `Scaffold.generate` emits the real repo structure the plan predicts; `ultramode-plan.json` lists the files up front and the ledger checks they exist |
| 10 Multi-agent orchestration | ✅ | `Engine.UltraMode` (state machine) + `Engine.Agents` (specialist roster) + `Engine.Orchestrator` (task DAG). `Universal.buildPlan` produces the typed plan the coordinator executes against the real engines. |
| 11 Code generation | ✅ | `Engine.Scaffold.specFromContract` → `generate()` → a complete dependency-free full-stack repo (backend + data layer + real SQL migrations + auth + async queue/worker + frontend + tests + CI + Docker). Driven from the contract, offline, deterministic. Vanilla JS + JSON/pg store by design (so the generated `npm test` runs and the observer can drive it). |
| 12 Connection & wiring engine | ✅ | `Sovereign.analyze` builds the connection graph + health; `Ledger` checks per-control runtime verdicts (REAL / MOCK / BROKEN) from the observer crawl; **`Engine.Wiring.trace()`** follows every entity chain through the generated code — UI control → `fetch(method, /api/…)` → server route → `src/services/<e>.js` → `db.<op>(ENTITY)` → a `CREATE TABLE` — link by link, and names the exact broken link (`.sovereign/wiring-trace.json`, **Wiring Trace** panel). `test/spec-hardening.test.js` §12. |
| 13 Build & execution | ✅ | real, via proc bridge (for projects that build) |
| 14 Automated testing | ✅ | `engine.testgen.js` generates API + chaos + a11y `node:test` files; `runEvidence()` executes them |
| 15 Repair loop | ✅ | `Engine.UltraMode` REPAIRING/REVERIFYING — snapshot → `Recovery.run` → re-execute + re-observe → re-evaluate the DoD; bounded by `maxRepairAttempts`, rolls back a repair that makes the evidence worse, stops when a repair makes no progress |
| 16 Quality gate (requirements met / no mocks / no broken routes / UX verified) | ✅ | `Engine.DoD.evaluate()` — 8 blocking criteria (implementation exists · dependencies connected · build succeeds · tests succeed · runtime action succeeds · no fake implementation · security gates · acceptance criteria) computed from real evidence; `Engine.UltraMode` will not emit `VERIFIED` without it + a real certificate. |
| 17 Packaging | ✅ | electron-builder: Windows NSIS + portable, **macOS** dmg + zip (x64 + arm64, unsigned), **Linux** AppImage + deb. `dist:win` / `dist:mac` / `dist:linux` / `dist:all` scripts; CI jobs `build`, `build-mac` (macos-latest), `build-linux` (ubuntu-latest) each upload the artifact. |
| 18 Deployment | ✅ (generation) · credential-gated (push) | `engine.deploy.js` generates the IaC + a deploy script + a preflight check for 10 targets (Docker · Compose · Kubernetes · Helm · Terraform · Fly · Render · Railway · VPS · static). The actual push is credential-gated **by design** — the same safety rule as every external-publish step; the user supplies the target's credentials and runs the generated script. |
| 19/20 Delivery contract (code + build + tests + package + guide + evidence + known limits + continuation state) | ✅ | `Engine.UltraMode` produces `ultramode-report.md` + the full `.sovereign/` set, **and** `dist/engine.delivery.js` (`Engine.Delivery`) assembles it all into **one bundle** under `/delivery/`: `MANIFEST.json` (verdict, DoD result, per-file FNV-1a hashes, a whole-bundle content hash), `README.md` (human index + how to verify + how to resume), `release-certificate.md`, `ultramode-report.md`, `evidence/*.json` (contract · ledger · DoD · execution · runtime trace · a11y · visual · deps+licences · perf · security · privacy · architecture · target-adapter evidence · documentation index), `continuation/ultramode-run.json`+`ultramode-plan.json` (secret-scrubbed — `Engine.UltraMode.resume()` on any machine), `docs/*.md`. Written on every `Sovereign.analyze()` and at every Ultra Mode terminal state; exported as a single `.zip` via the `ws:exportDelivery` IPC (`workspace.exportDelivery()`). `test/delivery.test.js` (22 checks). |

---

## 4. What to fix to make it unique — prioritised

Aligned to the blueprint's own P0→P3. Each builds on the proof substrate that
already exists; none requires new frameworks.

### P0 — close the loop around the proof engine  ✅ built · proven by `docs/ACCEPTANCE.md` §8

1. ✅ **Product Contract** — `dist/engine.contract.js` → `.sovereign/product-contract.json`.
   Requirements with machine-checkable `acceptanceCriteria` (execution gate,
   control-observed-REAL, no-mock, file-exists, CI-runs-test+build). Rule-derived
   offline; `Engine.LLM` enrichment when a provider is configured.

2. ✅ **Evidence Ledger** — `dist/engine.ledger.js` → `.sovereign/evidence-ledger.json`.
   Every requirement → `{claim, evidence:[{kind, ref, result}], assertions,
   failures, confidence}`, checked against the existing `.sovereign/` evidence.
   A requirement blocks DONE only when **demonstrably failing**; merely-unproven
   criteria are coverage gaps, not failures.

3. ✅ **Definition-of-Done gate** — `dist/engine.dod.js` → `.sovereign/definition-of-done.json`
   (**10 criteria** — implementation · dependencies · build · tests · runtime ·
   no-fake · security · **architecture/layering** · **privacy/PII** · acceptance)
   + `release-certificate.md` (SOVEREIGN VERIFIED). Judges "no fake
   implementation" from what runtime observation actually *exercised*, not from
   static guesses. A runtime-adapter target (mobile/ML/EVM) is gated on its
   `*-evidence.json` instead; iOS is split into six per-stage gates. Works on any
   open project.

4. ✅ **Ultra Mode coordinator** — `dist/engine.orchestrator.js`. Executes a task
   DAG: per task, run a generator (built-in template, or `Engine.LLM` prompt),
   write the slice, then loop `analyze → runEvidence → observe → Recovery →
   re-verify` until the task's target is met. The acceptance run proves it turns
   the fixture's 3 planted MOCK/BROKEN controls into REAL ones and flips the DoD
   gate red → green.

Fixes shipped alongside so the loop is trustworthy: the static validator and the
recovery graph now resolve HTML `src`/`href` and relative import specifiers
relative to the referring file (was flagging every co-located `app.js`/`app.css`
as a broken ref, which recovery then "repaired" into breakage); the runtime
observer polls for a settled effect and double-resets between controls so an
effect is attributed to the control that caused it; `observer-preload`
re-attaches its MutationObserver once `<body>` exists.

**P0 follow-ups — now closed:**

- The orchestrator's `Engine.Universal.TaskGraph` fallback **now routes each
  task's `agent` to a real `Engine.Agents` specialist** (`AGENT_ALIAS` in
  `engine.orchestrator.js` — `database-agent`/`backend-agent`/`frontend-agent` →
  `scaffold`, `test-agent` → `TestGen`, `documentation-agent` → `docs`,
  `integration-agent` → wiring trace, …), and the fallback actually builds the
  DAG (it was calling a non-existent `TaskGraph.build`). Each fallback task has an
  artefact check so it reports `COMPLETE`/`FAILED` honestly rather than a blanket
  BLOCKED. New `Engine.Agents` roster entries: `design`, `docs`, `integration`.
- The rule-based normalizer/classifier is **improved**: a wider spellfix table
  (~35 software-prose typos), contraction expansion, filler-phrase stripping
  ("please build me…"), weighted category keywords with a sane
  `web_application` / `api_service` default (was `unknown`), a bigger
  actor/capability lexicon, and the classifier no longer emits `unknown` as a
  `primaryType`.
- The contract's LLM path is **exercised by `test/gap-closure.test.js`** with a
  stub provider — `deriveFromPrompt({useLLM:true})` folds the model's entities +
  `intent.source: model+rules`; `derive({useLLM:true})` appends + renumbers the
  model's requirements (`source: rules+llm`). The brittle first-`{`…last-`}` JSON
  slice was replaced with a brace-matched `extractJson()`. A real hosted provider
  still needs the user's key, by design.

### P1 — make the verdicts binding

5. ✅ **Zero-Mock release gate** — `Engine.DoD` `noFakeImplementation` blocks
   `SOVEREIGN VERIFIED` when the runtime crawl classified any control MOCK/BROKEN
   (proven by `acceptance` §8 and `acceptance:ultramode`). Still static-only for
   controls the crawl couldn't exercise — those are ledger coverage gaps (§67).
6. **Completion Auditor from evidence** — rewrite `CompletionScorer` to read
   `.sovereign/*` instead of the plan; per-dimension %, evidence-backed (§54).
7. **Sovereign Release Certificate** — one cross-gate cert (compile / tests /
   runtime controls / security / mock detection / architecture / packaging) with
   the evidence-ledger assertion count (§68).
8. **Root-cause "prevention" output** + **dependency-ordered Repair All**
   (§22–23).

### P2 — expand the truth surface

9. **Product security scan** — an engine that scans *generated/imported* code for
   injection / XSS / CSRF / SSRF / secrets / unsafe upload / CORS, feeding the
   ledger (§17). Reuse the AST layer.
10. **Testing factory** — generate unit + e2e + a11y tests per requirement so
    `runEvidence` has something real to run (§19).
11. **Visual validation** + **user-journey testing** in the observer window
    (§12, §65).
12. **Adversarial / chaos harness** — the observer already blocks the network and
    isolates a session; add "kill backend / corrupt data / expired token" and
    assert recovery (§20, §66).

### P3 — breadth (only after P0–P2)

Real backend/DB/auth generators, deployment adapters, cross-platform build
matrix, graduated control levels, model conversion/quantization tooling.

**Done ahead of order** (§27–32): hardware intelligence, the local-AI router +
model lifecycle, cost sovereignty, the generated-app AI abstraction —
`dist/engine.{hardware,modelmanager,airouter,cost}.js`, `electron/lib/{hardware,aihost}.js`.
Tests: `test/ai.test.js`. UI: Settings → *Local AI* + *Cost Sovereignty*.

---

## 5. Recommended next slice

**P0 #1–#4 as one vertical**, proven with the existing acceptance fixture:

1. `product-contract.json` from the fixture's prompt (or its README) with
   machine-checkable acceptance criteria.
2. `evidence-ledger.json` populated from the run the acceptance harness already does.
3. `definition-of-done.json` gate — generalise `electron/acceptance.js`'s
   9-criterion gate to read any project's `.sovereign/`.
4. `orchestrator.js` executing the task DAG for **one** generated slice
   (e.g. "add a working Export CSV endpoint" — turning the fixture's planted MOCK
   into a REAL control) and looping until the DoD gate passes.

That single slice demonstrates the whole blueprint thesis end to end —
**intent → contract → generate → execute → observe → repair → prove → certify** —
on generated code, which is the one thing the current build can't yet claim.

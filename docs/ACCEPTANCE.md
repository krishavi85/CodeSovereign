# End-to-end acceptance test

`npm run acceptance` (`electron/acceptance.js`, CI job **Desktop → acceptance**)
is the proof that the eight Sovereign engines work **together**, not merely that
each passes its own unit test.

It copies `test/fixtures/acceptance/` (a real full-stack task board — see that
folder's README) to a throwaway workspace, trusts it, opens it in the **real
renderer**, and drives the whole flow:

```
detect → classify → execute → observe → repair → retest → regenerate evidence → readiness gate
```

| Stage | What actually runs | Evidence artefact |
|---|---|---|
| **detect** | `Engine.Sovereign.analyze()` — graph, components, interactions, pipelines, requirements, adapters | `.sovereign/*.json`, `analysis-summary.md` |
| **classify** | `MockScan` + intent inference per control | `interaction-inventory.json`, `production-readiness.md` |
| **execute** | `runEvidence()` → **real** `npm test` / `build` / `lint` / `typecheck` via the proc bridge | `execution-evidence.json` |
| **observe** | `observe()` → starts the dev server, crawls every control in the isolated observer window | `runtime-trace.json` |
| **repair** | `Engine.Recovery.run()` — autonomous analyze/plan/patch/verify loop | recovery run record, patched source |
| **retest** | `runEvidence()` again — real build/test still green after the patches | `execution-evidence.json` |
| **regenerate** | `analyze()` again — new graph fingerprint + drift check vs. the pre-repair fingerprint | `decision-state.json` |
| **readiness gate** | 9 boolean criteria computed from the artefacts above | `[acceptance] READINESS GATE PASSES` |

### Stage 8 — the P0 pipeline (closed Ultra Mode loop on generated code)

After the readiness gate, the harness exercises the P0 pipeline
(`docs/BLUEPRINT_GAP_ANALYSIS.md`):

1. **`Engine.Contract.derive()`** builds `product-contract.json` — requirements
   with machine-checkable acceptance criteria (execution gates, per-control
   "observed REAL", no-mock, file-exists, CI-runs-test+build).
2. **`Engine.Ledger.build()`** checks every criterion against the `.sovereign/`
   evidence → `evidence-ledger.json` (claim → evidence → confidence + assertion
   count).
3. **`Engine.DoD.evaluate()`** → `definition-of-done.json`: 14 criteria (adds architecture/layering, privacy/PII, WCAG accessibility, visual-integrity, licence-compatibility and performance-health gates). It
   **refuses** while the fixture's planted MOCK `Export CSV`, MOCK `Help` and
   BROKEN `Clear all` controls exist.
4. **`Engine.Orchestrator.run()`** executes a 3-task DAG. Each task's generator
   (a built-in template here; `Engine.LLM` when a provider is configured) writes
   the real slice — a `/api/tasks.csv` endpoint + wired button, a `DELETE`
   endpoint for `Clear all`, a real `Help` panel — then the loop re-runs
   `analyze → runEvidence → observe → Recovery` until each control is observed
   **REAL**.
5. The DoD gate flips to **PASS** (nothing failed) and `Engine.DoD.certificate()` writes
   `release-certificate.md`. The check requires the certificate to say exactly what its evidence supports. On 2026-11-29 that
   was **CHECKS PASSED — NOT FULLY PROVEN**: performance was not checked and 20 of 30 requirements had no passing evidence.

This is the proof the eight engines close the loop on *generated* code, not only
on imported repos: **intent → contract → generate → execute → observe → repair →
prove → certify**.

## What the gate asserts (39 checks)

Real execution (`npm test`/`build`/`lint` exit 0, twice), a genuine runtime
classification spread (REAL / MOCK / BROKEN), the broken control caught at
runtime, the two mock controls seen doing nothing, the form-submit control **not**
auto-activated, no non-loopback requests allowed, the recovery loop applying
patches without a full rollback, a regenerated fingerprint with drift detection,
and the full evidence set present on disk.

## `npm run acceptance:build` — repo-scale generation (26 checks)

`electron/acceptance-build.js` starts from an **empty** workspace and proves the
build half of the loop:

1. `Engine.Scaffold.generate(spec)` writes a complete full-stack app — `server.js`
   (zero-dep HTTP, routing, CRUD), `src/db.js` (schema-enforcing data layer),
   `src/auth.js` (scrypt + sessions + RBAC), `db/migrations/*.sql` (real SQL with
   FK + indexes), `public/` (real fetch UI), `test/*.test.js`, CI, Dockerfile.
2. `Engine.Sovereign.analyze()` + `Engine.Contract.derive()` on the generated code.
3. **Real `npm test` + `npm run build` + `npm run lint`** — all exit 0.
4. `observe()` boots the generated server and crawls it — a real control observed,
   nothing observed fake.
5. Evidence ledger + **Definition-of-Done gate: nothing failing** → `release-certificate.md` states the level the evidence
   supports. On 2026-11-29 that was **CHECKS PASSED — NOT FULLY PROVEN** (performance was not checked).

This shows that CodeSovereign can *build* software from a spec and run its checks,
not only check software that already exists. CI job **Desktop → acceptance-build**.

## Ultra Mode — removed

The standalone Ultra Mode closed loop (`Engine.UltraMode`, `electron/acceptance-ultramode.js`,
`npm run acceptance:ultramode`, `test/ultramode.test.js`, the "Ultra Mode" rail
entry, and the "Build with Ultra Mode" button on the Universal screen) was
removed — it never called the same generation path the Agent screen uses, so
"Build with Ultra Mode" always produced a fixed CRUD-form template regardless
of the prompt, and it added a confusing extra tab that didn't help the app's
actual job of turning a prompt into a working app. The Universal screen's
"Send to Agent" button remains — that one correctly routes to `Engine.Agent.run()`,
the generator that's actually AI-aware and produces prompt-specific output.

The P0 pipeline engines Ultra Mode used (`Engine.Contract`, `Engine.Ledger`,
`Engine.DoD`, `Engine.Orchestrator`, `Engine.Scaffold`, …) are **not** removed —
Stage 8 above (`npm run acceptance`, still active) exercises them directly, so
deleting them would have broken a real, working acceptance suite. Only the
Ultra-Mode-exclusive files (`dist/engine.ultramode.js`, `dist/app.ultramode.js`,
`electron/acceptance-ultramode.js`, `test/ultramode.test.js`) were deleted.

## `node test/run.js` — the factory layer (headless, no Electron)

These suites cover the generation + factory engines without a renderer:

- **`test/scaffold.test.js`** — generates a full-stack app, writes it to a temp
  dir, and actually runs its `migrate` / `lint` / `node --test` / `build`.
  Also proves the **stack variants**: the `jobs` variant (queue + polling worker
  + SSE hub) generates and its `node --test` passes incl. queue/worker tests; the
  `node-pg` variant emits a `db.js` shim that picks `db.pg` when `DATABASE_URL`
  is set, plus `pg` as an `optionalDependency`.
- **`test/stacks.test.js`** — the stack-breadth engines, each verified by
  generating a repo to a temp dir and **really running its suite**: React + Vue
  component frontends (vendored VDOM runtime, `node:test` DOM shim); a zero-dep
  GraphQL executor (round-trips a mutation with variables + a query); an RFC 6455
  WebSocket server (raw-socket handshake + echo + broadcast); a pure-stdlib
  **Python** backend (`compileall` + `unittest`); **microservices** (boots the
  gateway + every domain service on real ports, round-trips register→create→list
  through the gateway, asserts the 401-before-proxy boundary); Kubernetes / Helm /
  Terraform IaC (valid YAML, balanced `{{ }}` / HCL braces); `Universal.buildPlan`
  reflecting the real contract stack; `/healthz` + `/readyz` + `/metrics` on a
  booted generated server; cross-platform packaging config; and the
  architecture-rules + privacy scanners (clean repos score 100, injected
  violations are caught and fail the corresponding DoD criterion).
- **`test/adapters.test.js`** (40 checks) — the runtime adapters. `Engine.RuntimeRouter`
  target detection; **blockchain end to end** — ERC-20 / ERC-721 / voting contracts
  generated, compiled with the bundled `solc`, deployed on a `@ethereumjs/vm` local
  chain, real transactions run, every assertion passes, `.sovereign/blockchain-evidence.json`
  written; a Solidity compile error is `FAIL` not `BLOCKED`. **ML end to end** — a real
  `python train.py` run (char-LM / classifier / regressor) with a decreasing loss curve
  and a hashed checkpoint; "train on our data" with no dataset → `BLOCKED DATASET_REQUIRED`.
  Native mobile — the Android Gradle project + SwiftUI skeleton are generated; the probe
  returns a coherent capability map.
- **`test/factory.test.js`** — over a generated repo: `Engine.Security.scan()`
  (clean score, then planted SQLi / XSS / secret / command-injection all caught,
  score drops), `Engine.Deploy` (10 targets incl. K8s/Helm/Terraform, preflight
  checklist, `apply()` writes Dockerfile/compose/scripts, never pushes),
  `Engine.TestGen` (chaos + API suites parse and target real endpoints),
  `Engine.Autonomy` (5 levels, `gate()` blocks disallowed actions), `Engine.Agents`
  (roster, autonomy-gated `deploy` agent, arbitration by the product > architecture
  > security > performance > UI order).
- **`test/ultramode.test.js`** (108 checks) — the Ultra Mode state machine with the real
  Contract / Universal / Scaffold / TestGen / Deploy engines and stubbed
  verification engines: happy path → `VERIFIED`; defect → bounded repair →
  `VERIFIED`; repair budget exhausted → `FAILED`; rollback of a worsening repair;
  cancellation (paused + mid-run); resume after a simulated crash with no
  regeneration; unsafe → `BLOCKED`; unsupported → `BLOCKED`; blocking-question →
  `NEEDS_INPUT` → answer → continue; browser-mode degradation; deterministic ids;
  traceability; secret redaction.

## Known limitations surfaced by the run (non-gating diagnostics)

- The in-renderer static validator's `new Function()` JS parse is blocked by the
  app's own strict CSP, so its `JS syntax error` findings are not load-bearing —
  `runEvidence()` (real `npm`) is authoritative and supersedes them.
- `connection-health.json` flags Node core modules (`require('fs')` …) and some
  relative specifiers as broken edges; the harness reports the count excluding
  Node core but does not gate on graph health.
- `runEvidence()` / `observe()` rewrite `decision-state.json` down to their own
  slice; the harness captures `counts` / `graphFingerprint` immediately after
  each `analyze()` instead of reading them back later.
- `desktop-observe.ensureServer()` reuses a dev server that is *already* listening
  on the detected port. If a previous crashed/killed run left its `node server.js`
  alive, the observer would crawl that stale (possibly already-repaired) workspace
  and silently invalidate the run. Both harnesses now call
  `electron/lib/freeport.js` `freePort(4319)` at startup to kill any stray
  listener first — if a run ever prints `freed port 4319 (killed …)`, a prior run
  did not shut down cleanly.

# Three-level verification result Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** "SOVEREIGN VERIFIED" appears only when everything that applies was checked and passed.

**Architecture:** `dist/engine.dod.js` computes a `level` next to the unchanged `PASS`, records why anything is unproven, and exposes two helpers. Every screen or file that shows or uses the verdict reads the level through those helpers.

**Tech Stack:** plain browser JavaScript in `dist/`, Node test runner `node test/run.js [name]`, Electron smoke and acceptance. No new dependency.

**Spec:** `docs/superpowers/specs/2026-11-29-verified-labels-design.md`

## Global Constraints

- Levels: `verified`, `unproven`, `failed`.
- Headlines, exactly: `SOVEREIGN VERIFIED`, `CHECKS PASSED — NOT FULLY PROVEN`, `NOT VERIFIED` (`BLOCKED` stays where a runtime is missing).
- The middle headline never contains `SOVEREIGN VERIFIED`.
- `PASS` keeps its present meaning ("nothing failed"). `engine.orchestrator.js`, `engine.llm.js` and `engine.recovery.js` keep using it to end their loops and are not changed.
- A saved record without `level` is never read as `verified`. Old certificates are not rewritten.
- No build script means the build is not needed. No test script means unproven.
- Work on `fix/verified-labels` only. No push, no merge, PR #17 untouched.
- Commit messages end with the attribution line the session gives.

## Review Focus

- A report that exists but is empty or unreadable (`{}`, a string): unproven, never verified, never a crash (Task 1).
- A contract with zero requirements or no ledger at all: not verified (Task 1).
- A `verified` record left from an earlier run next to a newer failing one: the newest record and its time decide; the builder page offers nothing (Task 5).
- A saved run state or certificate text saying `VERIFIED` while the record says otherwise: the record wins (Task 4).
- Counts shown as "N of M checks met" must not count unchecked checks as met (Task 5).

---

### Task 1: Level for web projects

**Files:**
- Modify: `dist/engine.dod.js` (`evaluate`, exports)
- Create: `test/verified-common.js`, `test/verified-levels.test.js`

**Interfaces:**
- Produces, on the `definition-of-done.json` record: `level: 'verified'|'unproven'|'failed'`, `unproven: string[]` (plain sentences), `notChecked: string[]` (criterion keys).
- Produces: `Engine.DoD.levelOf(dod): 'verified'|'unproven'|'failed'` (null/`PASS !== true` → `failed`; `PASS` without a known `level` → `unproven`), `Engine.DoD.headline(level): string`.
- Produces for tests: `world(opts?) -> { win, DoD, sov, evaluate() }` where `opts = { reports?: {name: value|undefined}, scripts?: object, claims?: array, requirements?: array, gates?: object }`.

- [ ] **Step 1: Write the helper**

```js
// test/verified-common.js
'use strict';
const fs = require('fs'); const path = require('path'); const vm = require('vm');
const REPORTS = {
  'connection-health.json': { broken: [] }, 'security-findings.json': { bySeverity: {} },
  'architecture-findings.json': { bySeverity: {} }, 'privacy-findings.json': { bySeverity: {} },
  'a11y-findings.json': { byImpact: {} }, 'visual-findings.json': { byImpact: {} },
  'dependency-intel.json': { byImpact: {}, licensesCompatible: true }, 'perf-findings.json': { present: true, healthy: true },
  'runtime-trace.json': { trace: [{ control: { name: 'Save' }, status: 'REAL' }] }, 'simulation-report.json': { signals: [] }
};
function world(opts) {
  const o = opts || {};
  const files = { '/package.json': JSON.stringify({ scripts: o.scripts || { test: 'node t', build: 'node b' } }), '/public/app.js': '1' };
  const sov = Object.assign({ 'execution-evidence.json': { gates: o.gates || { testsPass: true, buildPasses: true } } }, REPORTS, o.reports || {});
  for (const k of Object.keys(sov)) if (sov[k] === undefined) delete sov[k];
  const requirements = o.requirements || [{ id: 'R1', statement: 'Save works', acceptanceCriteria: [{ kind: 'control' }] }];
  const claims = o.claims || [{ requirementId: 'R1', claim: 'Save works', assertions: 1, failures: 0, confidence: 'VERIFIED', evidence: [{ result: 'PASS' }] }];
  const contract = { product: { name: 'demo' }, requirements, journeys: o.journeys || [] };
  const win = {}; win.window = win; win.console = { info() {}, log() {}, warn() {}, error() {} };
  win.Engine = {
    FS: { _data: Object.fromEntries(Object.keys(files).map((k) => [k, {}])), read: (p) => (p in files ? files[p] : null), isFile: (p) => p in files, exists: (p) => p in files },
    Sovereign: { read: (p) => (p in sov ? sov[p] : null), write: (p, d) => { sov[p] = d; } },
    Contract: { load: () => contract }, Ledger: { load: () => ({ claims, totals: { assertions: claims.length } }) }
  };
  vm.createContext(win);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'dist', 'engine.dod.js'), 'utf8'), win);
  return { win, sov, DoD: win.Engine.DoD, evaluate: () => win.Engine.DoD.evaluate() };
}
module.exports = { world };
```

If `evaluate()` reads files or reports through other calls than these, extend the stub to match; do not change the engine to fit the stub.

- [ ] **Step 2: Write the failing tests**

```js
// test/verified-levels.test.js
'use strict';
const { world } = require('./verified-common');
const manual = { requirementId: 'R2', claim: 'Feels fast', assertions: 0, failures: 0, confidence: 'UNVERIFIED', evidence: [{ result: 'NA' }] };

module.exports = async (t) => {
  const full = world().evaluate();
  t.deepEqual('levels: everything checked is verified', [full.PASS, full.level, full.unproven, full.notChecked], [true, 'verified', [], []]);
  const nobuild = world({ scripts: { test: 'x' } }).evaluate();
  t.equal('levels: no build script is not needed', nobuild.level, 'verified');

  const cases = [
    ['no test script', { scripts: { build: 'x' } }, 'testsSucceed'],
    ['no connection report', { reports: { 'connection-health.json': undefined } }, 'dependenciesConnected'],
    ['no security report', { reports: { 'security-findings.json': undefined } }, 'securityGatesPass'],
    ['no architecture report', { reports: { 'architecture-findings.json': undefined } }, 'architectureSound'],
    ['no privacy report', { reports: { 'privacy-findings.json': undefined } }, 'privacyRespected'],
    ['accessibility could not check', { reports: { 'a11y-findings.json': { note: 'not applicable', byImpact: {} } } }, 'accessibilityPass'],
    ['no visual report', { reports: { 'visual-findings.json': undefined } }, 'visualIntegrityPass'],
    ['no dependency report', { reports: { 'dependency-intel.json': undefined } }, 'licensesCompatible'],
    ['performance not present', { reports: { 'perf-findings.json': { present: false } } }, 'performanceHealthy'],
    ['unreadable report', { reports: { 'privacy-findings.json': 'garbage' } }, 'privacyRespected'],
    ['empty report', { reports: { 'architecture-findings.json': {} } }, 'architectureSound'],
    ['manual-only requirement', { claims: [manual] }, 'acceptanceCriteriaPass'],
    ['journeys defined, no evidence', { journeys: [{ id: 'J1' }] }, 'acceptanceCriteriaPass'],
    ['localisation asked, no report', { requirements: [{ id: 'R1', statement: 'Translate into French (localisation)' }] }, 'acceptanceCriteriaPass']
  ];
  for (const [name, opts, key] of cases) {
    const d = world(opts).evaluate();
    t.deepEqual('levels: ' + name, [d.PASS, d.level, d.notChecked.includes(key), d.unproven.length > 0], [true, 'unproven', true, true]);
  }

  const red = world({ gates: { testsPass: false, buildPasses: true } }).evaluate();
  t.deepEqual('levels: a failing test is failed', [red.PASS, red.level], [false, 'failed']);
  t.equal('levels: no requirements is not verified', world({ requirements: [], claims: [] }).evaluate().level === 'verified', false);

  const { DoD } = world();
  t.deepEqual('levels: reading old records', [DoD.levelOf(null), DoD.levelOf({ PASS: true }), DoD.levelOf({ PASS: true, level: 'x' }), DoD.levelOf({ PASS: false, level: 'verified' })], ['failed', 'unproven', 'unproven', 'failed']);
  t.deepEqual('levels: headlines', ['verified', 'unproven', 'failed'].map(DoD.headline), ['SOVEREIGN VERIFIED', 'CHECKS PASSED — NOT FULLY PROVEN', 'NOT VERIFIED']);
};
```

- [ ] **Step 3: Run** `node test/run.js verified-levels` — Expected: FAIL (`level` undefined, `levelOf` is not a function).
- [ ] **Step 4: Implement** in `dist/engine.dod.js`. A report counts as present only if it is an object with at least one of the fields that check reads (`broken`, `bySeverity`, `byImpact`, `present: true`, `licensesCompatible`) and no `note`. A requirement is proven when its claim has `failures === 0` and at least one `evidence` entry with `result === 'PASS'`. Journeys apply when `contract.journeys` is non-empty (proven only if `journey-evidence.json` is present with `covered >= total > 0`). Localisation applies when a requirement matches `/locali[sz]|translat|i18n|multi-?lingual|right-to-left|\bRTL\b/i`. Quality applies only when `qualityGated`. `PASS` and `criteria` are computed exactly as before.
- [ ] **Step 5: Run** `node test/run.js verified-levels` then `node test/run.js pipeline` — Expected: both PASS.
- [ ] **Step 6: Commit** `git add dist/engine.dod.js test/verified-common.js test/verified-levels.test.js; git commit -m "DoD: add verified / unproven / failed levels for web projects"`

### Task 2: Level for target projects

**Files:** Modify `dist/engine.dod.js` (`targetEvaluate`, `iosTargetEvaluate`, `stagedTargetEvaluate`); Test `test/verified-targets.test.js`

**Interfaces:** Consumes Task 1's fields and `world()` (add `opts.target`, setting `contract.target`). Produces the same three fields on every target record.

- [ ] **Step 1: Failing tests.** For `evm` with `blockchain-evidence.json = { status: 'PASS', contracts: ['A'], assertions: [{ pass: true }], steps: [] }` and all reports: `level === 'verified'`; with `privacy-findings.json` removed: `'unproven'`. For `desktop` with `{ status: 'PASS', stages: { sourceGeneration: 'PASS', compileCheck: 'PASS', test: 'PASS' } }` (evidence file name as in the engine): `'verified'`; `status: 'PARTIAL'` → `'unproven'`; `test: 'SKIPPED'` → `'unproven'`. For `extension` and `ios`, which have no test stage: a passing record is `'unproven'` with an `unproven` entry matching `/test/i`. A failing record of each is `'failed'`.
- [ ] **Step 2: Run** `node test/run.js verified-targets` — Expected: FAIL.
- [ ] **Step 3: Implement** with one shared function that all four record builders call: unproven when `partial`, when security, architecture or privacy reports are absent, when tests did not run, or when a requirement is unproven by Task 1's rule.
- [ ] **Step 4: Run** `node test/run.js verified-targets` and `node test/run.js stacks` — Expected: PASS.
- [ ] **Step 5: Commit** "DoD: levels for target projects"

### Task 3: Certificate

**Files:** Modify `dist/engine.dod.js` (`certificate`); Test `test/verified-certificate.test.js`

**Interfaces:** Consumes `level`, `unproven`, `notChecked`, `headline`. Produces: every certificate's status line is `- **Status:** **<headline>**` (`**BLOCKED** — reason` unchanged); an unproven certificate has a section `## Not proven` with one `- ` line per entry; a gate row whose key is in `notChecked` reads `NOT CHECKED`.

- [ ] **Step 1: Failing tests.** Verified world: certificate matches `/- \*\*Status:\*\* \*\*SOVEREIGN VERIFIED\*\*/` and not `/NOT CHECKED|## Not proven/`. World without `visual-findings.json`: matches `/CHECKS PASSED — NOT FULLY PROVEN/`, does not match `/SOVEREIGN VERIFIED/`, matches `/Visual integrity\s+\| NOT CHECKED/` and `/## Not proven\n\n- /`. Failing world: `/\*\*NOT VERIFIED\*\*/`. A saved record `{ PASS: true, criteria: {} }` with no level renders the middle headline. For desktop `status: 'PARTIAL'` and an ios partial record: no `/SOVEREIGN VERIFIED/`.
- [ ] **Step 2: Run** `node test/run.js verified-certificate` — Expected: FAIL.
- [ ] **Step 3: Implement.** All four certificate branches take the status from `headline(levelOf(dod))`.
- [ ] **Step 4: Run** `node test/run.js verified-certificate` and `node test/run.js pipeline` — Expected: PASS. If `pipeline` now gets the middle headline, assert the headline its evidence supports and the listed reasons.
- [ ] **Step 5: Commit** "DoD: certificate follows the level"

### Task 4: Delivery, release notes, decisions, agents, audit

**Files:** Modify `dist/engine.delivery.js` (`dodSummary`, `verdict`), `dist/engine.release.js` (`verdict`, `notes`), `dist/engine.decisions.js` (release decision), `dist/engine.agents.js` (verify step, pipeline record), `dist/engine.audit.js` (delivery measure); Test `test/verified-readers.test.js`, and update `test/delivery.test.js`, `test/release-cicd.test.js`, `test/decisions.test.js`

**Interfaces:** Consumes `Engine.DoD.levelOf`, `Engine.DoD.headline`. Produces: delivery and release `verdict` is `'VERIFIED' | 'UNPROVEN' | 'NOT VERIFIED' | 'UNKNOWN'` (`'UNVERIFIED'` stays for release with no record). `'PARTIAL'` is no longer produced.

Rules: the `definition-of-done.json` record decides. A saved `ultramode-run.json` result can lower the verdict, never raise it. Without a record, or without `Engine.DoD`, nothing is `'VERIFIED'` and certificate text alone gives `'UNKNOWN'`.

- [ ] **Step 1: Failing tests**, one per reader, each with a record `{ PASS: true, level: 'unproven', unproven: ['no visual check'], criteria: {} }`, a certificate containing `SOVEREIGN VERIFIED` and a run `{ result: 'VERIFIED' }`: delivery manifest verdict `'UNPROVEN'`; release notes contain `CHECKS PASSED — NOT FULLY PROVEN` and not `SOVEREIGN VERIFIED`; changelog contains `not fully proven` and not `all 0 criteria PASS`; decision log text matches `/not fully proven/i` and not `/Shipped as SOVEREIGN VERIFIED/`; agent verify note equals the middle headline and the pipeline record has `sovereignVerified: false`; audit delivery measure stays `pct: 60` for `unproven` and `verified`, and is not measured for `failed`. Then with `level: 'verified'`: each says verified.
- [ ] **Step 2: Run** `node test/run.js verified-readers` — Expected: FAIL.
- [ ] **Step 3: Implement** in the five engines.
- [ ] **Step 4: Run** `node test/run.js verified-readers`, `delivery`, `release-cicd`, `decisions`, `quality-audit` — Expected: PASS. Existing tests that seed only certificate text must seed a record with `level: 'verified'`.
- [ ] **Step 5: Commit** "Show the verification level in delivery, release, decisions, agents and audit"

### Task 5: Builder page

**Files:** Modify `dist/app.builder.js` (`memEvidence`, `certVerified`, `reverify`, `counts`, the plan summary near line 301); Test `test/builder-memory-ui.test.js`, `test/builder-claw-ui.test.js`

**Interfaces:** Consumes `level`, `notChecked`, `levelOf`, `headline`. Produces: re-verify message `Certificate: SOVEREIGN VERIFIED | CHECKS PASSED — NOT FULLY PROVEN | not verified (as reported by the builder's own records).`; "checks met" counts criteria that are `true` and not in `notChecked`.

- [ ] **Step 1: Failing tests.** A record with `PASS: true, level: 'unproven', notChecked: ['b'], criteria: { a: true, b: true }`: no note is offered; re-verify says `1 of 2 checks met. Certificate: CHECKS PASSED — NOT FULLY PROVEN`; SovereignClaw gets `outcome` not `'verified'` and `checksMet: 1`. A record with no `level` and a `**SOVEREIGN VERIFIED**` certificate: nothing offered. A `verified` record older than the run's start: nothing offered. Add `level: 'verified'` to the existing verified fixtures.
- [ ] **Step 2: Run** `node test/run.js builder-memory-ui` and `node test/run.js builder-claw-ui` — Expected: new assertions FAIL.
- [ ] **Step 3: Implement.** Offers and `'verified'` outcomes require `levelOf(d) === 'verified'` plus the existing certificate and time checks.
- [ ] **Step 4: Run** `node test/run.js builder` — Expected: PASS.
- [ ] **Step 5: Commit** "Builder page: only a verified level counts as verified"

### Task 6: Acceptance runs and proof

**Files:** Modify `electron/acceptance.js` (around lines 282 and 499), `electron/acceptance-build.js` (lines 101, 169), `electron/acceptance-builder-ws.js` (lines 162-245), `README.md` (the VERIFIED wording), spec (record observed levels)

- [ ] **Step 1: Update the checks.** Each asserts that the certificate headline equals `headline(level)` of the saved record, that an `unproven` record lists at least one reason, and that `SOVEREIGN VERIFIED` appears only when `level === 'verified'`. The re-verify regex accepts the three messages.
- [ ] **Step 2: Update README** to describe the three levels and what keeps a project from being verified, including manual requirements and that tests are not counted.
- [ ] **Step 3: Run** `npm test` (in the background) — Expected: 0 failed.
- [ ] **Step 4: Run** `npm run smoke` and `npm run acceptance` — Expected: exit 0, no renderer errors, all checks pass. Record in the spec which level each acceptance project reached and why. `acceptance-builder-ws.js` needs a live model; if not run, say so there.
- [ ] **Step 5: Commit** "Acceptance and README follow the verification levels"

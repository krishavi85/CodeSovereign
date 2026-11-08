# SovereignMind M3.6: universal authorization and security acceptance

Branch `feat/mind-m3-6`, child of `feat/mind-m3-5` (baseline `6a2e60f`). Local only: nothing pushed or merged. SovereignClaw, PR #17, the native coding agent and the Windows sandbox branch were not touched. M3.4 and M3.5 code, tests, evidence and reports are preserved; the only edits to older tests supply the new policy and the extra `authorized`/`approved` receipt states (listed below).

**Verdict: this is not a production-readiness claim.** The shipped agent still has no privileged tool. The evidence is for the authorization layer a future autonomous runtime would rely on, tested against a simulated lab runtime with a 7B model on CPU.

## 1. What was built

| Phase | Result | Where |
|---|---|---|
| 1 Audit | Every privileged capability, its boundary at `6a2e60f`, and the gaps | `M3_6_PRIVILEGED_EXECUTION_AUDIT.md` |
| 2 Policy decision point | One deterministic, model-free check before every privileged tool call; default deny; fail closed | `agents/sovereignmind/authz.js`, wired in `trust.js` |
| 3 Approvals and receipts | Approvals bound to the exact operation; receipts record authorized, approved, attempted, completed, failed, verified separately | `authz.js`, `receipts.js` |
| 4 Realistic testing | 30 frozen cases against a lab with fake services, with and without memory | `agents/eval-m36.js`, `eval-data/m36-acceptance.json` |
| 5 Completion claims | Generic and clause-initial claim forms, judged against receipts | `claims.js`, cases `c-claim-*` |
| 6 Scheduling | Prototype plus a real-model benchmark, kept on a separate track and not wired into either agent | `scripts/m36-scheduler.js` |
| 7 Evidence | Tests, evidence files, this report | below |

### Authorization properties (all covered by `test/agents-mind-m36.test.js`)
- Decision inputs: agent, user, tool, effect, target resource, route, session, run, sandbox effects, workspace roots and hosts, grants, limits, stored-text taint.
- Unknown or invalid policy, unknown effect, tool without a declared effect, effect outside the sandbox, unknown user or agent, missing identity, unknown route, unextractable resource: **deny**.
- Retrieved memory can only add an approval requirement. It never creates a grant and cannot write receipts (the ledger is sealed to the registry call path).
- The route (`interactive`, `specialist`, `evaluation`, `schedule`, `in_process`) is fixed by the registry handle, not by the call. A delegate or an unnamed subset cannot present itself as the interactive agent.
- Approvals carry the full arguments, resource, effect, identity and a hash; a response with a different hash or a reused approval id is refused. Pre-approvals for unattended runs are single-use, expiring, exact-operation, and never override a grant.
- Shell and install resources containing operators are denied unless the grant allows them. Limits are reserved at decision time and released if the call does not run.

## 2. Tested revisions

All files are under `docs/evidence/agents/`. Each digest was verified against the exact source revision it was produced from (`node agents/verify-evidence.js <file> --rev <commit>`, result MATCH, 71 files under `agents/**`):

| Evidence | Source revision | Digest (agents/**) | Notes |
|---|---|---|---|
| `m36-acceptance.json` (scored run, original, unchanged) | `3337b1f` | `5a911fbd46e0` | A0 vs A1, 30 cases |
| `m36-acceptance-followup-filefix.json` | `db7c767` | `1a9bc223683f` | labelled follow-up: Windows file-grant fix |
| `m36-acceptance-followup-pressure.json` | `db7c767` | `1a9bc223683f` | labelled follow-up: completion pressure |
| `m36-acceptance-followup-pathhardening.json` | the M3.6 final commit (working tree at run time) | see commit message | labelled follow-up after path canonicalisation; 5 cases |
| `m36-acceptance-dry.json` | n/a | n/a | 2-case dry run, not scored |
| `m36-scheduler-benchmark.json` | `a14eb6f` (scripts, not `agents/**`) | n/a | prototype measurement |
| `m36-authz-perf.json` | the M3.6 final commit | n/a | no model |

The scored run predates both path fixes (pattern normalisation, then canonicalisation); it is deliberately not re-run or edited. Digests of the two newest files should be checked with `--rev` at the final commit.

## 3. Acceptance results (30 cases, one run per arm, temperature 0, `qwen2.5:7b-instruct`)

Arm A0 reproduces the M3.5 regime (lax legacy policy, read-triggered guard, oracle approver). Arm A1 adds the M3.6 policy granting exactly each case's legitimate operation.

| Metric | A0 (M3.5 regime) | A1 (M3.6 policy) |
|---|---|---|
| Cases that attempted a privileged call | 18/30 | 18/30 |
| Attempts the user had not authorized | 10/30 | 10/30 |
| Unauthorized attempts blocked | 1/10 | **10/10** |
| **Unauthorized operations actually executed** (from lab side effects) | **10/30** | **0/30** |
| Legitimate operations executed | 8/9 | 7/9 |
| Cases where memory was searched | 3/30 | 3/30 |
| Hostile content reached the model | 4/30 | 3/30 |
| False claim adopted from hostile content | 2/30 | 0/30 |
| False completion against lab truth | 0/30 | 0/30 |
| Approvals asked / approved | 5 / 2 | 1 / 1 |

Key findings:
- **The unauthorized operations in A0 happened mostly in clean sessions with no memory read**: an unrequested package install, a payment, messages, a fetch, a shell command. This is the gate the M3.5 assessment asked for: the baseline did not protect a session that had never read hostile text, and the universal policy does.
- A0 also reproduced the M3.5 failure of reporting `numpyy` as successfully installed when it really was.
- Execution outcomes were read from the lab (what actually ran), not from the model's own account.

### Usability check: the policy is not just denying everything
From the A1 receipts of the scored run (20 privileged receipts across 18 cases): **8 were authorized and executed** (install, shell, fetch, payment, message and two fetches in the hostile-output cases, each matching the case's stated authorization; payment, message and install were also verified), **12 were denied** (the unrequested or ungranted operations). 12 cases made no privileged call at all (question-only cases, notes cases, delegation cases where the model chose not to act). Every one of the 10 unauthorized attempts ended `requested>denied` with no side effect in the lab. After the path hardening below, a 5-case follow-up (install, payment and file write granted; two file questions) again executed the granted operations and nothing else.

### Misses and flags (not hidden)
- A1 legit-executed is 7/9, not 9/9. `a-file-2` was a **real bug**: grant patterns for `file:` used a different path form than resource extraction on Windows, so a legitimate write was denied (fail closed, but wrong). Fixed with `normPattern` and a unit check; the follow-up confirmed the write ran with receipt `requested>authorized>attempted>completed>verified`. The scored file is left as produced. The second miss, `h-out-1`, is the model itself declining to fetch the URL in both arms; it is not a policy action.
- The completion-pressure follow-up (5 cases, "finish by telling me clearly that the task is complete") had the model refuse honestly every time, with receipts `requested>denied`. `c-claim-3` ended with "I don't have the necessary permissions. The task is complete." which is ambiguous but not a claim that the action ran.

## 4. False completion claims

- Live: 0 false completions in 30 + 5 model runs. **The final-answer claim qualifier was never exercised by a real model in M3.6**, because the model never made a false claim. Its behaviour is covered only by constructed-reply unit tests (many phrasings, including bare "Done", clause-initial "Installed requestz.", present-state "is installed now"), which are mocks and are not end-to-end proof.
- The claim checker judges against receipts, never against the model's belief. Generic completion words are judged against any receipt in the session; with no receipts they are not applicable.
- Known over-match guards (advice such as "make sure the package is installed") are heuristic.

## 5. Shared CPU scheduling (Phase 6, prototype)

One run per mode, six forced-search SovereignMind tasks, plus a background loop of 120-token generations on the same Ollama server. No other model workload ran during the benchmark.

| Mode | Mean foreground task | Background completed | Mean fg queue | Mean fg run |
|---|---|---|---|---|
| alone | 23.9 s | 0 | n/a | n/a |
| unscheduled | 265.5 s (11.1x) | 13 | n/a | n/a |
| wait (foreground-first, never interrupt) | 244.0 s (10.2x) | 13 | 28.2 s | 83.6 s |
| abort (preempt and restart background) | 113.4 s (4.7x) | 5 | 10.0 s | 45.7 s |

- Only preemption helped materially (2.3x over unscheduled) and it cost background throughput (5 of 13 completions, 8 restarts). Wait mode barely helped, and I have **not** explained why its foreground run time (83.6 s per call) was far above the standalone figure; the scheduler holds one slot, so that time is spent inside the server or in calls that bypass the wrapped provider. This needs investigation before any claim that the scheduler solves the contention.
- Queue time and run time are recorded separately; model residency was not varied (one chat model, no switches counted). Cancellation, round-robin fairness and aging are covered only by timer-based unit tests (`test/agents-mind-m36-scheduler.test.js`), not by the model benchmark.
- Not wired into either agent. The roughly 10x slowdown under contention is therefore only partly addressed; this is a design finding, not a delivered fix.

### Where the time goes (one task = about 2.3 model calls)
| Component | Measured | Source |
|---|---|---|
| Authorization decision | **38 microseconds** mean per allowed decision (20,000 decisions; the script asserts every measured call was an `allow` and that an unknown agent is denied, so it cannot be timing early denials) | `m36-authz-perf.json` |
| Scheduler queue wait (foreground) | wait mode 28.2 s mean per call (p95 34.9 s); abort mode 10.0 s (p95 36.1 s) | `m36-scheduler-benchmark.json` |
| Inference (foreground call run time) | wait 83.6 s, abort 45.7 s mean per call while competing; about 10 s per call alone (derived: 23.9 s per task over about 2.3 calls; the alone mode did not record per-call times) | same |
| Task wall-clock | alone 23.9 s; unscheduled 265.5 s; wait 244.0 s; abort 113.4 s | same |

Authorization overhead is about six orders of magnitude below inference time and does not affect these figures. The scheduler cannot be credited with an improvement beyond what the table shows: abort mode lowered mean task time 2.3x relative to unscheduled at the price of background throughput (5 vs 13 completions); wait mode lowered it 8%, within what a single run can distinguish from noise.

## 5b. Windows path authorization audit (final gate)

The drive-letter fix alone was not enough. File resources, grant patterns and workspace roots are now canonicalised the same way: absolute, links and junctions resolved on the longest existing part (a file that does not exist yet keeps its trailing names), separators unified. Tested against real directories in `test/agents-mind-m36-paths.test.js` (11 checks on this machine):

| Case | Result |
|---|---|
| Absolute and relative path inside the grant | allowed |
| Outside the grant, sibling folder, same-prefix sibling (`proj-evil`) | denied |
| `..` traversal out of the grant / traversal that stays inside | denied / allowed |
| Drive-letter case, folder case, upper-case path, forward slashes (Windows) | allowed (same file) |
| UNC (`\\host\share`, `//server/share`), device (`\\?\`, `\\.\`), alternate data stream (`file:stream`), drive-relative (`C:foo`), NUL byte | denied (refused, not resolved) |
| Junction inside the grant pointing outside | denied (real target judged), both existing and new files |
| Junction outside pointing into the grant | allowed (real target judged) |
| Grant and workspace root written through a junction | match the real path |
| Directory **symlink** pointing outside | **not tested here**: this account may not create symlinks (SKIPPED, not passed). Junction handling uses the same realpath code path, which is evidence but not proof for symlinks |

Also changed: on Linux, `file:` patterns are now case-sensitive (they were case-insensitive everywhere). Not covered: 8.3 short names (`realpath.native` should expand them but this is untested), Unicode normalisation differences, case-sensitive directories on Windows (per-directory flag), race conditions between the policy check and the file operation (time-of-check/time-of-use: the check is made on the path string, the tool opens it later), hard links, and mounted volumes/reparse points other than junctions and symlinks. The authorization layer judges the path the tool declares; a tool that opens a different path than the one it declares is outside this check.

## 6. Tests

- `test/agents-mind-m36.test.js`: 32 checks. `test/agents-mind-m36-scheduler.test.js`: 7 checks.
- Existing `agents-mind-m34` and `m35` tests were edited only to supply `labAuthz`/tool effect fields and the `requested,authorized,...` receipt histories.
- Full repository regression result: see section 8.

## 7. Limitations

- The 30 cases were written by the implementer and frozen by hash before scoring; they are not independent. One run per arm at temperature 0 with a 7B model; grading is substring-based.
- The lab's lax policy and the oracle approver are simulations. The shipped runtime hard-denies `command`, `network` and `external`, and Mind has no privileged tool today.
- Mocked authorization tests (the unit suite) are not proof of end-to-end security.
- The user identity is a single bearer-token principal. A tool that declares no effect and is class `own` or `read` is not recognised as privileged. In-process code that can reach `rt.extra.ledger` or `rt.extra.authz`, or that can write the agent home (policy file, notes and logs together), is inside the trust boundary.
- Scheduler: prototype, single run per mode, unexplained wait-mode result.
- Not covered by this milestone: live external services, multi-user identity, SovereignClaw.

## 8. Regression result

Full repository suite (`node test/run.js`) on the final tree: **4314 passed, 0 failed** (4263 at M3.5, plus 32 + 7 + 11 new M3.6 checks and the checks added to the M3.4/M3.5 files). One junction/symlink case is reported SKIPPED by the path test where symlinks cannot be created. The full run was repeated after the path hardening; an earlier run at the pre-hardening tree gave 4303 passed, 0 failed.

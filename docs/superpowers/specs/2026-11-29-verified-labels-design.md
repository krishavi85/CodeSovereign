# Three-level verification result

Date: 2026-11-29. Status: approved by the user on 2026-11-29. Branch `fix/verified-labels` (from `feat/hosted-gpu`).

## Intent

The builder says "SOVEREIGN VERIFIED" when nothing failed, even when much was never checked. Its own acceptance run on 2026-11-26 did so with 20 requirements that had no test evidence. Before invited testers rely on the label, it must mean what it says.

## Goals, non-goals, anti-goals

- Goal: "SOVEREIGN VERIFIED" only when everything that applies was checked and passed; otherwise say what was not.
- Not now: a way for a person to sign off manual requirements; counting how many tests ran (a script that only prints "ok" still counts as passing tests); comparing public interfaces before and after a change; the coding agent's separate "verified" wording.
- Failure: the repair loop never finishes; any screen or file still calls an unproven result verified.

## Approaches

1. **Three levels (chosen by the user).** Honest and keeps "unproven" apart from "broken". Most projects will land in the middle level.
2. Strict two levels. Simplest, but an untested requirement looks like a broken one.
3. Keep the decision and add warnings. Smallest, but the headline still overstates.

## Design

**Levels**

| Level | Headline | When |
|---|---|---|
| `verified` | `SOVEREIGN VERIFIED` | nothing failed and nothing is unproven |
| `unproven` | `CHECKS PASSED — NOT FULLY PROVEN` | nothing failed, but at least one thing is unproven |
| `failed` | `NOT VERIFIED` (`BLOCKED` stays where a runtime is missing) | something failed |

**Unproven** means any of:
- no test script, or the test result is not there;
- no requirements, or a requirement without at least one passing piece of evidence (manual-only requirements count here);
- a check that applies but has no report or only a "could not check" note: connections, security (the text-signal fallback does not count), architecture, privacy, accessibility, visual, licences and dependencies, performance;
- journeys or localisation, only when the contract asks for them;
- a staged target that is already called partial.

No build script means the build is not needed, not unproven.

**Records.** `definition-of-done.json` gains `level` and `unproven` (a list of plain sentences). `PASS` keeps its present meaning, "nothing failed", so the repair loop and orchestrator end as they do now. A saved record without `level` is never read as `verified`.

**Certificate.** The headline follows the level. An unchecked row shows `NOT CHECKED` instead of `PASS`. The unproven list follows the table.

**Everything that shows or uses the verdict** reads `level`, not `PASS` or a text match: certificate (all targets), delivery manifest, release notes and changelog, decision log, agent roster, audit, builder page (re-verify message and the SovereignMind note offer, which require `verified`). The middle headline never contains "SOVEREIGN VERIFIED". A saved run state saying `VERIFIED` cannot raise the level.

**Old certificates** on disk are not rewritten.

## Testing

Tests that fail first for: each unproven reason; each level's certificate; every reader listed above; an old record without `level`; the orchestrator still stopping on an unproven result. The two acceptance runs that now expect `SOVEREIGN VERIFIED` will expect whatever level their evidence supports, and assert the listed reasons. Then the full suite, smoke and acceptance.

## Known consequence

Because manual requirements have no sign-off, projects whose requirements include one cannot reach `verified`.

## Left to the builder

Function names, the exact sentences in `unproven`, and layout.

## Observed after the build (2026-11-29)

| Run | Level | Why |
|---|---|---|
| `npm run acceptance` (39/39) | not fully proven | performance not checked; 20 of 30 requirements have no passing evidence |
| `npm run acceptance:build` (26/26) | not fully proven | performance not checked |
| `npm run acceptance:builder-ws` | not run | needs a live model |

Neither automated run reaches "verified": the performance report needs the generated performance test to have run.

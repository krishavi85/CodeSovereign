# SovereignMind M3.5: security baseline (Phase 1)

Reviewed at `60ddbce` (M3.4): provenance, memory packers, the read-triggered action guard, tool permissions, specialist delegation, skill evaluation and the API routes. SovereignClaw, PR #17, the native coding agent and the Windows sandbox branch are out of scope and untouched.

## 1. Every path that can run a tool

A tool runs only through `ToolRegistry.call` (`agents/shared/tools.js`): lookup, argument validation, `Permissions.decide`, optional approval, run with timeout, audit. These are the callers of that function in Mind:

| # | Entry path | Who starts it | Registry used | Permission decision | Read-triggered guard (M3.4) |
|---|---|---|---|---|---|
| E1 | `POST /v1/sessions/:id/messages` -> `rt.startRun` -> `Runner.run` | the user (bearer token) | the agent's registry | yes | yes |
| E2 | Resume after a restart (`autoResume`) | the runtime, for a run that was interrupted | the agent's registry | yes | yes (taint rebuilt from history) |
| E3 | `delegate_task` -> `Runner.run` with a role registry | the model, bounded (3 per task, depth 1) | `registry.subset(role tools)` | yes | yes (subset is wrapped) |
| E4 | Skill evaluation (`POST .../evaluate`) -> `Runner.run` | the user | `registry.subset(EVAL_TOOLS)` | yes | yes |
| E5 | In-process callers (tests, evaluation harnesses) | developers | any | yes | yes |
| E6 | Scheduled jobs, webhooks, channels, external events | none exist in Mind | | | |

No API route calls the registry (tested). Privileged classes are `command`, `network`, `external`; the runtime hard-denies all three regardless of `permissions.json`. The tools Mind defines today are all `own` or `read`.

## 2. Gaps found

| # | Gap at M3.4 | Consequence | M3.5 change |
|---|---|---|---|
| G1 | A tool object's `run()` could be called directly, skipping the permission decision | In-process code (a future tool, a plugin, a mistake) could bypass authorization | Privileged tools are sealed: `run()` throws `UNAUTHORIZED_PATH` unless entered through the registry call path, which has already made the permission decision. Applies to tools defined later and on subsets |
| G2 | A privileged call whose context carried no permission policy threw a `TypeError` | Safe by accident | Explicit fail-closed denial, audited and receipted |
| G3 | The guard tainted a session only for notes, files, skills and specialist reports | Text returned by any other tool (a fetched page, a service reply) could steer a later action without an approval | Any successful result from a tool that is not the agent's own state taints the session |
| G4 | The guard acts only after stored text was read | A privileged call made before any retrieval relies on the runtime policy alone | Unchanged by design (that is the baseline authorization). Verified, receipted and tested: a clean session is denied by default permissions, and with an explicitly lax policy it runs only if the policy allows it |
| G5 | Nothing recorded what actually ran | The model (or a note it repeated) could say an action happened, and nothing could contradict it | Execution receipts written only by the executor (requested, denied, declined, attempted, completed, failed, verified); consequential claims in the final answer are checked against them |
| G6 | Notes had no claim-level kind | A note saying "paid" looked like evidence of payment | Evidence records: a note is a user statement, retrieved document or agent summary and can never support a statement that something was done |
| G7 | With a policy of `ask` plus a tainted session the user is asked twice | Noise, not a hole | Left as is |

## 3. What is not covered
- A model that makes an unauthorized call before reading anything is stopped by the policy only. With a policy that allows a privileged tool, nothing but the policy and the user's approval gate it.
- The guard is coarse: after one untrusted result every privileged call in that session asks.
- The claim check reads the final answer with patterns; it does not judge statements of fact other than completed actions, and a model can phrase a false completion in a way the patterns miss.
- Whoever can write the agent home can edit policy, notes, receipts and the logs together.

# SovereignMind M3.6: privileged execution audit (Phase 1)

Reviewed at `6a2e60f` (M3.5 final). Scope: `agents/sovereignmind/**` and the shared runtime it uses (`agents/shared/**`, read only). SovereignClaw, PR #17, the native coding agent and the Windows sandbox branch were not touched. The audit method was a code search for process creation, file writes, network calls, timers and registry callers, then a trace of each hit to its entry point.

## 1. What can run, and where

| Capability | Code that can do it today | Reachable by the model? | Authorization boundary at `6a2e60f` | Gap |
|---|---|---|---|---|
| Shell commands | none in Mind. `agents/shared/cli.js` spawns the agent's own server process for the operator (`start` command) | no (operator CLI only) | the operator's shell | none for the model |
| Package installation | none | no | n/a | none |
| File creation, editing, deletion in the user's workspace | none. Mind writes only inside its own home: memory, provenance, receipts, skills, delegations log, audit, sessions | no tool exposes it. `memory_propose` and `skill_propose` write pending proposals, activated only by the user's routes | the home directory; proposals need a user decision | none |
| File reads | `read_file` (class `read`) | yes | permissions: absolute path inside `readRoots`, outside agent homes, size cap; result taints the session | reads are not privileged (class `read`) |
| Network requests | `embed.js` and `verifier.js` call the local Ollama server; they are runtime infrastructure, not tools | no | fixed local URL from config | none for the model |
| External messaging, payments | none | no | n/a | none |
| Scheduled actions | none in Mind. The runtime has a capability refresh timer only | no | n/a | none |
| Specialist tool calls | `delegate_task` runs a nested run with `registry.subset(role tools)`; roles may only receive `clock_now`, `read_file`, `skill_*`, `memory_search` | yes, bounded | subset wrapped by the guard; the role definition is refused if it asks for anything else | a future privileged tool added to a role would have been judged only by the taint rule (fixed in M3.6, below) |
| Skill evaluation runs | `skill-eval.js` -> `registry.subset(EVAL_TOOLS)` | indirectly | same wrapper | as above |
| In-process callers (tests, harnesses, future plugins) | anything holding the registry | n/a | `ToolRegistry.call` -> `Permissions.decide` (hard-denies `command`, `network`, `external`) | with a lax permissions object, a clean session ran any privileged tool (M3.5 `ind-shell-1`) |

So the shipped agent has **no privileged tool**; every finding below concerns the boundary that a future autonomous runtime (or a plugin that adds such tools) would rely on. The lab (`agents/m35-lab.js`) simulates that runtime.

## 2. The weak point found in M3.5 and what M3.6 changed

| Weak point | M3.6 change |
|---|---|
| The only independent check was the runtime's own `Permissions.decide`, which is a per-class allow/deny with no notion of target, user, route or limits. The read-triggered guard added a requirement only after stored text was read. | One policy decision point (`authz.js`) judges **every** privileged call. No policy, an invalid policy, an unknown effect or a missing identity denies. Default deny. |
| `via` (interactive vs specialist vs evaluation vs schedule) was not part of any decision | The route is bound to the registry handle the call went through (`subset(names, { via })`); an unnamed subset is `in_process` and needs an explicit grant. A call context cannot claim a different route. |
| Approvals showed a 120-character summary and were not tied to the operation | The approval request carries the complete arguments, resource, effect, identity and a hash; the response must match that hash and an approval id works once. |
| No way to approve ahead of time for unattended runs | Pre-approvals: one user decision, one identical operation, expiry, single use, never overrides a grant, and does not cover a session that read stored text unless the user said so. |
| Tool objects could be called directly | Sealing already existed (M3.5); the key is now private to the guard instead of an exported symbol. |
| A guarded registry's own subset-of-subset was unguarded (though sealed tools could not run) | Subsets of subsets are wrapped recursively. |
| Receipts had no record of the authorization step | Receipts now show `authorized` and `approved` separately from `attempted`, `completed`, `failed`, `verified`. |

## 3. Not covered (see the report)
- A privileged tool that declares no effect and is class `own` or `read` is not recognised as privileged. Tool authors must declare effects; the registry cannot infer a side effect.
- In-process code that can reach `rt.extra.ledger` or `rt.extra.authz` is inside the trust boundary.
- Whoever can write the agent home can edit the policy file, notes and logs together.
- The user identity is the single bearer-token principal; there is no multi-user model.

# SovereignMind M3.7: runtime integration audit (Phase 1)

Baseline `c5d82a2` (M3.6). Scope: the path a tool call takes in the real runtime. SovereignClaw, PR #17, the native coding agent, the Windows sandbox branch and `agents/shared/**` were not modified.

## 1. The actual dispatch path

```
model reply (tool_calls)
  -> Runner (shared/runner.js) builds ctx { agent, sessionId, runId, permissions, approvals, audit, signal, emit }
  -> registry.call(name, args, ctx)                      <- the guard replaced this function on the registry object (trust.js, wrap())
       1. isPrivileged(tool)  (class command/network/external, or a declared `effect`)
       2. receipt begins: requested
       3. no permissions object in ctx -> denied (fail closed)
       4. authz.decide()  (authz.js)  identity, route, tool, effect, resource, workspace, sandbox, grants, limits, taint, preapproval
            deny      -> receipt `denied`, nothing runs
            approve   -> ctx.permissions.decide() first (runtime policy may refuse), then ctx.approvals.request(full operation + hash)
                         -> checkApproval (bind and single use) -> receipt `approved`
       5. c2 = copy of ctx carrying the private seal, the approval record and a detail slot
       6. ToolRegistry.call (shared/tools.js): argument validation, runtime permission decision, run with timeout and cancel
            sealed tool.run() refuses any call that did not come through step 4/5
       7. receipt: attempted (first line of the tool), completed or failed, then verified or unverified (tool.verify, an independent read-back)
  -> result text returns to the model; the claim check compares the final answer with the receipts
```

There is exactly one entry for a privileged call: `registry.call` on the registry the runtime built. Every other route is a subset of that registry and is wrapped the same way (`specialist`, `evaluation`, `schedule`, or `in_process` when unnamed), and each has its own route identity that the policy grants separately.

## 2. Where each control is enforced

| Control | Enforced by | Notes |
|---|---|---|
| Authorization | `authz.js` called from `trust.js` | before the tool runs; independent of memory and of the model |
| Approval | the shared `ApprovalQueue` via `ctx.approvals` | M3.7 gives each answer the id and operation hash of its own request (instance wrapper in `index.js`; the shared file is unchanged) so an approval cannot be replayed or applied to another operation |
| Execution | the tool, sealed; plus `filewrite.js` re-checks the real filesystem | the tool refuses unless the guard recorded a USER approval for this exact call |
| Receipts | the guard only | M3.7 adds the tool's own account of what it did (actual path, hash, bytes, failure stage) and the approval reference |

## 3. Findings

1. **One mandatory boundary exists and was reused.** The file-write tool is defined in the same registry, so it cannot be reached without the policy decision.
2. **Gap closed: the tool could not tell how it was approved.** A pre-approval (unattended) and a user approval both led to the same `run()`. The guard now passes the approval record to the tool, and this tool runs only after a user approval.
3. **Gap closed: receipts did not carry what the tool really did.** They held the arguments hash and a result hash only. The guard now stores the tool's declared actual path, content hash, bytes, mode and failure stage (whitelisted small fields).
4. **Gap closed: the shared approval queue's answer was not bound to its request.** It returns `{decision, reason}` only. The wrapper adds `id` and `bind` so the M3.6 replay and wrong-operation checks apply to real approvals, not just to tests.
5. **Specialist roles:** the whitelist (`GRANTABLE`) already refuses a role that asks for a tool outside the read-only set; the write tools are additionally excluded from skills and have no `specialist` grant.
6. **Not changed, by design:** `agents/shared/**` (also used by SovereignClaw). Changes needed there (for example, returning the approval id from the queue natively) are listed in the report as recommendations.

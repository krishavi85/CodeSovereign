# Proposal: native operation identity in the shared approval queue (Phase 4)

**Not applied.** `agents/shared/**` is also used by SovereignClaw and was left unchanged. The change is prepared as `docs/agents/patches/m38-shared-approval-queue.patch` (25 lines, `git apply`able against `3b06d2d`) for separate review.

## Problem
The queue settles each request with `{ decision, reason }` only. A consumer cannot tell which request an answer belongs to, cannot see the operation hash the user was shown, and cannot record an approval reference. M3.7 and M3.8 work around this with a wrapper around the queue instance in the Mind agent's `registerTools`; the wrapper finds the request id by scanning `list()` after calling `request()`.

## Change
1. `_settle` resolves `{ decision, reason, id, bind, decidedAt }`: `id` is the request id (the approval reference), `bind` is the `info.bind` the request carried (the authorization engine's operation hash), `decidedAt` a timestamp. Additive: existing code ignores the extra fields.
2. `decide(id, decision, bind?)`: when the caller passes the hash the user was shown and the request carries a different one, an **allow** is refused (the request stays pending). Existing two-argument callers are unaffected.

## Evaluation
- Neither field needs the agent to trust the model; both come from the runtime.
- The `POST /v1/approvals/:id` route could later accept `bind` from the UI so an approval is tied to the exact content the user saw. Not part of this patch.
- Execution hash: the hash of what was *executed* is not known when the user answers, so it belongs in the receipt (M3.7/M3.8 record it), not in the queue.
- **Verification performed:** with the patch applied temporarily, the whole agent test set (both agents, shared runtime, M3.7 and M3.8 suites: 655 checks) passed, then the file was restored with `git checkout`. SovereignClaw does not use `bind`, so its behaviour is unchanged.
- Recommendation: accept the patch when SovereignClaw is next reviewed, then delete the Mind wrapper.

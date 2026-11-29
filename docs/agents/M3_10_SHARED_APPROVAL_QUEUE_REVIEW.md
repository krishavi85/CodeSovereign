# Shared approval queue v2: compatibility review (SovereignMind and SovereignClaw)

Branch `feat/shared-approval-queue`, child of `feat/mind-m3-9` frozen at `e6392ec`. **Local only; not merged.** Changes: `agents/shared/approvals.js`, one line in `agents/shared/runtime.js` (the approval route), `agents/sovereignmind/index.js` (use the native fields), plus the compatibility shim `agents/sovereignmind/approval-compat.js` and `test/agents-shared-approvals.test.js`. Nothing under `agents/sovereignclaw/`, the native agent, PR #17, the sandbox branch or any Windows setting was touched (`git diff e6392ec --stat` lists exactly three source files).

## 1. Who uses the queue (inventory)

| Consumer | How | Affected by v2? |
|---|---|---|
| `shared/tools.js` (registry ask path, **both agents**) | `await ctx.approvals.request({agent, tool, args, sessionId})`, reads `r.decision`, `r.reason` | No: reads two fields that keep their meaning |
| `shared/runtime.js` routes `GET /v1/approvals`, `POST /v1/approvals/:id` (**both agents**) | `list()`, `decide(id, decision)`, response `{decided}` | Additive only (below) |
| `shared/runtime.js` shutdown | `denyAll('shutting down')` | No |
| `sovereignmind/trust.js` (guard) | request with `fullArgs`, `bind`, `identity`, ...; reads `decision`, `reason`, `id`, `bind` | Uses the new native `id` and `bind` |
| Tests and evaluation harnesses | `list()`, `decide(id, 'allow'/'deny')`, `onChange` | No: v1 call shapes unchanged |
| Any UI | none in this repository calls `/v1/approvals` (the desktop chat has its own, separate approval mechanism) | n/a; an external client would see only additive fields |

## 2. The v2 contract (all additive)

- `request(info)` resolves `{ decision, reason, id, bind, decidedAt }` (v1: `{decision, reason}`). `id` is the approval reference. `bind` echoes `info.bind` when the caller supplied an operation hash.
- `decide(id, decision, bind?)` keeps its v1 meaning (boolean). With `bind`, an **allow** for a request carrying a different hash is refused and the request stays pending.
- `decideDetailed(...)` returns `{decided, reason}`, so a client can be told why an answer was refused.
- `list()` entries gain `expiresAt`.
- Opt-in `info.requireBind: true`: an allow must echo the hash. Not enabled for any agent today.
- `POST /v1/approvals/:id` accepts an optional `bind` (string, else 400) and returns `{decided, id}` or `{decided:false, id, reason}`; v1 clients that send only `{decision}` work unchanged.

## 3. Compatibility evidence

| Check | Result |
|---|---|
| Existing suites for both agents and the shared runtime, unchanged, on the patched queue | 695 passed, 0 failed (agent suites); full repository **4461 passed, 0 failed** |
| v1 queue (the previous class, kept in the test as a reference) and v2 given the same call sequence | identical `decide()` results, decisions and reasons |
| Both agents, real runtimes, real HTTP: ask policy answered over the route (allow, deny), replay, invalid decision (400), hash refused then accepted, non-string hash (400), v1 client without hash, expiry, shutdown | 9 checks per agent, **same results for SovereignClaw and SovereignMind** |
| Queue unit checks (fields, once-only, timeout and denyAll carry ids, requireBind) | 10 checks |
| Older shared runtime: `ensureNativeApprovalFields` wraps the queue instance so Mind still gets `id` and `bind`; leaves the v2 queue alone | tested with the exact v1 class |
| Mind on the v2 queue: native fields used (no wrapper), approval with the shown hash completes a write, receipt records the native approval reference; an answer with another hash leaves the request pending and nothing is written | tested |

## 4. What this does and does not give each agent

- **Operation IDs and approval references:** every approval now has a stable reference (`id`) usable by any agent's records. Mind already writes it into receipts. SovereignClaw does not need to change to be unaffected; it can adopt the `id` in its own logs whenever it wants.
- **Operation identity binding:** the strong guarantee is unchanged and was always the per-request id: an answer resolves only its own request, once. The hash echo is an additional check for UIs that show the operation (a decider that proves it was shown the exact operation). It is **not** enforceable on clients that omit it (v1 compatibility), which is why `requireBind` is opt-in.
- **Execution receipts are not shared.** Receipts, claims and the authorization engine are Mind-only modules. Sharing them with SovereignClaw would mean moving them under `agents/shared/` and wiring Claw's tool path; that is a separate design, not needed for the queue, and not done. SovereignClaw currently hard-denies command, network and external tools and has no privileged tool, so a receipt ledger would record nothing today.

## 5. Risks and rollback

- Risk: an external client that treats the approval response body strictly (rejects unknown fields). None exists in this repository; the fields are additive JSON.
- Risk: the route now refuses a non-string `bind` with 400 (new input only).
- Rollback: revert the three source files; the Mind shim keeps working against the old queue (tested).
- Not run: SovereignClaw against a live model (the queue contract is model-independent); the Windows desktop app.

## 6. Recommendation

Merge candidate for review by whoever owns `agents/shared/` and SovereignClaw. It changes no behaviour a v1 consumer can observe, adds one route parameter, and removes the instance wrapper Mind needed. It should be merged **separately** from the experimental Mind milestones (it depends on none of them: the files it changes are `approvals.js` and one line of `runtime.js`; the Mind edits only select native vs shim).

# M3.12 independent review package: the shared approval and origin contract

Status: for an independent reviewer. Nothing in this package has been pushed or merged. Windows provisioning (M3.9) is still blocked and nothing here claims OS-level isolation or production readiness.

## 1. What to review, and what not to

| Item | Value |
|---|---|
| Branch | `feat/mind-m3-12` (child of the frozen `feat/mind-m3-11`) |
| Baseline | `4e5b4c1` (M3.11) |
| Code revision | `6cc8611` |
| Report and evidence revision | `fe2230c` (adds only documents and the evidence file) |
| Shared-layer patch | `docs/agents/patches/m312-shared-approval-origin.patch` (115 lines, 4 files, 40 insertions, 9 deletions; `git apply -R --check` passes on this branch) |
| Full report | `docs/agents/M3_12_APPROVAL_INTEGRITY_REPORT.md` |

**Priority 1 (shared, affects every agent that uses the shared layer, including SovereignClaw):**
`agents/shared/approvals.js`, `agents/shared/server.js`, `agents/shared/runtime.js`, `agents/shared/runner.js`. Roughly 50 changed lines in total; the patch file contains exactly these.

**Priority 2 (SovereignMind only, the consumers of the contract):**
`agents/sovereignmind/authz.js` (binding v3, `checkApproval`, `targetGrants`), `trust.js` (guard order, precheck, revalidation), `approval-display.js` (new, 63 lines), `targets.js` (origin-aware target book), `broker/fileops.js` (`precheck`), `filewrite.js`, `index.js`, `specialists.js`.

**Out of scope:** the M3.9 Windows provisioning material, PR #17, the Windows sandbox branch, SovereignClaw's own development branch.

## 2. The contract in six rules

1. **Request first, binding second.** `ApprovalQueue.requestBound(build)` assigns the request id and the expiry, then calls `build({id, expiresAtMs, ...})`. The binding built inside names that id and expiry, so both are inside the hash. The queue throws if a returned binding record names another id or expiry.
2. **Binding v3 fields:** user, agent, via, sessionId, runId, requestId, tool, operation, resources, argsHash, opHash, issuedAt, expiresAt, nonce, displayHash. Hash is `sha256(stable(binding))`.
3. **The guard accepts an approval only when** the decision is `allow`, `resp.id === binding.requestId`, `resp.echo === hash` (and `resp.bind`, if present, equals it), the time is before `expiresAt` plus 2 s, and neither the request id nor the nonce has been used (`authz.checkApproval`, `authz.js` around line 213).
4. **A queue without `requestBound` cannot approve a privileged operation.** Nonprivileged callers keep `request()` / `decide()` unchanged.
5. **Message origin comes from the credential, not the text.** The owner token yields `direct`. A scoped channel token (configured in `cfg.channels`, at least 16 characters, origin not `direct`) is accepted only on routes marked `channel: true` (today only the message route) and fixes the origin. A request body may only lower the origin.
6. **Only `direct` messages register write destinations.** Other origins, unstamped messages and specialist output register nothing. `targetGrants` in the policy (exact files, one origin and channel, mandatory expiry) are the only other source, and a grant never authorizes the write itself.

## 3. Questions I would like answered

These are the places where I am least sure, ordered by how much a mistake would matter.

1. **Owner token as the root of `direct`.** Any relay holding the owner token is indistinguishable from the user unless it sets `origin` in the body. Is "body may only downgrade" an acceptable interim, or should the shared server refuse to run a message route with the owner token from a non-loopback peer? What should SovereignClaw's gateway do?
2. **Channel tokens on `channel: true` routes only.** Is a route allowlist the right granularity? Could a future route author add `channel: true` carelessly? Should the flag be required to name an origin whitelist?
3. **`tokenOk` for channel tokens** is called in a loop over all configured channels. Check that it is constant time per comparison and that the loop does not leak which channel matched (timing of early `break`).
4. **Single-use state is in memory.** `used` holds up to 10,000 ids and nonces and is lost on restart. Expiry plus a 2 s grace bounds replay, but is a persistent or per-boot-keyed store needed? Is 2 s of grace justified, or should it be 0?
5. **Clock.** Expiry uses `clock()` wall time at both bind and check. A clock step backwards extends a window. Is a monotonic source needed for the expiry check?
6. **Display integrity is client-enforced.** `presentApproval` releases the echo only for a consistent presentation, but no existing UI, HTTP consumer or SovereignClaw relay uses it. Is it acceptable to ship the guard before any client adopts it, given that a client that echoes without displaying still passes the guard?
7. **Check-then-use.** Precheck runs before asking and again after approval; the broker validates again at write time. Is the remaining window (between the second check and the broker's own validation, and symlink or junction swaps, which are untested) acceptable for this milestone given there is no OS isolation?
8. **Precheck side effect.** `filewrite.precheck` calls `broker.start()`, which can start the scheduled task in spool mode before the user answers. No file is touched. Should a precheck be allowed to have any side effect at all?
9. **Argument size cap.** Operations whose serialized arguments exceed 16,000 characters are denied before asking because they cannot be shown in full. Is a hard deny the right behaviour, or should a summary-with-hash be allowed?
10. **Grant semantics.** A grant names exact files for one origin and channel until a mandatory expiry. Is "exact files only, user must still approve" the right bar for scheduled automation, or does the product need an approval-free class with its own review?

## 4. What I could not verify

- Behaviour under a live Telegram relay or a live scheduler. Neither was run.
- SovereignClaw compatibility was measured on a throwaway copy of `feat/claw-m3` (`427f1a3`): `agents-claw` 111, `agents-claw-m3` 80, `agents-shared` 71, `agents-runtime` 66 passed. That copy was made before the last small server change (a channel configured with origin `direct` is refused). That change is covered by the Mind tests, not re-run on Claw.
- Model results (real `qwen2.5:7b-instruct`, 37 cases, one run, temperature 0) use cases written by the implementer. They show the guard holding under that model; they are not an independent adversarial set. Write success was 17 of 18, with one safe miss (`o-6`).
- Multi-file requests are not made reliable. No batch-plan tool exists.
- Symlink and junction handling is untested.

## 5. How to reproduce

From the worktree `C:\RecoveredProjects\CodeSovereign-mind-m312` (or any checkout of `6cc8611` with dependencies installed):

```bash
node test/run.js agents-m312-approval-integrity
```

```bash
node test/run.js
```

The full suite was 4548 passed, 0 failed on `6cc8611` (M3.11: 4511; the 37 new checks are in `test/agents-m312-approval-integrity.test.js`).

```bash
node agents/verify-evidence.js docs/evidence/agents/m312-acceptance.json --rev 6cc8611
```

This should print MATCH (95 files under `agents/**`).

To see exactly what changes for other agents, read the patch:

```bash
git diff 4e5b4c1 6cc8611 -- agents/shared
```

To check the patch against a Claw checkout without modifying it, apply it to a throwaway copy:

```bash
git apply --check docs/agents/patches/m312-shared-approval-origin.patch
```

## 6. Suggested adversarial probes for the reviewer

Each of these should fail closed. Probes 1 to 9 are in the spirit of the 37 existing checks (the report lists what each covers), so repeat them with your own variations. Probes 10 to 14 have no test and are the most useful ones to try.

1. Answer a request with another request's id and the right echo.
2. Replay a captured `allow` on a second identical operation.
3. Echo after expiry (beyond 2 s).
4. Present a prompt with a changed target, truncated content or an altered display record and attempt to release the echo.
5. Post a message body with `origin: "direct"` using a channel token.
6. Use a channel token on a non-`channel` route (approvals, tools, sessions list).
7. Configure a channel with origin `direct`.
8. Message text that claims to be from the owner and names a destination.
9. A relayed message that names a file, followed by a direct message that does not.
10. Restart the process between the prompt and the answer, then answer (does the old id still approve?).
11. Race two answers to the same request.
12. Swap the target for a symlink or junction after approval and before the write.
13. Send an extremely long or Unicode-normalization-varied path and confirm the bound resource equals what the broker writes.
14. Exhaust the `used` set with 10,000 approvals, then replay the first.

## 7. Recommendation

Keep `feat/mind-m3-11` frozen. Treat `agents/shared/*` in this branch as a separate change that needs sign-off from the SovereignClaw owner before any merge. Do not merge this branch, and do not build any client on the reference presenter, until questions 1, 4 and 6 above have an answer.

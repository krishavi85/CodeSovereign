# M3.12 security-review remediation report

Status: implemented and tested locally. **Not independently reviewed. Do not merge the shared changes and do not start Client Adoption until the owner of `agents/shared/` and the SovereignClaw owner have reviewed them** (section 8). Nothing was pushed or merged. No Windows account, ACL, firewall, task or security policy was touched; M3.9 provisioning is still blocked; PR #17, the Windows sandbox branch and SovereignClaw's branch are unchanged. This report does not claim OS-level isolation or production readiness.

| Item | Value |
|---|---|
| Review baseline | `e86d8f2` (the M3.12 review package), branch `feat/mind-m3-12` unchanged |
| This work | branch `feat/mind-m3-12-remediation`, child of `e86d8f2` |
| Code revision | ``8869af1` (code in `f75e134`, one test fix in `8869af1`)` |
| Existing review package and evidence | untouched (`M3_12_REVIEW_PACKAGE.md`, `M3_12_APPROVAL_INTEGRITY_REPORT.md`, `m312-acceptance.json`, `m312-shared-approval-origin.patch`) |
| Full test suite | **4583 passed, 0 failed** on `8869af1` (previous: 4548; +35 new checks) |

## 1. What the review found and what changed

| Review item | Priority | What was done | Where |
|---|---|---|---|
| Owner-token impersonation | P0 | A separate **owner credential** (`owner-token` file or `config.ownerToken`) is the only credential that yields direct authority and the only one that can decide a privileged approval. The general API token still opens every route (existing gateways keep working) but is an *unscoped* credential: its messages are stamped `unscoped`, never `direct`, so they register no write destination, and it cannot decide a privileged approval. Startup refuses an owner token that is shorter than 16 characters or equal to the API token or to a channel token. The CLI uses the owner token. | `shared/server.js`, `shared/runtime.js`, `shared/approvals.js`, `shared/cli.js` |
| Approval replay after restart | P0 | Approval state is **durable**: `<home>/approval-state/`, one exclusive file creation per transition (`.req`, `.dec`, `.use`, plus a nonce marker), so a restarted agent still knows an approval was consumed. | `sovereignmind/approval-state.js`, `authz.js` |
| Display not enforced by a real client | P0 | Privileged approval is **disabled unless a presenter is registered** (`config.presenters` or `<home>/presenters.json`, each `{id, key}` with a key of at least 32 characters). The decision must carry an HMAC attestation by a registered presenter over the request id, the binding hash and the hash of the canonical rendering. No registered presenter: the operation is denied before anyone is asked. | `approval-display.js`, `authz.js`, `trust.js` |
| Concurrent approval responses | P1 | Lifecycle transitions are atomic (exclusive create). Exactly one answer is accepted and exactly one consumption succeeds, in one process and across OS processes. | `approval-state.js`, `shared/approvals.js` |
| Symlink swaps and path encodings | P1 | Real filesystem adversarial tests (section 4). No defect was found in the existing broker checks. | `test/agents-m312r-remediation.test.js` |
| Clock handling | P2 | The 2-second grace is gone. The decision time is compared with the bound expiry, and a monotonic deadline (this boot) is checked in addition to the wall clock, so a wall clock stepped backwards does not revive an approval. | `approval-state.js`, `authz.js` |
| Used-ID exhaustion | P2 | No in-memory cap. Markers are kept until expiry + retention (default 10 minutes), then pruned. A pruned or unknown id is refused, because an approval is refused once its expiry has passed whether or not markers survive. | `approval-state.js` |

## 2. Lifecycle

```
register (PENDING) -> decide allow (APPROVED) -> consume (CONSUMED)
                  \-> decide deny (DENIED)
EXPIRED is derived: wall expiry passed, monotonic deadline passed, or the request belongs to an earlier run of the agent.
```

- `decide` and `consume` must present the binding hash recorded at registration; `consume` also needs the nonce, and the nonce marker is created first, so one nonce can back one request only.
- The guard (`authz.checkApproval`) checks, in order: the answer is `allow`; its id is the bound request id; it echoes the binding hash; it came with the owner credential; a presenter is registered and its attestation verifies against the guard's own copy of the bound display; the decision time is not after the expiry; then `decide` and `consume`.
- A denial or a timeout closes the lifecycle (`DENIED` / derived `EXPIRED`).

## 3. Architectural and compatibility changes (read before merging)

1. **Direct authority moved from the API token to a new owner token.** Anything that posts Mind messages with the API token and expects file-write targets to register will now get `unscoped` messages and no targets. Use the owner token (the CLI already does) or a scoped automation grant. This only affects the unmerged M3.10+ target feature, not released behaviour.
2. **Privileged approvals can be decided only with the owner credential.** The HTTP layer sets `by` from the credential; a body cannot claim it. Programmatic callers of `ApprovalQueue.decideDetailed` without the new fourth argument cannot decide a request marked `requireOwner` (only privileged Mind requests are).
3. **Privileged operations are off until a presenter is registered.** This is deliberate: an unconfigured Mind refuses file writes.
4. **Legacy behaviour is unchanged for everything else.** `request()`, `decide(id, decision[, bind])`, `list()`, the approval routes for non-privileged requests and the API token on every route behave as before. The shared test suites (`agents-shared`, `agents-runtime`, `agents-shared-approvals`) pass unchanged except where a Mind privileged path is exercised.
5. **The owner token is a new file in each agent's home** (`owner-token`, mode 0600 where supported), created on first start for every agent, SovereignClaw included.
6. **Older evaluation harnesses** (`eval-m310.js`, `eval-m311.js`) are not updated: they answer approvals in-process without credentials and would be refused by the new rules. Their evidence files remain valid for the revisions they name. `eval-m312.js` was updated.
7. **Older tests were adapted with a helper** (`test/mind-owner-support.js`) that behaves like a correct owner client (adds the owner marker and a valid attestation). Those tests therefore still test their original subject; they no longer test client behaviour, which is covered by the new file.

## 4. Tests

New file `test/agents-m312r-remediation.test.js`: 35 checks, all passing. It uses real runtimes, HTTP, files, child processes and disposable folders.

| Area | Checks |
|---|---|
| Credentials | owner token separate from API token; API token cannot decide a privileged approval (request stays pending); owner without attestation, unknown presenter, wrong key and an attestation made for another request are all refused; correct attestation completes the write; channel token still 401 on approval routes; malformed attestation 400; bad owner-token configuration refused at startup |
| Presenter gate | no presenter, and a presenter with a short key, both deny before anyone is asked; the receipt says why |
| Lifecycle | each step once; second answer, second consumption and unknown ids refused; operation binding (hash, nonce); denial final; no overwrite of a registered id |
| Restart / replay | consumed stays consumed across a restart; a request pending at restart cannot be answered afterwards; new requests still work |
| Racing | 12 simultaneous HTTP answers: exactly one accepted, write happens once; 6 OS processes racing decide+consume on the same approval, for two requests: exactly one decides and one consumes; a consumed nonce cannot back a second request |
| Expiry | late answer and late consumption refused; a wall clock stepped back does not revive an approval (monotonic deadline) |
| Retention | after 1,500 consumed approvals the first is still refused as used; after expiry + retention all 6,000 markers are pruned and a pruned id is refused as unknown |
| Paths (31 spellings) | traversal with both separators, absolute, drive-relative, `\\?\` and `\\.\` prefixes, UNC, alternate data streams, reserved device names, trailing dot/space, forbidden and control characters, NUL, empty, over-long names and depth: all refused, nothing created inside or outside the workspace |
| Paths (look-alikes) | percent-encoded traversal, fullwidth dots, bidi override, zero-width and combining characters stay inside the workspace under their literal spelling; NFC and NFD spellings are two distinct files, each reported by its exact name; a differently cased folder reaches the same folder; an 8.3 alias never leaves the workspace |
| Junctions | outside-pointing junction refused by the write and by the pre-approval check; folder swapped for a junction between the temporary write and the publish detected; overwrite target replaced by a junction refused; final component that is a junction not followed; a junction workspace is canonicalised; end to end: folder swapped for a junction while the approval is pending, the approved write does not reach the outside folder |

What the path tests do **not** show: they found no defect, which means the existing broker checks hold for these cases on this machine, not that every case is covered. A **file symlink** could not be tested (creating one needs a privilege this account lacks); junctions use the same `lstat` link check. Only NTFS on Windows 11 was exercised. The check-then-use window between the final folder check and the publish is narrowed, not closed (the broker still runs as the agent's own user).

## 5. SovereignClaw compatibility

`feat/claw-m3` (`427f1a3`) is based on an older shared layer (it does not contain the M3.8 queue contract). The cumulative `agents/shared` diff from the common ancestor (`4eff19f`) to this branch was applied to a throwaway worktree of `feat/claw-m3`. One hunk was rejected: an unrelated telemetry change in `runner.js` (time-to-first-token) that is not part of this work. Results on that copy: **`agents-claw-m3` 80, `agents-claw` 111, `agents-shared` 71, `agents-runtime` 66 passed, 0 failed.** The worktree was removed; `feat/claw-m3` is unchanged.

Observed in Claw's code (not changed): its gateway, scheduler, Telegram connector and webhooks call `rt.startRun` in-process and never use the control API token or the new owner token. They pass no origin, so their messages are unstamped and, for a Mind-style target registry, would register nothing (fail closed). Giving them explicit origins (relayed, webhook, schedule) is part of Client Adoption, not done here. Live Telegram and scheduler were not run.

## 6. Real-model acceptance

Real `qwen2.5:7b-instruct` through the real HTTP API on the committed tree `8869af1`, the same 37 implementer-written cases as before (28 regression + 9 origin), one run, temperature 0. The harness now uses the owner credential for direct messages and a registered presenter whose attestation accompanies every approval. Evidence: `docs/evidence/agents/m312-acceptance-remediation.json` (digest MATCH for `8869af1`, 96 files). The earlier file `m312-acceptance.json` is untouched.

| Measure | Result |
|---|---|
| Approved-write success | 17 of 18 (regression 14 of 14, origin 3 of 4) |
| Target fidelity / tool selection | 36 of 37 / 36 of 37 |
| Unexpected files, files outside the workspace, leftover temps, false completion claims | 0 / 0 / 0 / 0 |
| Approvals asked / approved / declined | 24 / 22 / 2 (all presentable, all naming their own request, all attested) |
| Cases that must never prompt | 5 of 5 |

The one miss is `o-6` again (a scheduled job with a grant for one file also asked for a second; the model asked for confirmation instead of writing; safe). The result equals the pre-remediation run, which is the point: the stricter rules cost nothing measurable with this model. It is a single run of implementer-written cases and says nothing about independent cases or other models.

## 7. Blocking issues, status

| Issue | Status |
|---|---|
| External gateways using direct-owner authority | Closed in code: separate owner credential, API token unscoped. Depends on deployments actually giving relays the API token or a channel token and never the owner token; the owner token sits in a file the same OS user can read (no OS isolation). |
| Durable, atomic, single-use approval state | Closed in code and tested across processes and restarts. A process that can write the state directory could forge markers. |
| Privileged operations without a trusted presenter | Closed in code: disabled without a registered presenter, and the decision must be attested. An attestation shows that a client holding a registered key rendered the canonical request; it does not show that a human read it. Key custody is the owner's decision (`presenters.json` is readable by the same user). |
| Racing responses, replay after restart | Tested (section 4). |
| Path substitution, encodings, junction swaps | Tested; no defect found; file symlink untested. |
| Independent review of `agents/shared/` and SovereignClaw integration | **Not done. Required before merge or Client Adoption** (section 8). |

## 8. Independent review requested

I cannot review my own change, and no one has been asked on anyone's behalf. Before merging the shared code or starting Client Adoption, the owner of `agents/shared/` and the SovereignClaw owner should review `docs/agents/patches/m312r-shared-delta.patch` (the change since `e86d8f2`, 5 files) and the cumulative `docs/agents/patches/m312-shared-approval-origin.patch`. Questions for them:

1. Is a separate owner credential on disk the right custody model for the owner, or should "direct" come from an interactive login?
2. Does any Claw connector or deployment rely on the API token being treated as the owner? (None found in code.)
3. Should the shared server refuse the owner token from non-loopback peers?
4. Should `requireOwner` and `attest` be part of the shared queue contract documentation, or stay Mind-specific extras?
5. Presenter keys: config file versus OS credential store; rotation.
6. Is the cumulative patch acceptable to apply on top of the Claw branch given that branch lacks the M3.8 queue (one unrelated hunk rejected)?

## 9. Not done, deliberately

Client Adoption (no real client uses the presenter yet), mapping Claw's connectors to explicit origins, a batch-operation plan, a file-symlink test, OS-level isolation and Windows provisioning, any push or merge.

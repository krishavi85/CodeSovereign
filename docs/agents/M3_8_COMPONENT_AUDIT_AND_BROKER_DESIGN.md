# SovereignMind M3.8: component audit (Phase 1) and broker design (Phase 2)

Baseline `3b06d2d` (M3.7). Nothing from `security/os-command-sandbox`, PR #17, SovereignClaw or the native coding agent was merged, copied or modified. The sandbox branch was read with `git show` only.

## 1. What was reviewed and what can be reused

| Component | What it does | Reusable for the broker? |
|---|---|---|
| Authorization engine (`authz.js`) | decides, before execution, from agent, user, route, tool, effect, resolved target, workspace, grants, limits | **Yes, unchanged.** It stays in the agent; the broker is not a second policy engine. |
| Guard and approval path (`trust.js`, shared `ApprovalQueue`) | records receipts, asks the user, hands the tool a record of how it was approved | **Yes.** M3.8 adds the operation hash (`bind`) to the record the tool receives; the broker work order carries it. |
| Approval queue wrapper (`index.js`) | attaches request id and operation hash to each answer | **Kept**, and a native version of the same change is proposed separately (section 5). |
| M3.7 file write (`filewrite.js`) | validation and write procedure | **Split.** The procedure (`safeWrite`, name rules, link checks, read-back) moved unchanged into `broker/fileops.js` and runs only inside the broker. The tool object in the agent now only builds a signed order. The in-process write remains as an explicit `developmentDirect` mode and is not the default. |
| Receipt verification (`receipts.js`, tool `verify`) | records states; independent read-back | **Yes.** The agent still reads the file back itself and does not accept the broker's word. |
| Windows sandbox supervisor (`electron/sandbox/win/*.cs`, `sandbox.js`) | AppContainer, restricted-token and dedicated-user backends for running commands | **Not reused as code.** Findings that matter here: (a) AppContainer breaks Node piped stdio (its audit 5.1), so it cannot host this Node broker; (b) the restricted-token backend leaves the network open and world-readable folders readable; (c) the dedicated-user backend (`CodeSovereignSandbox`, an account that exists on this machine) gives ordinary NTFS isolation but still reads world-readable folders and still reaches loopback (its audit 6d), and its setup needs administrator approval. It is the most plausible OS identity for the broker, through the `launcher` hook, after those limits are re-tested for this purpose (see `M3_8_BROKER_IDENTITY_SETUP.md`). |
| Existing process isolation in CodeSovereign | `proc.js` allow-lists, workspace checks in the app | Not applicable to Mind's runtime. |

## 2. Design

```
agent process                                  broker process (separate)
─────────────                                  ─────────────────────────
model -> registry.call
 policy decision (authz.js)                    started by client.js as
 user approval (queue, single use)               node --permission
 tool.run: build work order                        --allow-fs-read=<workspace>
   op, workspace-relative path,                    --allow-fs-write=<workspace>
   content, sha256(content),                       --allow-fs-read=<broker folder>
   opHash, approvalRef, nonce,                   empty environment, cwd = workspace
   issuedAt/expiresAt, HMAC  ───────stdin──────►  verify MAC, expiry, nonce, content hash
                                                  re-validate path, type, size, time (own limits)
                                                  link/component checks, temp file, link()/rename()
 result (HMAC)  ◄──────stdout────────────────────  read back, hash
 agent reads the file back itself
 receipt: completed, verified
```

Properties and how each is met:
- **Dedicated execution identity.** Provided by the `launcher` hook (any wrapper that starts the child under another Windows account). **Not demonstrated in this milestone** (no account was created or used). Without a launcher the broker runs as the same OS user, which `status().isolation` states.
- **Explicit workspace authorization.** The workspace is fixed in the broker's start message and enforced twice: by the runtime flags and by the broker's own path checks. The policy's workspace and the tool's workspace must also agree.
- **Operation-bound approval tokens.** The work order carries the authorization engine's operation hash and the user approval's id inside an HMAC. Replays (nonce), expired orders (lifetime at most 120 s), altered orders and orders whose content does not match the approved hash are refused by the broker.
- **Exact target and content hash.** The path is resolved to a workspace-relative form before signing; the broker re-validates it. The content hash is part of the signature and is checked before any write.
- **Size and time limits.** Set in the broker's start message, not in orders: an order cannot raise them. The agent also kills a broker that does not answer within the limit plus 3 s.
- **Authenticated local communication.** An anonymous stdio pipe (only parent and child hold it) with a per-process random key sent as the first message and HMAC-SHA256 on every message. No socket, no port.
- **No shell, no network required.** The child's module graph is `fs`, `path`, `crypto` and two local files (asserted by a test); it contains no process-creation or networking call. The Node permission model denies child processes, workers and native addons at runtime.
- **No access to agent memory or credentials.** The child receives no agent module, no home path and an empty environment; the runtime denies reading anything outside the workspace and its own folder. (Windows still adds profile-location variables such as `USERPROFILE` to every process; they are not credentials.)
- **No arbitrary command execution; no direct write fallback.** If the broker cannot start, is not confined (it refuses to run without the permission model or with one that is too wide), crashes or times out, the write fails with a broker error and the agent process does not write. A test spies on the agent process's own filesystem calls to show it performs none in the workspace.

## 3. What the Node permission model does not do (measured, not assumed)

Measured with `broker/probe.js` under the broker's flags (`scripts/m38-broker-identity-check.js`; also asserted in `test/agents-mind-m38.test.js`):

| Operation | Without the flags (same user) | Under the flags |
|---|---|---|
| Write, read or list outside the workspace; read the user profile | allowed | **denied by the runtime** |
| Start a child process, a worker thread; change directory outside | allowed | **denied** |
| Load a native addon | failed (bad file) | denied by policy |
| `fsync` | allowed | **denied** (so the broker writes without `fsync`; after a power loss a new file may be missing or empty) |
| Open a TCP connection (loopback) | allowed | **allowed**: the permission model does not restrict the network in Node 24 |
| Write or read **through a junction inside the workspace** that points outside | allowed | **allowed**: the permission model checks the path text, not where a junction leads. Only the broker's own link checks stop this. |

Consequence: the permission model is a useful seat belt against a bug or a prompt-injected code path in the broker, **not** an operating-system boundary. The two gaps that matter (network egress, junction traversal) are covered, respectively, by the broker having no networking code and by `fileops.js` refusing links; neither is covered by the operating system.

# Dual agent architecture (M1 specification)

Two independent agents, **SovereignClaw** (personal automation, channels, gateway) and **SovereignMind** (self-improving, memory, skills, delegation), on a small shared infrastructure library. Proposed names, not existing products. Nothing here is implemented yet; this is the spec the M2 runtimes are built and judged against.

## Constraints carried from the brief and earlier work

- Do not wrap, embed or require OpenClaw or Hermes. CodeSovereign already has `electron/lib/openclaw-manager.js` and `hermes-manager.js`, which manage *installed copies*. The new agents must not import or call them.
- Keep the existing CodeSovereign Native Coding Agent (`engine.nagent.js`) unchanged in behavior. The new agents may reuse its ideas and, where a module is generic, import it; they must not change its tests.
- Permissions are enforced at privileged boundaries (Electron main or the agent's own host process), never only in a prompt or renderer.
- No silent downgrade from isolated to unrestricted execution. Auto mode never means unrestricted autonomy.
- The Windows OS sandbox stays **experimental and off by default**. Known unresolved gaps, stated wherever the sandbox is mentioned: reads of data outside the project on the drive root are not isolated, and loopback network access is not blocked.
- Do not push, merge or publish without authorization. PR #17 and `security/os-command-sandbox` are not modified.

## Decisions

| Decision | Choice | Why | Revisit if |
|---|---|---|---|
| Implementation language | Node.js (same as CodeSovereign) | Reuses `proc.js`, `cmdpolicy.js`, `mcp.js`, the model router and 3,779 existing tests' harness; one toolchain; packages as an Electron child or a standalone Node executable | A needed library only exists in Python |
| Process model | Each agent is its own OS process with its own data directory and a loopback HTTP API plus event stream; CodeSovereign talks to it like any other client | Meets "runs without the CodeSovereign UI" and independent lifecycle | |
| Persistence | Per-agent SQLite database plus plain files (skills, transcripts) under `<userData>/agents/<agent-id>/` | Separate identity and memory by construction | Electron's bundled Node lacks `node:sqlite` features we need (check at M2 start) |
| Identity | Each agent has an ID, a random API token, and its own credential namespace in the DPAPI-backed store (`electron/lib/creds.js`) | Credential isolation per agent | |
| Reuse vs build | Reimplement documented behavior; reuse only permissively licensed, maintained libraries after a license and security check, recorded in the parity matrix | The brief; MIT of the references allows copying with notice but wrapping is forbidden | |

## Layout (proposed)

```
agents/
  shared/            versioned library (semver, own tests)
    model-router/    providers, failover, hardware-aware budgets
    tool-contract/   typed tool schemas, registry, permission metadata
    permissions/     modes, allowlists, approval queue, audit log
    sandbox/         thin client over proc.js/cmdpolicy.js (+ experimental OS sandbox when enabled)
    events/          typed event bus, diagnostics
    protocol/        agent-to-agent envelope (signed, depth-limited)
  sovereignclaw/     gateway, channels, scheduler, routing, browser, nodes (later)
  sovereignmind/     memory, skills lifecycle, delegation, research, evals, personalities
```
Agent code never imports the other agent's directory; they meet only through `shared/protocol`.

## Shared infrastructure responsibilities

| Module | Provides | Starts from |
|---|---|---|
| model-router | Ollama, LM Studio, OpenAI-compatible, optional cloud; streaming; retry and failover; context/concurrency limits from detected RAM/VRAM | `engine.ai.js`, `engine.airouter.js`, `engine.modelmanager.js`, `hardware.js` |
| tool-contract | One schema per tool: name, args, permission class (read/edit/command/network/external-effect), parallel-safe, approval policy | `def()` registry in `engine.nagent.js` |
| permissions | Deny/allowlist/ask modes, per-agent tool allowlists, network and filesystem scopes, approval queue that survives restart, append-only audit log | `cmdpolicy.js`, `ipc-guard.js`, `trust.js` |
| sandbox | Command execution only through the enforcement point; reports AUTHORIZED / ISOLATED / VERIFIED honestly; BLOCKED on failure, never falls back to unrestricted | `proc.js`, `sandbox-exec.js` |
| events | Typed events (turn, tool, approval, error, delegation), diagnostics, health | `electron/lib/observer.js` (to assess) |
| protocol | Agent-to-agent messages | new |

## Agent runtime contract (both agents)

- Model inference with streaming; structured tool calls; plan/execute/verify loop with retries and cancellation.
- Sessions and execution state persisted after every step so a killed process resumes from the last checkpoint (M2 acceptance test: kill -9 mid-task, restart, finish).
- Local API: `GET /health`, `GET /config`, session create/send/stream/cancel, approvals list/decide, tool activity, logs. Loopback only, bearer token, Origin check. Remote access is opt-in and authenticated (SovereignClaw only, later).
- Process lifecycle: start, stop, restart, graceful drain; single-instance lock per data directory.

## SovereignClaw specifics

Gateway with authenticated operators; channel adapters behind one interface (`receive`, `send`, `pairing`, `allowlist`); per-sender session routing and isolated workspaces; scheduler (cron, one-shot, webhook, hooks) with persisted occurrences and a missed-run policy; browser/web tools; plugin loader. Channel work is ordered by what can be tested: Telegram first (public Bot API), then Discord, Slack; WhatsApp only via the official Cloud API; Signal and mobile nodes later or UNSUPPORTED. A connector is not VERIFIED until it passes a live round-trip with credentials the user supplied.

## SovereignMind specifics

Memory tiers: working context, episodic (session summaries), long-term facts with provenance, searchable by keyword (SQLite FTS) and, once a local embedding model is available, semantic. Memory writes that persist beyond a session are user-approved or evidence-backed. Skills lifecycle: **draft → test → version → approve → active**; a skill may only use tools the user already granted, and any request for more permission goes to the approval queue. Self-improvement means proposing and evaluating skills and prompt changes against recorded tasks, never changing code or permissions on its own. Delegation: isolated specialist contexts, bounded count and depth, parallelism limited by hardware. Trajectory export and eval harness for judging changes.

## Collaboration protocol (Phase 8 design)

An envelope with: sender and receiver agent IDs, task owner (the human principal), granted permission subset (never broader than the sender's), delegation chain with maximum depth (default 2), per-task budget (tool calls, tokens, wall time), expiry, and an HMAC signature using a per-pair key created at pairing time. Receivers reject unsigned, expired, over-depth or already-seen (replay) envelopes and any chain containing their own ID (loop). Every hop is written to both agents' audit logs. Enabled only when the user turns collaboration on.

## CodeSovereign integration (M5)

An Agents screen talks to each agent's local API: install/enable, start/stop/restart, model selection, memory view, skill install (approved), channel configuration, schedules, tool activity, permissions, logs/diagnostics, export/import, collaboration toggle. The renderer is only a client; every action is re-checked by the agent process.

## Milestones and exit criteria

| Milestone | Deliverable | Exit evidence |
|---|---|---|
| M1 | These four documents (this commit) | Pinned commits; matrix baseline |
| M2 | Two standalone runtimes on `agents/shared` | Each: real Ollama call, tool loop, own DB, restart recovery test, identity isolation test (one agent cannot read the other's data) |
| M3 | Claw: Telegram + scheduler + routing. Mind: memory, skills lifecycle, delegation | Live Telegram round trip (needs a token); skill promotion blocked without approval; scheduled job survives restart |
| M4 | Security and acceptance | Hostile-sender tests, permission-bypass tests, failure injection, long-run soak, evidence files, honest matrix |
| M5 | Agents UI and packaging | Installer test that preserves user data on uninstall |

Each milestone is a separate reviewable commit series; nothing is pushed or merged without the user.

## Main risks

1. **Scope.** Two mature products with 190+ extensions and 20+ platforms; first release will cover a small, verified subset. The matrix is the honest measure.
2. **Model quality.** Small local models call tools unreliably (seen in our own 7B runs). Parity claims need a benchmark on the user's hardware.
3. **External accounts.** Messaging, search and cloud backends cannot be verified without credentials only the user can provide.
4. **Autonomy and safety.** Scheduled and channel-triggered runs are unattended; they run with the narrowest permissions and queue anything risky for approval.
5. **Sandbox limits.** Until the OS sandbox closes drive-root reads and loopback, command execution relies on the command policy plus approvals.

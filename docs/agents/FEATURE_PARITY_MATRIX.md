# Feature parity matrix (M1 baseline)

Pins: OpenClaw `2413b2576acb` (2026.10.10), Hermes Agent `fd267bb3242a`. Both read from source only; see the two audits.

**Status vocabulary** (project brief): VERIFIED, PARTIAL, BLOCKED, UNSUPPORTED, NOT TESTED.
At this milestone no SovereignClaw or SovereignMind code exists, so every "ours" cell is **NOT TESTED (not built)**. The only things that exist are CodeSovereign parts we can reuse, listed in the last-but-one column; those were tested for CodeSovereign's own use, not for these agents. "Required" is the brief's target ("Full" means required coverage, not built).

Columns: Claw/Mind = required level. Ref evidence = where the reference shows it (observed path, not executed). Reuse = existing CodeSovereign part. Plan = how we will get it.

| # | Capability | Claw | Mind | OpenClaw evidence | Hermes evidence | Reuse in CodeSovereign | Plan | Blockers and limits |
|---|---|---|---|---|---|---|---|---|
| 1 | Autonomous conversations (sessions, streaming) | Full | Full | `src/agents`, `src/sessions`, `docs/concepts/agent-loop.md` | `agent/`, `hermes_state*.py` | `engine.nagent.js` loop, `app.chat.agent.js` runLoop | New runtime on shared core | Quality depends on the model; unmeasured |
| 2 | Local models (Ollama, LM Studio, OpenAI-compatible) | Full | Full | `extensions/ollama`, `lmstudio`, `llama-cpp`, `vllm`, `sglang` | `plugins/model-providers`, `model_metadata_llamacpp.py` | `engine.ai.js`, `engine.airouter.js`, `engine.modelmanager.js`, `electron/lib/hardware.js` | Shared model router | Small CPU models will be weak at tool calling; benchmark before any claim |
| 3 | Multi-agent orchestration | Full | Full | `docs/concepts/multi-agent.md`, `swarm.md`, `parallel-specialist-lanes.md` | `tools/delegate_tool*`, `async_delegation*` | `delegate_task` (feat/agent-parity, read-only) | New orchestrator with depth/budget limits | Recursive spawn must be capped (brief Phase 8) |
| 4 | Telegram | Full | Full | `src/channels`, core install | `plugins/platforms/telegram` | none | Official Bot API | Needs a real bot token to verify |
| 5 | Discord | Full | Full | `extensions/discord` | `plugins/platforms/discord` | none | Official bot gateway | Needs bot token and a server |
| 6 | Slack | Full | Full | `extensions/slack` | `plugins/platforms/slack` | none | Official Bolt/Events API | Needs workspace app |
| 7 | WhatsApp | Full | Full | `extensions/whatsapp` | `plugins/platforms/whatsapp`, `whatsapp_cloud` | none | Official WhatsApp Cloud API only | Business account required; unofficial web clients violate the brief's "permitted APIs" rule. Likely BLOCKED until the user provides an account |
| 8 | Signal and other connectors | Full | n/a | `extensions/signal`, others | `plugins/platforms/signal` | none | Later, per connector | Signal needs a registered number and signal-cli; likely BLOCKED/UNSUPPORTED early |
| 9 | Channel pairing and sender allowlists | Primary | Supported | `docs/channels/pairing.md`, `gateway/pairing.md` | `gateway/pairing.py` | `electron/lib/trust.js` (folder trust, different scope) | New | Security-critical; needs tests with hostile senders |
| 10 | Scheduled jobs and webhooks | Full | Full | `docs/automation/cron-jobs.md`, `hooks.md` | `cron/`, `gateway/platforms/webhook*` | `engine.jobs.js` (not assessed for this use) | New scheduler with persistence and missed-run policy | Unattended runs must stay inside permissions |
| 11 | Browser and computer automation | Full | Full | `extensions/browser`, `docs/tools/browser.md`, `nodes/computer-use.md` | `tools/browser_*`, `computer_use*` | `capture_browser_scenario` style tooling exists in REA, not in the app | Chromium via CDP, behind a network and filesystem policy | Desktop control is high risk; likely PARTIAL |
| 12 | File and terminal tools | Full | Full | `docs/tools/exec.md`, `apply-patch.md` | `tools/file_operations*`, `tools/environments/local.py` | `proc.js`, `cmdpolicy.js`, `workspace.js`, native-agent file tools | Reuse enforcement layer | Windows sandbox is experimental: drive-root reads and loopback are not isolated |
| 13 | Persistent memory | Full | Full | `docs/concepts/memory*.md` | `agent/memory_manager.py`, `hermes_state_fts.py` | native-agent project brain (evidence-only facts) | Per-agent SQLite + files | Separate stores per agent by default |
| 14 | Skills and plugins | Full | Full | `docs/tools/skills.md`, `plugin.md`, `skills/` (51) | `skills/` (44), `optional-skills/` (149) | skills tools (feat/agent-parity), `engine.plugins.js` | Open `SKILL.md` layout, signed/approved install | Third-party skills run with agent permissions; install needs review |
| 15 | MCP integrations | Full | Full | `docs/tools/mcp.md`, `extensions/mcp-relay` | `optional-mcps/` | `electron/lib/mcp.js` | Expose through the tool registry with approvals | MCP servers are external code; per-server permissions |
| 16 | Remote device pairing / nodes | Primary | Optional | `docs/nodes/`, `apps/` | n/a | none | Out of first release | Needs native iOS/Android apps: UNSUPPORTED in M2-M4 |
| 17 | Personal assistance and messaging | Primary | Supported | channels + `skills/` | `gateway/` | none | Follows from 4-9 | Depends on connector availability |
| 18 | Autonomous skill creation | Supported | Primary | `extensions/skill-workshop`, `tools/self-learning.md` | `agent/curator.py`, `learn_prompt.py` | `skill_save` (proposal, user approves) | Draft, test, version, approve | We deliberately do not copy unreviewed self-writing |
| 19 | Self-improvement with evaluations | Supported | Primary | `docs/concepts/personal-agent-benchmark-pack.md` | `evals/`, `trajectory.py`, `insights.py` | `docs/eval`, `electron/lib/agent-eval-tasks*.js` | Skill eval harness gating promotion | Needs a real judge; scripted tests are not evidence |
| 20 | Parallel specialist agents | Full | Primary | `parallel-specialist-lanes.md` | delegate + async delegation | `delegate_task` | Same orchestrator as #3 | Concurrency bounded by local hardware |
| 21 | Research, voice, multimodal | Full | Full | `docs/tools/web.md`, `nodes/audio.md`, `tools/tts.md` | `tools/*image*`, `transcription_provider.py` | `engine.audio.js` (not assessed) | Local first (Whisper-class, local TTS) | Many search providers need keys; local speech models are large |
| 22 | Dedicated runtime and standalone app | Yes | Yes | `openclaw.mjs`, gateway daemon | `hermes` CLI, gateway | none | Node process with loopback API + packaged executable | Packaging and signing not started |
| 23 | Model failover and retries | Full | Full | `docs/concepts/model-failover.md`, `retry.md` | `agent/credential_pool_model_cooldowns.py` | `engine.airouter.js` | Shared router | |
| 24 | Context compression | Full | Full | `docs/concepts/compaction.md` | `agent/context_compressor*` | partial in native agent | Shared lib | Quality unmeasured |
| 25 | Steering / interrupt a running task | Full | Full | `tools/steer.md`, `queue-steering.md` | TUI interrupt-and-redirect | steering (feat/agent-parity) | Shared | |
| 26 | Execution backends (docker/ssh/cloud) | n/a | Optional | `openshell*`, sandboxing docs | `tools/environments/*` | OS sandbox adapter (security/os-command-sandbox, experimental) | Local only first; Docker/SSH later | Cloud backends need paid accounts |
| 27 | Observability and audit | Full | Full | `diagnostics-otel`, `gateway/audit.md` | `agent/insights.py`, `hermes_logging.py` | `engine.audit.js`, `engine.observability.js` | Shared event bus + audit log | |
| 28 | Agent-to-agent protocol | Full | Full | `extensions/a2a`, `channels/a2a.md` | `plugins/platforms/a2a` | none | Own authenticated protocol | Must prevent loops and unlimited spawn |

## Classification summary at M1

| Class | Count (of 28 rows) | Meaning right now |
|---|---|---|
| VERIFIED | 0 | Nothing of ours is built or tested for these agents |
| NOT TESTED | 28 | Reference exists in source; ours not built |
| Expected BLOCKED without user-supplied accounts | 4, 5, 6, 7, 8 | Need real bot tokens/numbers |
| Expected UNSUPPORTED in the first release | 16 (mobile nodes), part of 8, 26 cloud backends | Needs native apps or paid services |

## Rules for updating this file

- A row moves to VERIFIED only with code at a commit, an automated test, and a recorded run against the real thing (real model, real service). A mocked or scripted run is recorded as PARTIAL and says "mock".
- Every status change cites a commit and an evidence file under `docs/evidence/agents/`.
- Reference evidence cells are existence only. Behavior parity is judged by our acceptance tests, not by reading the reference.

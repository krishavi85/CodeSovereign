# OpenClaw reference audit (M1)

Status: **source-level inventory, nothing executed.** This is a map of what the reference ships, not proof that any feature works.

## Pin

| Item | Value |
|---|---|
| Repository | https://github.com/openclaw/openclaw (shallow clone, no tags) |
| Commit | `2413b2576acb38fbd53ba38f20eb26aa9256d44c` (2026-11-03, "improve(ui): search the embedded settings list…") |
| Package version at that commit | `openclaw` 2026.10.10 |
| License | MIT, "Copyright (c) 2026 OpenClaw Foundation"; `THIRD_PARTY_NOTICES.md` present |
| Runtime requirement | Node `>=24.16.0 <25 || >=26.1.0`; 76 direct npm dependencies in the root `package.json`; pnpm workspace |
| Installed copy on this machine | MSIX `OpenClawFoundation.OpenClawGateway_2026.10.600.0_x64` (version 2026.10.6). REA static analysis of its `app/` folder: SHA-256 `7c51b595e9011321318d7e5b2a3fe2a13c350f752cd1cf1a07d0ec77d60d9f84`, 73,417 files inventoried, graph coverage partial (see `docs/AGENT_PARITY.md`). It is four patch releases older than the pinned commit, so the repository is the authority for this audit. |

## How the evidence was gathered

- The repository is complete source, so it was read with ordinary tools (directory listing, file reads, counts). REA is meant for shipped binaries and packages; it was used earlier on the installed MSIX and is not re-run on source.
- Nothing was built, installed or started. No plugin, skill, script or installer from the reference was executed.
- Claims below are one of: **observed** (a file or directory exists at the pinned commit), **documented** (OpenClaw's own docs say so), or **unknown** (not checked).

## Layout (observed)

| Path | What it holds |
|---|---|
| `src/` | Core. Subfolders include `agents`, `gateway`, `channels`, `routing`, `sessions`, `cron`, `hooks`, `memory`, `memory-host-sdk`, `context-engine`, `skills`, `plugins`, `plugin-sdk`, `plugin-state`, `mcp`, `browser-lifecycle-*`, `node-host`, `pairing`, `secrets`, `security`, `process`, `media`, `media-generation`, `media-understanding`, `realtime-transcription`, `talk`, `trajectory`, `acp`, `canvas`, `proxy-capture`, `provider-runtime`, `model-catalog` |
| `extensions/` | 191 entries. Channels (`discord`, `slack`, `telegram`, `whatsapp`, `signal`, `imessage`, `irc`, `matrix`, `msteams`, `googlechat`, `line`, `mattermost`, `nostr`, `twitch`, `sms`, `zalo`, …), model providers (`ollama`, `lmstudio`, `llama-cpp`, `vllm`, `sglang`, `openai`, `anthropic`, `google`, `openrouter`, …), search/web (`brave`, `duckduckgo`, `exa`, `firecrawl`, `searxng`, `tavily`, `perplexity`), speech/media, memory (`memory-core`, `memory-lancedb`, `memory-wiki`, `active-memory`), `browser`, `device-pair`, `skill-workshop`, `voice-call`, `a2a`, `mcp-relay`, `diagnostics-otel`, `diagnostics-prometheus`, `policy`, `workboard` |
| `skills/` | 51 bundled skills (e.g. `coding-agent`, `github`, `tmux`, `summarize`, `skill-creator`, `1password`, `obsidian`, `notion`, `weather`, `openai-whisper`) |
| `apps/` | Native companion apps (macOS, iOS, Android per `SECURITY.md`; a Windows hub per the docs) |
| `docs/` | Concepts, gateway, channels, automation, nodes, tools, security, platforms, plugins. This is the best capability source |
| `crates/`, `packages/`, `qa/`, `deploy/` | Rust helpers, shared packages, QA harness, deployment recipes (contents not read in detail) |

Test volume (observed): 16,505 `*.test.ts` files under `src/` and `extensions/`, of which 165 are `*.live.test.ts` (need real provider credentials).

## Capability inventory (documented in `docs/`, existence of the folder observed)

| Area | Evidence in repo | Notes for us |
|---|---|---|
| Gateway | `docs/gateway/` (protocol, pairing, health, restart-recovery, operator-scopes, multiple-gateways, tailscale, trusted-proxy-auth, openai-http-api, tools-invoke-http-api) | Single control plane with scoped operators; HTTP APIs compatible with OpenAI-style clients |
| Channels | `docs/channels/` and `extensions/*`. Core install ships A2A, Reef, Telegram, WebChat; the rest are plugins (Discord, Slack, Signal, WhatsApp, iMessage, Matrix, Teams, …) | Group mention activation, DM allowlists, pairing |
| Routing / multi-agent | `docs/concepts/multi-agent.md`, `agent-bindings.md`, `channel-routing.md`, `parallel-specialist-lanes.md`, `swarm.md` | Isolated sessions and workspaces per agent or sender |
| Agent loop | `docs/concepts/agent-loop.md`, `queue-steering.md`, `compaction.md`, `model-failover.md`, `retry.md`, `tools/loop-detection.md`, `tools/steer.md` | Steering and loop detection already mirrored in CodeSovereign's native agent |
| Memory | `docs/concepts/memory*.md` (builtin, honcho, provenance, search, active-memory, dreaming), `user-model.md` | Markdown workspace memory plus pluggable stores |
| Skills / plugins | `docs/tools/skills.md`, `skill-workshop.md`, `self-learning.md`, `plugin.md`, `creating-skills.md`; external registry "ClawHub" | Skill autonomy is the part we must gate (see Hermes audit) |
| Automation | `docs/automation/` (cron-jobs, hooks, standing-orders, imap, mcp-events), `gateway/heartbeat.md` | |
| Browser / computer | `docs/tools/browser*.md`, `chrome-extension.md`, `nodes/computer-use.md`, `tools/screen.md` | Needs Chromium control; Linux/WSL troubleshooting docs suggest it is fragile |
| Nodes (devices) | `docs/nodes/` (pairing, camera, location, voicewake, talk, node-exec, command-policy, file-transfers) | Requires native mobile apps; out of reach for a first release |
| Exec and sandboxing | `docs/tools/exec*.md`, `gateway/sandboxing*`, `sandbox-vs-tool-policy-vs-elevated.md`, `permission-modes.md`, `openshell*` | Modes deny / allowlist / ask / auto / full |
| Models | `docs/providers/`, `concepts/model-providers.md`, `local-models.md`; providers incl. Ollama, LM Studio, llama.cpp, vLLM, SGLang | Local-first coverage is broad |
| Media / voice | `docs/nodes/audio.md`, `talk`, `tools/tts*`, `image-generation.md`, `video-generation.md`, `music-generation.md`, `pdf.md` | |
| Web research | `docs/tools/web*.md`, `*-search.md`, `firecrawl.md` | Many providers; several need API keys |
| MCP | `docs/tools/mcp.md`, `extensions/mcp-relay`, `mcp-events` | |
| Observability | `diagnostics-otel`, `diagnostics-prometheus`, `docs/gateway/audit.md`, `logging.md` | |

## Security model (documented in `SECURITY.md`)

- OpenClaw is "local-first agent infrastructure for trusted operators". Anyone who can operate an agent can make it do anything that agent can do; session ownership and visibility are usability features, not security boundaries.
- Prompt-injection-only chains and scanner output are generally out of scope for their reports; they treat a hostile user sharing one trusted gateway as outside the model.
- `docs/security/` holds a threat model atlas, a network-proxy design and incident response notes (not read in full).
- Consequence for us: copy the *shape* (operator scopes, pairing, allowlists, permission modes) but enforce at privileged boundaries ourselves, per the project brief.

## Dependencies and licensing

- OpenClaw core and REA are MIT. Reusing code requires keeping the copyright and permission notice; reimplementing from documented behavior has no notice requirement.
- Third-party packages (76 direct deps, many more transitive) were **not** license-audited. A WhatsApp connector, browser driver or speech library may carry non-MIT terms or service terms; each needs a check before we depend on it.
- Several capabilities need external accounts or paid keys (search providers, cloud model providers, WhatsApp/Telegram/Slack/Discord bots). Those cannot be verified without credentials the user supplies.

## What this audit does not establish

1. That any listed feature works at this commit (no build, no run).
2. Behavior of the 191 extensions beyond their names and docs.
3. Source of the native apps and Rust crates.
4. Whether the installed 2026.10.6 MSIX differs functionally from this commit.
5. Dependency licenses and known vulnerabilities.

Next step to harden this audit (not done): build at the pin in an isolated directory with `pnpm install --ignore-scripts`, run its unit tests for `src/agents`, `src/cron`, `src/gateway`, and record pass counts. That downloads and builds third-party code, so it needs the user's go-ahead.

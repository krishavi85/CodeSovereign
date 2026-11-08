# Hermes Agent reference audit (M1)

Status: **source-level inventory, nothing executed.** A map of what the reference ships, not proof that any feature works.

## Pin

| Item | Value |
|---|---|
| Repository | https://github.com/NousResearch/hermes-agent (shallow clone, no tags) |
| Commit | `fd267bb3242a14c33d4899cffc60ee4be816f14d` (2026-11-03, "fix(desktop): MCP health sweep reads config and status from one source") |
| Package metadata | `pyproject.toml`: name `hermes-agent`, version `0.0.0` (releases are not versioned there), Python `>=3.11,<3.15`, license MIT |
| License | MIT, "Copyright (c) 2025 Nous Research" |
| Installed on this machine | **No.** Only an empty `~/.hermes/skills/pinokio` folder exists, so REA had nothing to analyze. The official installer pipes a remote script into a shell and was not run. |

## How the evidence was gathered

Ordinary reading of the cloned source. No dependency installed, no installer, skill, MCP server or script executed. Claims are **observed** (path exists), **documented** (README/docs say so) or **unknown**.

## Layout (observed)

| Path | What it holds |
|---|---|
| `agent/` | Agent internals: `context_compressor*`, `conversation_compression*`, `memory_manager`, `memory_provider`, `curator`, `insights`, `trajectory`, `prompt_builder`, `system_prompt`, `skill_commands`, `skill_bundles`, `provider_registry`, `model_metadata*` (incl. llama.cpp), `delegation_context`, `context_file_sources` |
| `tools/` | Tool implementations; 50 modules call `registry.register`. Includes `terminal`/process, `file_operations`, `browser_*` (CDP, supervisor, sessions), `computer_use`, `code_execution_*` (execute_code collapsing multi-step pipelines through RPC), `delegate_tool*` and `async_delegation*`, `cronjob_tools`, `kanban_tools`, `approval*` (smart/yolo/floors/gateway wait), `checkpoint_manager`, image/TTS/transcription tools |
| `tools/environments/` | Terminal backends: local, docker, ssh, modal, managed_modal, daytona, vercel_sandbox |
| `gateway/` and `plugins/platforms/` | One gateway process; platform adapters for Telegram, Discord, Slack, WhatsApp (and WhatsApp Cloud), Signal, Matrix, Mattermost, IRC, Email, SMS, Teams, Google Chat, Feishu, LINE, DingTalk, QQ Bot, WeCom, Weixin, Yuanbao, ntfy, SimpleX and others; an OpenAI-style `api_server`; webhook ingress; pairing; delivery ledger; hosted rooms |
| `cron/` | Scheduler with jobs, occurrences, missed-run handling, delivery queue, incidents, monitor, ownership/liveness checks |
| `skills/`, `optional-skills/` | 44 bundled and 149 optional `SKILL.md` skills across categories (software-development, research, devops, mlops, email, creative, …) |
| `plugins/` | `memory` (byterover, retaindb provider shims), `model-providers` (40 entries), `context_engine`, `delegation`, `browser`, `computer_use`, `kanban`, `image_gen`, `video_gen`, `web`, `security-guidance`, `google_meet`, `teams_pipeline` |
| `hermes_state*.py`, `hermes_cli/`, `tui_gateway/`, `ui-tui/`, `web/`, `apps/` | SQLite-backed state (with FTS), CLI/TUI, web UI, desktop apps |
| `acp_adapter/` | Agent Client Protocol adapter |
| `evals/`, `tests/` | Eval harness; 7,260 Python test files under `tests/` |
| `optional-mcps/`, `plugin-catalog/` | MCP and plugin catalogs |

## Capability inventory

| Area | Evidence | Notes for us |
|---|---|---|
| Closed learning loop | README ("creates skills from experience, improves them during use, nudges itself to persist knowledge"); `agent/curator.py`, `agent/learn_prompt.py`, `agent/insights.py` | This is the self-modification risk. Our design requires evaluation, versioning and approval before a skill gains permissions |
| Memory | `agent/memory_manager.py`, `memory_provider.py`, `hermes_state_fts.py`, README ("FTS5 session search with LLM summarization"; Honcho user modeling) | Keyword (FTS) plus summarization is the documented recall; semantic recall is via providers |
| Context compression | `agent/context_compressor*`, `conversation_compression*` | Large, heavily-tuned subsystem |
| Skills | `skills/`, `agent/skill_commands.py`, agentskills-style `SKILL.md` | Same open layout we already adopted |
| Delegation | `tools/delegate_tool*`, `async_delegation*`, `agent/delegation_*` | Parallel subagents with their own provider/model/limits |
| Messaging gateway | `gateway/`, `plugins/platforms/*` | 20+ adapters; each needs service credentials to test |
| Scheduling | `cron/`, `tools/cronjob_tools.py` | Natural-language jobs with delivery to any platform |
| Execution backends | `tools/environments/*` | Six backends plus plugin backends (Singularity/Apptainer) |
| Approvals | `tools/approval*.py` (smart, yolo, floors) | A `yolo` mode exists; we will not copy unrestricted auto |
| Browser / computer | `tools/browser_*`, `computer_use*` | |
| Models | `providers/`, `plugins/model-providers` (40), `agent/model_metadata_llamacpp.py` | Local endpoints supported |
| Research | `trajectory.py`, batch runner, `evals/` | Trajectory export for training |
| Voice | `base_streaming_tts.py`, `transcription_provider.py`, `tts_provider.py` | |
| MCP | `webhook_mcp_events.py`, `optional-mcps/`, desktop MCP health sweep (HEAD commit) | |
| ACP | `acp_adapter/` | Editor integration protocol |

## Security model (partly read)

`SECURITY.md` describes a single-tenant personal agent with layered posture, names one boundary as load-bearing, and states that in-process heuristics (for example command-pattern scanners) are not treated as boundaries. Only its first section was read here; §2 (trust model) and §3 (scope) still need a careful read before we claim to mirror them. The important lesson matches our own audit: pattern checks inside the agent process are not isolation.

## Dependencies and licensing

- MIT, notice must be kept if code is copied. We plan reimplementation of documented behavior, not code copying.
- Python 3.11-3.14 plus Node for the TUI. Dependency licenses and the many integrations' service terms were **not** audited.
- Backends such as Modal, Daytona and Vercel Sandbox are paid hosted services; they are optional and cannot be tested without accounts.

## What this audit does not establish

1. That any feature works at this commit.
2. Real behavior of the learning loop: what it writes, when, and what guard rails it has (needs a read of `agent/curator.py` and the skill-writing tools, then a sandboxed run).
3. Semantic (embedding) recall: only FTS and provider hooks were seen.
4. Dependency licenses/vulnerabilities; the Windows MSIX/installer path.
5. The official web docs beyond the pinned README.

Next hardening step (not done, needs go-ahead): create a venv in an isolated directory from the pin, run the unit tests for `agent/`, `cron/`, `tools/delegate*` and `tools/approval*`, and record pass counts.

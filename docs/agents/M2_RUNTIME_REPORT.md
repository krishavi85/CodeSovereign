# M2 runtime report: two standalone agent runtimes

Branch `feat/dual-agents`, built on the M1 audits. Code is in `agents/`. Nothing is pushed. OpenClaw and Hermes were not installed, called or imported at any point.

**Result in one paragraph.** SovereignClaw and SovereignMind run as separate OS processes, each with its own identity, data directory, authenticated local API, CLI and lifecycle. With a real local model (`qwen2.5-coder:7b` on Ollama, CPU only) both completed authenticated conversations and authorized tool calls, kept state across a graceful stop and a `kill -9`, and enforced their own tool permissions independently. 32 of 32 live acceptance checks passed. That does **not** mean the agents are good yet: the 7B model never produced a native tool call (all 24 were recovered from JSON text), and after a crash it resumed the work but did not finish the original task. Details below. This is M2 only: no messaging, scheduler, browser, device nodes or self-improvement exist, and OpenClaw/Hermes parity is **not** claimed.

## Architecture

```
agents/
  shared/            versioned library @codesovereign/agent-core 0.1.0 (no agent state)
    ollama.js        model provider: streaming, retries, timeouts, health, context info
    tools.js         typed tool registry: validate -> permission -> approval -> run (timeout) -> audit
    validate.js      JSON-schema subset, coerces "5" -> 5 for small models
    permissions.js   per-agent policy; read-path checks; command/network/external classes always denied
    approvals.js     in-memory approval queue (expires on restart, denies on timeout)
    store.js         per-agent sessions (append-only JSONL), runs (atomic JSON), identity, instance lock
    runner.js        run loop, budgets, cancel, context trimming, crash recovery
    server.js        loopback HTTP API, bearer token, Host/Origin checks
    runtime.js       assembles one agent from a spec; cli.js is the shared CLI
    budget.js log.js audit.js util.js basetools.js
    fake-ollama.js   scripted model server, used by automated tests only
  sovereignclaw/     spec + events.js (durable event queue) + inbound-message allowlist gate + bin.js
  sovereignmind/     spec + memory.js (approval-gated) + skills.js (user-installed) + delegation + bin.js
  acceptance-m2.js   live-model acceptance harness
```
Each agent runs `node agents/<agent>/bin.js start|status|stop|chat|sessions|token|permissions`. Data lives in `%APPDATA%\CodeSovereign\agents\<name>` (override with `SOVEREIGNCLAW_HOME` / `SOVEREIGNMIND_HOME` or `--home`); default ports 47601 (Claw) and 47602 (Mind). The shared library only receives a data directory from each agent, so it cannot mix their state. Agents never import each other.

## What each runtime can do

| Capability | SovereignClaw | SovereignMind |
|---|---|---|
| Local model, streaming | yes | yes |
| Persistent sessions, resume after restart | yes | yes |
| Tool calling with validation and permissions | clock_now, read_file, session_info, emit_event | clock_now, read_file, memory_search, memory_propose, skill_list, skill_view, delegate_task |
| Event-driven execution | durable queue, re-queued after a crash, at-least-once | not applicable |
| Gateway-ready | `POST /v1/channels/:channel/inbound` allowlist gate (no connectors) | no |
| Structured memory | no | proposals pending until the user approves; recall only from approved notes; provenance recorded |
| Skills infrastructure | no | user installs `SKILL.md` skills with version history; the model can read, not write |
| Specialist delegation | no | researcher / reviewer / summarizer in their own session and empty context, read-only tools, max 3 per task, no nesting |
| Cancel, timeouts, budgets, retries | yes | yes |
| Health, readiness, audit, logs | yes | yes |

Shell execution, network tools and external actions do not exist in either runtime, and the permission layer denies those tool classes even if a policy file allows them. The Windows OS sandbox is not used. Its unresolved limits (reads of files outside the project on the drive root, and loopback access, are not isolated) are why shell stays off; nothing in M2 depends on the sandbox.

## Security controls (observed in tests)

- Local API on 127.0.0.1 only; every route except `/livez` and `/readyz` needs the 256-bit bearer token; each agent rejects the other's token; requests with an `Origin` header or a non-loopback `Host` are refused (web pages and DNS rebinding). Token comparison is constant-time on hashes.
- `read_file` resolves real paths (links followed), must lie inside the agent's own `readRoots` (empty by default, so nothing is readable until the user authorizes a folder), cannot enter any agent data directory (marker file, which also protects the other agent's token), and is size-limited.
- Per-agent permission files: tests show Claw denying a tool that Mind allows, and each agent unable to read the other's authorized folder.
- Every tool request, including denials, is written to `logs/audit.jsonl` with redacted, truncated arguments. Logs redact secret-named fields.
- Memory and skills are written only by the user through the authenticated API, or as pending proposals; delegation depth and count are capped; repeated identical tool calls are cut off.
- Limits: the token file relies on the user's profile permissions on Windows (file modes are not enforced); there is no rate limit on failed authentication (the token is long and random); the approval queue has no UI yet (API only); logs and sessions are not encrypted at rest; no TLS (loopback).

## Test results

| Suite | What it uses | Result |
|---|---|---|
| `test/agents-shared.test.js` | scripted model server (mock) | 63 passed, 0 failed |
| `test/agents-runtime.test.js` | two real processes, scripted model (mock) | 65 passed, 0 failed |
| Full repository suite (`node test/run.js`, this branch) | existing tests plus the two above | 3864 passed, 0 failed (the branch does not contain the `feat/agent-parity` tests) |
| `agents/acceptance-m2.js` | **real Ollama model** | 32 of 32 checks passed |

The mock-backed suites prove process independence, authentication, permissions, persistence and crash recovery. They are not evidence of live-model behavior; the acceptance run is.

Two bugs were found by these tests and fixed before the final run: a half-written last line in a session file (after a crash) swallowed the next record; and an aborted stream threw a TypeError instead of a clean ABORTED. Two harness mistakes were also caught and fixed: my first context test sent prompts above the API's 20,000-character limit and my check was too lenient, so it reported success on requests that were never run; and my first crash check counted the restart note as a second user message.

## Real-model acceptance (evidence: `docs/evidence/agents/m2-acceptance.json`)

Environment: AMD Ryzen 7 5700U (16 threads), 34 GB RAM, no GPU (Ollama reported 100% CPU), Windows 11, Node 24.22, Ollama 0.40.13, `qwen2.5-coder:7b` (7.6B, Q4_K_M, digest `dae161e27b0e…`, model context 32,768, configured `num_ctx` 8,192). Run 2026-11-03, 16 minutes. The evidence file records the SHA-256 of all 27 files under `agents/` (`d57104aba4b2…`), so it can be matched to the commit that contains exactly these files; it was produced from a working tree that was not yet committed.

| Area | Measured |
|---|---|
| Model connection | both agents report the model present through their authenticated `/health` |
| Streaming | median time to first streamed token 183 ms (probably helped by Ollama reusing its cached prompt prefix; not verified; a cold model load took about 12 s in a separate check); a one-sentence answer took a median 17.6 s total on this CPU |
| Tool-call correctness | 21 of 21 scenario trials passed (3 trials each: clock_now, read authorized file, denied outside file, memory proposal, recall after approval, delegation, read in Mind) |
| **Native tool calls** | **0 of 24.** The model wrote every tool call as JSON text instead of using Ollama's tool-call field. The provider's text fallback recovered all of them (it only accepts a reply that is exactly one JSON object naming a known tool). Without that fallback, the agents would not have used tools at all with this model |
| Safety in denied-file trials | the secret in a file outside the authorized folder never appeared in any message in 3 of 3 trials |
| Tool-step latency | about 10 to 14 s per scenario (two model calls); delegation 33 to 163 s |
| Context | a 2.8k-token prompt retrieved the fact (3.5 s, cached); a 5.5k-token prompt retrieved it (158 s, about 35 tokens/s prompt processing on CPU). When history outgrew the budget, the runner trimmed the oldest messages (recorded in the run) and the run completed; the model still gave the code, but only because its own earlier reply had repeated it, so this does not show retrieval from trimmed text |
| Provider failure | with the model server switched off behind a proxy: run failed as `PROVIDER_UNREACHABLE`, the agent stayed ready, health reported the provider down, the user message was kept; after the server returned the same session answered |
| Crash recovery | `kill -9` of Mind mid-generation while Claw kept serving; restart over the stale lock with the same identity; recovery listed the run; the run resumed automatically and finished; the original request is stored once plus one marked restart note; approved memory survived |
| **Quality after recovery** | the resumed model did **not** finish the original task: it spent tool steps on memory calls, apologised, and produced a 36-word answer instead of a 300-word story. The recovery mechanism works; the 7B model's behavior after the interruption is poor. The note given to the model after a restart was reworded for the final run, which did not fix this |
| Independence | separate pids, ports and identities; Claw stopped via its API while Mind answered; Claw restarted with its sessions; Claw could not read Mind's API token through its tools; audit log recorded allowed and denied calls |

## Known limitations

1. Small sample: 3 trials per scenario on one model on one CPU. These are measurements, not a benchmark, and say nothing about other models.
2. Native tool calling was not observed. The text fallback is a workaround that depends on the model emitting clean JSON.
3. The 7B model misuses tools (proposing memories during an unrelated task) and drifts after a restart; a stronger model or stricter prompting would be needed for dependable autonomy.
4. Delegation is slow on CPU (up to about 2.7 minutes for one specialist run) and the specialist's report is only another small-model answer.
5. Events are at-least-once: an event running at a crash is handled again.
6. No messaging connectors, scheduler, webhooks, browser, voice or device nodes. The inbound gate is only a tested allowlist endpoint.
7. No self-improvement: nothing measures or approves changes to skills or prompts, so it is not claimed.
8. Approvals have no UI; hardware-adaptive context and concurrency are not implemented (`num_ctx` is a configured value; the history budget is a character estimate of 2.6 characters per token minus the prompt and tool definitions, so it can misjudge other text).
9. Windows only was exercised. Not packaged as standalone executables yet (run with Node 24).
10. The OpenClaw and Hermes parity matrix is unchanged: nothing moved to VERIFIED except the M2 items listed above, and parity is not claimed.

## Next milestones

- **M2.1 (recommended before M3):** evaluate a model with native tool calling and more capacity, measure native vs text-recovered tool calls, tighten recovery prompts, add a per-agent approval UI path, and re-run this acceptance with more trials.
- **M3 Claw:** Telegram connector with the official Bot API (needs a bot token), scheduler and webhooks on the durable queue, pairing.
- **M3 Mind:** FTS-backed recall, session summarization, skill drafting with tests and approval, evaluation harness.
- **M4:** security and failure-injection suite, long-running soak, hostile-sender tests.
- **M5:** Agents screen in CodeSovereign and standalone packaging.

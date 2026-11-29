# DB-2: Ollama adapters, typed output, streaming, cancellation, runtime probing (report)

Branch `feat/dual-brain-db2` (from `feat/dual-brain-db1` @ `abb606a`). Local only; nothing pushed or merged; PR #17 and every other review branch untouched.
**Nothing was downloaded.** `gpt-oss:20b` and `qwen3.5:9b` are registered but not installed and were not touched; the real-inference check used the two models that were already installed.

## Verdict: **PASS for the engineering gate; the two target models are UNTESTED** (they need your approval to download)

## 1. What was built (`electron/lib/dual-brain/ollama.js`, `adapters.js`, controller changes, migration 8, 2 new channels = 13)

| Part | Behaviour |
|---|---|
| `ollama.js` | The only Dual-Brain file with a socket; connects to **127.0.0.1 only** (no host option, no environment variable, no URL from the page). Calls exactly `/api/version`, `/api/tags`, `/api/ps`, `/api/chat`: **no pull, create, copy, push or delete exists in the code** (a test greps for it). Streaming NDJSON, response-size cap (60,000 characters per generation), wall-clock timeout, cancellation through an AbortSignal. The model's "thinking" text is counted and discarded. `unload()` asks for `keep_alive: 0` and then **confirms through `/api/ps`**; the HTTP status alone is not trusted. |
| `adapters.js` | Brain A / Brain B for Ollama with the same interface as the mocks. Structured output through Ollama's `format` schema; temperature 0, fixed seed, bounded `num_predict`/`num_ctx`. The goal is placed between `<goal>` tags and the system prompt says it is data; Brain B receives the approved plan (hash-checked handoff), the acceptance checks and, for a repair, only the **names of the failing checks**. Whatever comes back is parsed as JSON and then re-validated by the strict contract; the adapter has no tool, code or follow-up path. |
| Orchestrator | Per call: verify the model is installed *now* (else `MODEL_NOT_INSTALLED`: no download, no substitute) -> memory admission + lease -> stream with throttled `brain.progress` events (character counts only) and `brain.stats` -> **confirmed unload** -> release lease. An unload that cannot be confirmed stops the run (`UNLOAD_UNCONFIRMED`) and releases the lease with that reason. Cancel aborts the live stream within milliseconds, unloads, ends `cancelled`. Timeout, server down, runner crash, runaway output and non-JSON text each end the run with a specific code and no lease. Another program's loaded model blocks the run (`FOREIGN_MODEL_LOADED`) and is left loaded. |
| Probing | `probe` (read-only: version, tags, ps) records an append-only observation per registered Ollama model; `models` lists them. A model can be selected for a run only if the latest probe saw it installed. The four registered models: targets `gpt-oss:20b` (14,000 MB estimate), `qwen3.5:9b` (7,000 MB), and installed stand-ins `qwen2.5:7b-instruct`, `qwen2.5-coder:7b` (5,500 MB each). The memory figures are my estimates, not measurements. |
| IPC | `dualbrain:probe`, `dualbrain:models` (13 channels); the production wiring creates the loopback client. |

## 2. Real-inference check (installed models; `scripts/dual-brain/db2-live.js`, evidence `docs/dual-brain/evidence/db2-live.json`)

One real run on this machine (Ryzen 7 5700U, CPU only) through the orchestrator, Brain A = `qwen2.5:7b-instruct`, Brain B = `qwen2.5-coder:7b`: **verified in 54 s**. Plan: 3 steps. Patch: one file proposal containing the required text. Planner 72 tokens / 24.6 s, coder 58 tokens / 28.4 s (including model load). Each model's unload was **confirmed by `/api/ps`**, the lease alternated acquire/release, `/api/ps` was empty afterwards, no lease active, audit chain verified, no project file written. This harness replaces the native approval dialog with a stub that answers yes (a script cannot press Approve); it is not the product path.
What this does **not** show: any behaviour of gpt-oss-20b or Qwen3.5-9B (reasoning-field handling, the `think` setting I put in their profile, structured-output support, speed), or repair behaviour of a real model (the goal was easy).

## 3. Tests (new: 52 checks in `dualbrain-ollama`, plus updates; `dualbrain-*` total 210)

`dualbrain-ollama` runs the client and the orchestrator against a **fake Ollama on 127.0.0.1**: version/tags/ps; streaming and progress; thinking discarded; error line, HTTP 500, runaway output, hang -> timeout, mid-stream abort (the server sees the connection close), pre-aborted signal sends nothing; unload confirmed vs ignored; no server; static proof of no pull/create/delete; probing is read-only; a not-installed target cannot be chosen; full verified run (two chat requests, deterministic options, structured format, plan only to Brain B, goal delimited as data, nothing loaded afterwards); repair with failing-check feedback; non-JSON text, injected `verdict`, escaping path, runner crash, runaway output, a plan step outside the planner's capabilities, a patch embedding an AI instruction; model removed between selection and use; foreign model; low memory; stuck unload; timeout; cancel during live generation; server gone mid-run; audit chain.
**Defect found by the suite:** a pre-aborted request left its 10-minute timer alive (the test process never exited); the close handler is now registered before the abort check.

## 4. Packaged app (unpacked build, `scripts/dual-brain/db2-packaged.js`, 17 of 17 PASS)

The DB-1 checks (13-method bridge, off by default, refusals, approval dialog denied by timeout, fixture approval, mock run verified, migration 8, audit chain) plus: the real `probe` against the local server reports the two targets not installed with the "never downloaded automatically" note, and selecting `gpt-oss:20b` is refused (`MODEL_NOT_INSTALLED`). Evidence: `docs/dual-brain/evidence/db2-packaged.json`.

## 5. Not done / limits

* **The target models are not downloaded, so nothing is known about them here.** To go on I need your explicit approval to download `gpt-oss:20b` (about 14 GB) and `qwen3.5:9b` (about 7 GB) through Ollama (source: the Ollama library). Disk and RAM impact: a 20B model on 31 GB RAM with about 16 GB free is tight alongside normal applications; the lease will refuse rather than swap. CPU generation will be slow.
* **The `think` setting for gpt-oss and any Qwen3.5 specifics are unverified guesses** (marked `verified:false` in `PROFILES`).
* Streaming goes to the journal as counts, not text; there is no UI (DB-5). The orchestrator runs sequentially, one model at a time, by design.
* Memory admission still uses `os.freemem()` (estimates per model are mine); Model Studio's training manager still does not take the shared lease; proposals only, no apply; no OS isolation (main process); release gate **BLOCKED**; M3.16 not executed.

## 6. Full repository suite

Full run: **6851 passed, 1 failed** (the foundation test's table list did not yet include the new `runtime_probes` table; fixed). After the fix `modelstudio-foundation`, `modelstudio-ipc`, `sale-ipc` and the four `dualbrain-*` suites were re-run and pass; I did not repeat the ~10-minute full run.

## 7. Update 2026-11-11: the target models, downloaded with your approval

`gpt-oss:20b` (13 GB) and `qwen3.5:9b` (6.6 GB) were pulled with `ollama pull` after your explicit "Yes, download both"; nothing else was downloaded. Evidence: `docs/dual-brain/evidence/db2-live-qwen35.json`, `db2-live-gptoss.json`.

* **`qwen3.5:9b` as Brain B, `qwen2.5:7b-instruct` as Brain A: VERIFIED in 71 s** on the real orchestrator. Qwen3.5 honoured the structured-output schema with no `think` parameter; it streams a separate thinking field (459 characters here) that the client counted and discarded; 187 tokens in 46.9 s including load; unload confirmed by `/api/ps`; nothing loaded or leased afterwards. Its profile is now `verified: true` (one easy goal on one Ollama version: this is one observation, not a benchmark).
* **`gpt-oss:20b` as Brain A: the run was BLOCKED (`BLOCKED_RESOURCE`) in 52 ms, by design.** Admission needs the model estimate (14,000 MB, my figure) plus the 4 GiB floor = about 18.1 GB free; 14.7 GB was free. No request was sent to the model. So **gpt-oss-20b is downloaded but has never been run**: its structured-output behaviour, the `think: "low"` setting (still `verified: false`), its real memory footprint and speed are all unknown.
* To run it you would have to free about 3.5 GB (close other applications) or decide to lower the floor/estimate. I did not bypass the lease: loading a 13 GB model into 14.7 GB free on a 31 GB machine risks heavy swapping. If you want, a measured load (with the other applications closed) would replace my 14,000 MB estimate with a real number.

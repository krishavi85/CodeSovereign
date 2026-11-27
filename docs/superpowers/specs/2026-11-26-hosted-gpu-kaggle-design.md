# Hosted GPU (Kaggle batch jobs): design

Date: 2026-11-26. Status: **approved by the user**. Nothing described here is built.
Branch: `feat/hosted-gpu`, from `feat/android-a15` at `7ef0fb9`.

## 1. Intent

Let CodeSovereign run batches of prompts on Kaggle's free GPU, without a paid AI API, while local models keep working as they do now. Prompts go up only with the user's approval, and answers come back as untrusted text.

This is for batch work (model evaluation, comparison, bulk generation). It is not for live coding help.

## 2. What was measured

One throwaway benchmark, 2026-11-26, `qwen3.5:9b` through Ollama 0.40.18, model digest `56671c2ab938`, three prompts of up to 400 output tokens:

| | This PC (CPU) | Kaggle, one Tesla T4 |
|---|---|---|
| Output speed | 6.4 tokens/s | about 32 tokens/s |
| Setup before the first prompt | 13 s | 192 s (install 60, server 8, download 52, load 72) |
| First answer | 63 s | 95 s (82 s of it before writing began; cause unknown) |
| All three prompts | 205 s | 313 s, plus queue |

- Queue: at least 7 minutes; Kaggle's listed run time suggests about 12.
- From these figures, Kaggle wins at about 6 answers per job ignoring the queue, about 20 with a 12-minute queue.
- Same model and settings gave different text on GPU and CPU, so results cannot be checked by comparing text.
- The model used about 6.6 GB of one T4; the second T4 was idle.
- The Ollama server listened only on the notebook's own loopback. No tunnel.
- Sign-in (OAuth) expired about 3 hours after login and the CLI did not renew it.

Evidence (outside the repo): the session notes folder `kaggle-bench-2026-11-26`. One run, one model; not a general performance claim.

## 3. Goals, non-goals, anti-goals

**Goals**
1. One job type: run a set of prompts on one model, get the answers back.
2. A Hosted GPU panel in Settings with job list, status, logs and results.
3. A single-use native approval for every upload.
4. Jobs survive long queues, app restarts and an expired sign-in.
5. "Run on this PC" for the same job.
6. Evidence that states what actually ran.

**Not in this version** (narrower than the original specification)
- Dual-Brain, SovereignMind and SovereignClaw connections.
- Automatic routing between local and Kaggle. The user chooses.
- Embeddings, voice work, training, checkpoints, model downloads to this PC.
- Multi-GPU use. LM Studio as a job executor.
- Cancelling a submitted job (no cancel command in the CLI).
- Signing in from inside the app.

**Anti-goals** (failure even if it "works")
- Any project file or repository content uploaded.
- Any upload without a fresh approval.
- A tunnel or any inbound access to the notebook.
- Downloaded content executed or written into a project.
- Progress, quota or GPU information that was not reported by Kaggle.
- Mocked runs presented as live GPU runs.

## 4. Approaches considered

| Approach | Trade-off | Result |
|---|---|---|
| A. Separate Hosted GPU module in the app | Most new code; fits long remote waits; leaves tested Model Studio rules alone | **Chosen by the user** |
| B. A new Model Studio job type | Less new code; but its jobs assume a local worker with heartbeats and no network, so safety code would change | Rejected |
| C. Standalone script | Quickest; no UI, no approval dialog, agents cannot use it | Rejected |

## 5. Constraints

- Off by default (`hostedGpuEnabled` in the desktop state). While off: no process is started, no database is created, nothing touches the network.
- Do not merge or push without permission. Do not touch PR #17, A14/A15 evidence or Windows security settings. Release stays BLOCKED.
- Application-level controls only. Nothing here is OS isolation.
- Kaggle limits (quota, queue, session length, accelerator choice, terms) can change.

## 6. Design

Items marked **(call)** were decided by the writer, not discussed.

### 6.1 Parts

`electron/lib/hosted-gpu/`:

| File | Does | Depends on |
|---|---|---|
| `index.js`, `controller.js` | Wiring and flag, in the same shape as `dual-brain` | the files below |
| `ipc.js` | `hostedgpu:*` channels with request and response schemas, behind the sender guard | `modelstudio/schema` |
| `store.js` | Own SQLite database and job state machine | `node:sqlite` |
| `cli.js` | The only code that runs the Kaggle CLI | injected process runner |
| `package.js` | Builds the upload folder from validated prompts | `runner.py` |
| `results.js` | Validates downloaded results | none |
| `local-run.js` | Runs a job on this PC | `dual-brain/ollama`, compute lease |
| `runner.py` | Fixed notebook script | Kaggle image |

UI: `dist/hostedgpu/view.js` (pure rendering, escaped) and `dist/app.hostedgpu.js`, following the Dual-Brain pair.

### 6.2 Storage **(call)**

A separate database, `<userData>/hostedgpu/jobs.sqlite`, **not** the Model Studio registry. A new registry migration would make older builds refuse to open the registry (`REGISTRY_TOO_NEW`), breaking Model Studio and Dual-Brain for them.

The database defines its own `approvals`, `approval_decisions` and `audit_events` tables with the columns that `createApprovals` and `createAudit` expect, so both are reused as code. It has its own migration list. Job files live under `<userData>/hostedgpu/jobs/<jobId>/`, written through the existing artifact store.

### 6.3 Input

- The user picks a file in a native dialog opened by the main process. The page never names a path.
- Format **(call)**: a UTF-8 JSON array of strings.
- Limits **(call)**: 1 to 200 prompts, 8,000 characters each, 200 KB total.
- If the existing secret patterns (`redact` in `builder-bridge.js`) would change any prompt, the whole job is refused and the prompt number is shown. This catches known secret shapes only; it is not a guarantee.
- The panel shows every prompt before approval can be requested.

### 6.4 Models **(call)**

Fixed list, each with an expected Ollama digest:
- `qwen3.5:9b` (tested on Kaggle).
- `qwen2.5-coder:7b` and `gpt-oss:20b` are listed but disabled until one live run of each succeeds and its licence is recorded.

`gpt-oss:20b` is 13 GB against a 15 GB T4 and may not fit. Generation settings: temperature 0, seed 7, context 8192, output up to 1024 tokens (user can lower it); each model has its own "thinking" setting (off for `qwen3.5:9b`, as benchmarked). An answer that hit the token limit is marked as cut off.

### 6.5 Package and approval

- The upload folder holds exactly two files: the script and `kernel-metadata.json`. Kaggle uploads the script only, so prompts are embedded in it as one base64 JSON literal. Prompt text is never concatenated into code.
- Metadata is fixed: private, GPU on, internet on (needed to install Ollama and download the model), `NvidiaTeslaT4`, no data or model sources.
- Kernel slug: `codesovereign-job-<8 hex>`, one per job, so status and output are never ambiguous.
- Time cap: 15 to 120 minutes, default 30, passed as `-t`.
- Approval uses `createApprovals` and the native dialog, scope `gpu_upload`. It is bound to the SHA-256 of the final script and metadata, plus account name, model and time cap. Any change needs a new approval.
- The dialog states: account, model, number of prompts, size, script hash, time cap, "private notebook, internet on", "cannot be cancelled from this app", and the first three prompts shortened.
- `approvals.js` gets one small addition: dialog wording for `gpu_` scopes (today it would say "training job").
- Just before submitting, the app re-hashes the files on disk; a mismatch stops the job.

### 6.6 Kaggle CLI

- Found on PATH, else in `%APPDATA%\Python\Python3*\Scripts`, else picked by the user in a native dialog. Minimum version 2.2.5 **(call)**.
- Run without a shell, with fixed argument lists, a timeout, an output size cap and a minimal environment.
- Commands used: `--version`, `config view`, `quota --format json`, `kernels push`, `kernels status`, `kernels output --file-pattern`, `kernels logs`.
- The app never reads, copies or logs Kaggle credential files. CLI output is redacted before storage.
- "Authentication required" puts the panel in **Sign in needed** and shows the `kaggle auth login` command. Jobs keep their state and continue after sign-in.

### 6.7 Job states

`PREPARED -> SUBMITTING -> QUEUED -> RUNNING -> DOWNLOADING -> COMPLETED`

Also `FAILED`, `DISCARDED` (before submission only) and `SUBMIT_UNKNOWN`.

- One active Kaggle job at a time **(call)**.
- Submission is refused if the reported GPU quota left is less than the time cap, or if quota cannot be read.
- Status is checked every 60 s **(call)** while the app is open; on restart, active jobs resume checking.
- If the app stops or the push result is unclear, the job is `SUBMIT_UNKNOWN`: the app asks Kaggle about that slug and never resubmits by itself.
- An unrecognised Kaggle status is shown as received and does not change the state.
- No automatic retry of a submission. Reading commands retry up to three times.
- "Delete from Kaggle" removes a finished job's notebook after a native confirmation that says it cannot be undone. It is not offered as a cancel.
- A Kaggle error status gives `FAILED`, with the log fetched and stored.
- If Kaggle does not know the slug of a `SUBMIT_UNKNOWN` job, the user can mark it `FAILED`.
- Turning the feature off stops status checks. It does not stop a job already on Kaggle, and the panel says so before switching off.
- Local jobs use `PREPARED -> RUNNING -> COMPLETED | FAILED | DISCARDED` and, unlike Kaggle jobs, can be cancelled while running.

### 6.8 Runner script

1. Record GPU names and memory; stop if there is no GPU.
2. Install a pinned Ollama release and verify the archive's checksum. The implementer confirms the asset name and records the checksum; the benchmark's `curl | sh` installer is not carried over.
3. Start Ollama on `127.0.0.1` only; download the model; stop if its digest differs from the expected one.
4. Send one warm-up prompt, then each prompt, saving results after each so a time-out leaves partial results on Kaggle.
5. Write one `results.json`: job id, input hash, model, digest, Ollama version, GPU report, per-stage timings, and for each prompt the answer and token counts.

### 6.9 Results

- Download only `results.json` into a new empty folder; ignore anything else; refuse links.
- Accept only if: at most 5 MB, matches the schema, job id and input hash match, model digest matches, one entry per prompt.
- Missing answers (time cap) give `FAILED` with the partial results kept and labelled partial. If Kaggle keeps no output for a timed-out run, the job says so.
- Answers are shown as escaped text. They can be exported through a native save dialog. Nothing is executed or applied to a project.
- A valid file proves the shape and origin match this job. It does not prove the answers are correct.

### 6.10 Run on this PC **(call)**

The same prompts and settings (including the warm-up and the digest check) go to local Ollama through the existing loopback-only client, under the shared compute lease with a registered memory estimate per model. It needs no upload approval. It is never started automatically. If the model is missing or memory is insufficient, the job is `FAILED` with the actual reason; nothing is downloaded or substituted.

### 6.11 Panel

Settings card with the on/off switch, then: CLI and sign-in status, quota as reported (with the time it was read), choose prompts file, model, time cap, **Prepare**, **Approve and submit**, **Run on this PC**, job list with state and elapsed time, log, results, **Export**, **Open on Kaggle**, **Delete from Kaggle**. Every control calls real functionality. Unknown values read "unknown".

### 6.12 Evidence

Audit entries for flag changes, preparation, approval decisions, submission, state changes, download, validation and deletion. Each job records where it ran (`kaggle` or `local`) and whether a test double was used. Tests' fake runs can never be labelled live.

## 7. Testing and acceptance

Automated (`node test/run.js`), with a fake CLI runner and no network: missing or old CLI, signed out, quota exhausted or unreadable, no GPU, package build failure, push failure, unclear push, time-out, interrupted app, missing, oversized, corrupted or mismatched results, wrong digest, unknown model, upload without approval, changed content after approval, expired approval, duplicate submission, restart recovery, secret-shaped prompt, flag off means no process and no database. Plus view escaping and IPC schema tests, `npm run smoke`, and the full existing suite.

Live acceptance, only after the tests pass and with the user's approval in the app: one job of 10 prompts on `qwen3.5:9b` submitted from the panel, GPU recorded, results validated and shown, then the same job on this PC. Passing unit tests does not satisfy this.

The report must list what is unsupported (section 3) and anything not verified.

## 8. Not yet verified

Updated after the live run of 2026-11-27 (see `docs/hosted-gpu/HOSTED_GPU_REPORT.md`): installing the pinned archive inside Kaggle's image worked.

- Largest script Kaggle accepts.
- Failure status names as printed by CLI 2.2.5.
- Whether output survives a run stopped by `-t`.
- How quota is charged in general (the live job cost about its run time; the benchmark cost more than expected).
- Whether `gpt-oss:20b` fits on one T4.
- Kaggle's current terms for this use; the user should read them.

## 9. Left to the builder

Internal names, schema details, polling backoff, UI layout within section 6.11, and test structure.

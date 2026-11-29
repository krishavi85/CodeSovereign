# Hosted GPU (Kaggle batch jobs) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run a user-picked list of prompts on Kaggle's GPU (or on this PC) from CodeSovereign, with a native approval before any upload.

**Architecture:** A new main-process module `electron/lib/hosted-gpu/`, off by default, with its own SQLite database. The only external process is the Kaggle CLI, run without a shell. It reuses Model Studio's approvals, audit, artifact store and schema validator, and Dual-Brain's loopback Ollama client.

**Tech Stack:** Node (CommonJS), `node:sqlite`, Electron IPC, Python 3 (the notebook script), Kaggle CLI 2.2.5+, Ollama 0.40.18.

**Spec:** `docs/superpowers/specs/2026-11-26-hosted-gpu-kaggle-design.md`

## Global Constraints

- Work in this worktree on `feat/hosted-gpu` (base `7ef0fb9`). No merge, no push. Do not touch PR #17, A14/A15 evidence or Windows security settings. Release stays BLOCKED.
- Flag `hostedGpuEnabled`, default off. While off: no process, no database, no network.
- Tests never use the network, the real Kaggle CLI or a real model. A test double is never labelled live.
- No Kaggle upload outside the app's approval flow. The live run in Task 11 needs the user's own click.
- Never read, copy or log Kaggle credential files. Redact CLI output with `redact` from `../builder-bridge`.
- Limits: 1–200 prompts; 8,000 characters each; 200 KB total; time cap 15–120 minutes, default 30; output 1–1024 tokens, default 1024; results at most 5 MB; one active Kaggle job; status check every 60 s; CLI at least 2.2.5.
- Models: `qwen3.5:9b` digest `56671c2ab938` (enabled, `think:false`, 7000 MB); `qwen2.5-coder:7b` `dae161e27b0e` (disabled, 5500 MB); `gpt-oss:20b` `f38aa0c53da5` (disabled, `think:'low'`, 14000 MB). Digests compare on the first 12 characters.
- Generation: `temperature 0, seed 7, num_ctx 8192`.
- No new npm dependency.
- Tests are `test/hostedgpu-*.test.js`, each `module.exports = async (t) => {}`, run with `node test/run.js hostedgpu`. Existing tests are never weakened.
- Local commits only, one per task, each message ending with the session's `Co-Authored-By` line.

## Review Focus

1. A prompts file with a BOM, not an array, empty or non-string entries, or non-ASCII text: BOM and non-ASCII work; the rest give an error naming the entry. (Task 2)
2. Kaggle CLI exits 0 while printing a push error: the job is not treated as submitted. (Task 5)
3. An answer containing HTML or script: shown as text. (Task 10)
4. App closed during download or submission: on restart the download repeats; the submission is never repeated. (Task 7)
5. Windows paths with spaces (user profile, temp folder): CLI calls still work. (Task 5)

## File map

| File | Responsibility |
|---|---|
| `electron/lib/hosted-gpu/constants.js` | Limits, models, states |
| `electron/lib/hosted-gpu/store.js` | Database, migrations, job state machine |
| `electron/lib/hosted-gpu/package.js` | Prompt parsing, upload folder |
| `electron/lib/hosted-gpu/runner.py` | Notebook script template |
| `electron/lib/hosted-gpu/results.js` | Result validation |
| `electron/lib/hosted-gpu/cli.js` | Kaggle CLI wrapper |
| `electron/lib/hosted-gpu/controller.js` | Job orchestration |
| `electron/lib/hosted-gpu/local-run.js` | Run on this PC |
| `electron/lib/hosted-gpu/ipc.js`, `index.js` | Channels and exports |
| `dist/hostedgpu/view.js`, `dist/app.hostedgpu.js` | Panel |
| Modify: `modelstudio/approvals.js`, `modelstudio/model-registry.js`, `electron/main.js`, `electron/preload.js`, `dist/index.html` | Small additions |

---

### Task 1: Setup, constants and job store

**Files:** Create `constants.js`, `store.js`, `test/hostedgpu-store.test.js`. Modify `electron/lib/modelstudio/model-registry.js` (add `wrap` to `module.exports`).

**Interfaces:**
- Consumes: `createAudit(db, redact)`, `createApprovals({db, audit, confirm, ttlMs})`.
- Produces: `constants`: `{ LIMITS, MODELS: {[key]:{digest, enabled, think, estMb}}, OPTIONS, OLLAMA_VERSION:'0.40.18', MIN_CLI:'2.2.5', ACTIVE_KAGGLE: ['SUBMITTING','QUEUED','RUNNING','DOWNLOADING','SUBMIT_UNKNOWN'] }`.
- `openStore(file, {now?}) -> { db, audit, createJob(rec) -> job, get(jobId) -> job|null, list() -> job[], transition(jobId, to, patch?) -> job, close() }`
- `job`: `{ jobId:'gjob_<16 hex>', target:null|'kaggle'|'local', state, model, minutes, maxOutputTokens, promptCount, sourceName, inputSha256, owner, slug, remoteStatus, error, partial, remoteDeleted, testDouble, createdAt, updatedAt, startedAt, endedAt }`

States: Kaggle `PREPARED -> SUBMITTING -> QUEUED -> RUNNING -> DOWNLOADING -> COMPLETED`; local `PREPARED -> RUNNING -> COMPLETED`. Also: `PREPARED -> DISCARDED`; any non-terminal except `PREPARED` `-> FAILED`; `SUBMITTING -> SUBMIT_UNKNOWN`; `SUBMIT_UNKNOWN -> QUEUED|RUNNING|DOWNLOADING|FAILED`; `QUEUED -> DOWNLOADING`; local `RUNNING -> DISCARDED` (cancel). `COMPLETED`, `FAILED`, `DISCARDED` are terminal.

- [ ] **Step 1:** Run `npm ci` in the worktree, then `node test/run.js`. Record the pass/fail count as the baseline.
- [ ] **Step 2:** Write the failing test:

```js
const s = openStore(':memory:');
const j = s.createJob({ model: 'qwen3.5:9b', minutes: 30, maxOutputTokens: 1024, promptCount: 1, sourceName: 'p.json', inputSha256: 'a'.repeat(64), testDouble: true });
t.match('id shape', j.jobId, /^gjob_[0-9a-f]{16}$/); t.equal('starts PREPARED', j.state, 'PREPARED');
await t.throwsAsync('cannot skip to COMPLETED', async () => s.transition(j.jobId, 'COMPLETED'));
s.transition(j.jobId, 'DISCARDED');
await t.throwsAsync('terminal stays terminal', async () => s.transition(j.jobId, 'SUBMITTING'));
t.ok('audit chain verifies', s.audit.verify().ok);
```
Also: reopening a file database returns the same job; `createApprovals({db: s.db, audit: s.audit, confirm: async () => true}).prepare({purpose:'gpu_upload', summaries:{gpu_upload:'x'}}, ['gpu_upload'])` then `decide(hash,'granted')` and `consume` works, and a second `consume` throws.
- [ ] **Step 3:** Run it; expect FAIL (module not found).
- [ ] **Step 4:** Implement. `store.js` opens `node:sqlite`, wraps it with `registry.wrap`, migrates by `PRAGMA user_version`. Copy the `approvals`, `approval_decisions`, `audit_events` columns and their triggers from `modelstudio/migrations.js` (including `params_hash`, `params_json`, `expires_at`, `consumed_job_id`). A trigger also refuses leaving a terminal state.
- [ ] **Step 5:** Run `node test/run.js hostedgpu`; expect PASS. Commit with the spec and this plan.

### Task 2: Prompts and upload package

**Files:** Create `package.js`, `test/hostedgpu-package.test.js`.

**Interfaces:**
- `parsePrompts(buf: Buffer) -> string[]`; errors carry `code`: `BAD_PROMPTS`, `TOO_LARGE`, `SECRET_IN_PROMPT` (message gives the 1-based prompt number, never the text).
- `buildPayload({jobId, prompts, model, maxOutputTokens, minutes}) -> {bytes: Buffer, sha256}`; JSON `{schema:1, jobId, model, digest, think, options:{...OPTIONS, num_predict}, ollamaVersion, budgetSeconds: minutes*60-120, prompts}`.
- `buildPackage({template, payload, owner, jobId}) -> {slug:'codesovereign-job-<first 8 hex of jobId>', script, metadata, scriptSha256, metadataSha256}`.

- [ ] **Step 1:** Failing tests:
  - `parsePrompts` accepts `'﻿["héllo 漢"]'` → `['héllo 漢']`.
  - `{}`, `[]`, `[1]`, `["  "]`, invalid JSON → `BAD_PROMPTS`; 201 prompts, one of 8,001 characters, total over 200 KB → `TOO_LARGE`.
  - A prompt `'key sk-' + 'a'.repeat(40)` at position 2 → `SECRET_IN_PROMPT`, message contains `2`, not `sk-`.
  - A prompt `'"""\nimport os\n__PAYLOAD_B64__'` appears nowhere in `script` as text; decoding the single base64 literal gives bytes equal to `payload.bytes`.
  - `metadata` parses to `{id: owner+'/'+slug, title: slug, code_file:'runner.py', language:'python', kernel_type:'script', is_private:'true', enable_gpu:'true', enable_internet:'true', machine_shape:'NvidiaTeslaT4', dataset_sources:[], competition_sources:[], kernel_sources:[], model_sources:[]}`.
  - `owner` not matching `^[A-Za-z0-9_-]{1,60}$` throws.
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Implement. Detect secrets with `redact(p) !== p`. `template` must contain `__PAYLOAD_B64__` exactly once.
- [ ] **Step 4:** Run; expect PASS. Commit.

### Task 3: Notebook runner

**Files:** Create `runner.py`, `test/hostedgpu-runner.test.js`.

**Interfaces:**
- Consumes: payload from Task 2.
- Produces `/kaggle/working/results.json`: `{schema:1, jobId, inputSha256, status:'ok'|'partial'|'failed', error, model, digest, ollamaVersion, gpus:[string], timings:{install,server,download,load}, answers:[{index, text, outputTokens, seconds, cutOff}]}`.
- Python: `run_prompts(payload, call, save, clock) -> results`, `setup(payload, timings)`, `main()` under `if __name__ == "__main__"`. Importing the file does nothing.

- [ ] **Step 1:** Read Ollama's v0.40.18 release `sha256sum.txt`; record the Linux amd64 archive's exact name and SHA-256 as constants in `runner.py`. If no checksum is published, stop and tell the user.
- [ ] **Step 2:** Failing tests. A Node test substitutes a payload, then runs a small Python harness that imports the file and calls `run_prompts` with a fake `call` and `clock`. Assert: one warm-up call before the timed prompts and absent from `answers`; `save` called after each answer; `cutOff` true when `eval_count >= num_predict`; when the clock passes `budgetSeconds` no further prompt is sent and `status == 'partial'`; a wrong digest gives `failed` and sends no prompt; `inputSha256` equals the payload's; `check_gpus([])` raises, and `main` then writes `status:'failed'`. Static checks: no `| sh`, `OLLAMA_HOST` is `127.0.0.1:11434`, no `0.0.0.0`, no `ngrok`/`cloudflared`. If no Python is found, the test prints that the behaviour checks were skipped and records no pass for them.
- [ ] **Step 3:** Run; expect FAIL.
- [ ] **Step 4:** Implement, starting from the benchmark script (notes folder `kaggle-bench-2026-11-26/bench.py`). `setup` stops if `nvidia-smi` lists no GPU, downloads the archive, verifies the checksum before extracting.
- [ ] **Step 5:** Run; expect PASS. Commit.

### Task 4: Result validation

**Files:** Create `results.js`, `test/hostedgpu-results.test.js`.

**Interfaces:** `readResults(dir, {jobId, inputSha256, digest, promptCount}) -> {ok:boolean, partial:boolean, code?, results?}`. Codes: `MISSING_RESULTS`, `NOT_A_FILE`, `TOO_LARGE`, `BAD_JSON`, `BAD_SCHEMA`, `MISMATCH`, `REMOTE_FAILED`.

- [ ] **Step 1:** Failing tests, one per code, plus: `results.json` as a link → `NOT_A_FILE`; wrong `jobId`, input hash or digest → `MISMATCH`; duplicate or out-of-range `index` → `BAD_SCHEMA`; fewer answers than `promptCount` → `ok:false, partial:true` with `results` kept; extra files in `dir` ignored; a full valid file → `ok:true, partial:false`. Link test skips visibly where links cannot be created.
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Implement with `lstat`, a size check before reading, and `modelstudio/schema.validate` with `additionalProperties:false`. Each answer's text at most 20,000 characters.
- [ ] **Step 4:** Run; expect PASS. Commit.

### Task 5: Kaggle CLI wrapper

**Files:** Create `cli.js`, `test/hostedgpu-cli.test.js`.

**Interfaces:**
- `findKaggle({env, exists, readdir}) -> string|null` (PATH, then `%APPDATA%\Python\Python3*\Scripts\kaggle.exe`).
- `createKaggleCli({exePath: () => string|null, run?}) -> { isTestDouble, version(), account() -> {owner}, quota() -> {remainingHours, refreshAt}, push(dir, minutes) -> {outcome:'submitted'|'rejected'|'unknown', message}, status(ref) -> {status:string|null, raw}, output(ref, dir), logs(ref) -> string, remove(ref) }`
- `run(exe, args, {timeoutMs}) -> {code, stdout, stderr, timedOut}`; default uses `execFile`, no shell, 2 MB output cap, environment limited to `PATH, SystemRoot, TEMP, TMP, USERPROFILE, APPDATA, LOCALAPPDATA, HOME` plus `PYTHONIOENCODING=utf-8`.
- Error codes: `CLI_MISSING`, `CLI_TOO_OLD`, `SIGNED_OUT`, `QUOTA_UNREADABLE`, `CLI_FAILED`.

Exact arguments: `--version`; `config view`; `quota --format json`; `kernels push -p <dir> --accelerator NvidiaTeslaT4 -t <seconds>`; `kernels status <ref>`; `kernels output <ref> -p <dir> -o --file-pattern ^results\.json$`; `kernels logs <ref>`; `kernels delete <ref> -y`.

- [ ] **Step 1:** Failing tests with a fake `run` and these real outputs:
  - `Kaggle CLI 2.2.5` → ok; `2.2.4` → `CLI_TOO_OLD`.
  - `- username: someone` → owner.
  - `[{"resource":"GPU","used":"2.22h","remaining":"27.78h","total":"30.00h","refreshAt":"2026-11-28T00:00:00+00:00"}]` → `27.78`; garbage → `QUOTA_UNREADABLE`.
  - Output starting `Authentication required` (exit 0 or 1) → `SIGNED_OUT`.
  - `Kernel version 1 successfully pushed.` → `submitted`; `Kernel push error: x` with exit 0 → `rejected`; timeout or empty output → `unknown`.
  - `... has status "KernelWorkerStatus.QUEUED"` → `QUEUED`; unmatched text → `status:null` with `raw`.
  - A ref not matching `^[A-Za-z0-9_-]+/codesovereign-job-[0-9a-f]{8}$` throws before `run`.
  - A `dir` containing spaces arrives as one argument. A token-shaped string in output is redacted in errors and `logs`.
  - `findKaggle` finds the AppData install when PATH has none; `exePath()` returning null → `CLI_MISSING` without calling `run`.
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run; expect PASS. Commit.

### Task 6: Controller — prepare, approve, submit

**Files:** Create `controller.js`, `test/hostedgpu-submit.test.js`. Modify `electron/lib/modelstudio/approvals.js` (dialog title/message for scopes starting `gpu_`).

**Interfaces:**
- `createHostedGpu({dataDir, flag:{get,set}, confirm, pickFile, cli, ollama, getLeases, clock?, measureFreeMb?, pollMs?, approvalTtlMs?}) ->` object with `enabled()`, `status()`, `setEnabled(on)`, `refreshAccount()`, `pickPrompts() -> {sourceId, sourceName, prompts}|{cancelled:true}`, `prepare({sourceId, model, minutes, maxOutputTokens}) -> {jobId}`, `approveAndSubmit(jobId, decision) -> {decided, state}`, `discard(jobId)`, `jobs()`, `job(jobId) -> job with prompts and log`, `internal:{store(), close()}`.
- `pickFile() -> Promise<string|null>`. Job files: `<dataDir>/jobs/<jobId>/{payload.json, package/runner.py, package/kernel-metadata.json, log.txt, results.json}`.
- Dialog title `Approve Kaggle upload?`, message `Approve this ONE upload with exactly these settings?`.
- Approval params: `{purpose:'gpu_upload', jobId, owner, model, minutes, scriptSha256, metadataSha256, summaries:{gpu_upload}}`. The summary states account, model, prompt count, size, script hash prefix, time cap, `private notebook, internet on`, `cannot be cancelled from this app`, and the first three prompts cut to 120 characters.

- [ ] **Step 1:** Failing tests with a fake CLI (`isTestDouble: true`):
  - Flag off: every method except `status`/`setEnabled` throws `HOSTED_GPU_DISABLED`; `dataDir` does not exist; the fake CLI has zero calls.
  - Disabled or unknown model → `BAD_MODEL`; minutes 14 or 121 → `BAD_REQUEST`.
  - Declined dialog → no `push`, job stays `PREPARED`. Approved → one `push`, state `QUEUED`, `testDouble` true.
  - Script file edited after prepare → `CHANGED`, no push. Account name changed after the dialog → no push.
  - Quota remaining below `minutes/60`, or unreadable → `QUOTA`, no push.
  - Second submit while a job is active → `JOB_ACTIVE`; calling twice concurrently pushes once.
  - `rejected` → `FAILED`; `unknown` → `SUBMIT_UNKNOWN`; `SIGNED_OUT` before push → job stays `PREPARED`, `status().signIn === 'needed'`.
  - The summary contains `cannot be cancelled` and the first prompt. Existing training and Dual-Brain dialog wording is unchanged.
  - The audit trail holds `hostedgpu.flag.set`, `.job.prepare`, `.job.submit` and `.job.state` entries plus the approval decision, and none contains prompt text. Later tasks add `.job.download`, `.job.validate` and `.job.delete`.
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Implement. Order: check active job, account and quota → request approval → recheck account and file hashes → consume approval and move to `SUBMITTING` in one transaction → push.
- [ ] **Step 4:** Run `node test/run.js hostedgpu` and `node test/run.js modelstudio`; expect PASS. Commit.

### Task 7: Controller — monitor, download, recover, delete

**Files:** Modify `controller.js`. Create `test/hostedgpu-monitor.test.js`.

**Interfaces:** adds `tick() -> Promise<void>` (main process only), `resolveUnknown(jobId)`, `deleteRemote(jobId)`, `results(jobId)`. `setEnabled(true)` starts the timer; `false` stops it.

- [ ] **Step 1:** Failing tests:
  - `QUEUED → RUNNING → COMPLETE` across ticks ends `COMPLETED` with validated results.
  - `ERROR` or `CANCEL_ACKNOWLEDGED` → `FAILED` with log stored. Unrecognised status → state unchanged, `remoteStatus` holds the raw text.
  - Each Task 4 failure code → `FAILED` with that code; partial → `FAILED`, `partial:true`, results readable.
  - Read commands retry at most three times; `SIGNED_OUT` keeps the state and a later tick continues.
  - Reopen with a job in `SUBMITTING` → `SUBMIT_UNKNOWN`, zero pushes; status found → follows it; not found → stays until `resolveUnknown` marks `FAILED`.
  - Reopen with a job in `DOWNLOADING` → downloads again into an emptied folder and completes.
  - `deleteRemote` only for terminal Kaggle jobs, only after `confirm` grants (message says it cannot be undone).
  - Two overlapping `tick()` calls issue one status request. Flag off → `tick` makes no call.
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run; expect PASS. Commit.

### Task 8: Run on this PC

**Files:** Create `local-run.js`, `test/hostedgpu-local.test.js`. Modify `controller.js`.

**Interfaces:**
- `runLocal({ollama, leases, job, payload, signal, onAnswer}) -> results` in the Task 3 shape, `gpus: []`.
- Controller adds `runLocal(jobId) -> {jobId}` (runs a `PREPARED` job; for any other job, creates a copy and runs that) and `cancelLocal(jobId)`.
- Consumes `ollama.tags()`, `ollama.chat(req, {signal, timeoutMs})`, `ollama.unload(model)`, `leases.acquire({kind:'inference', ownerId:jobId, modelKey, estMb, waitMs})`, `leases.release(leaseId)`.

- [ ] **Step 1:** Failing tests with a fake client and fake leases: warm-up excluded; all answers → `COMPLETED`, `target:'local'`; missing model → `FAILED` `MODEL_NOT_INSTALLED`; wrong digest → `FAILED` `MISMATCH`; lease refusal → `FAILED` with the lease's code and reason; cancel → `DISCARDED`, lease released; lease released after errors; running a completed Kaggle job creates a new job with the same `inputSha256`; no CLI call and no approval; reopening with a local job left `RUNNING` marks it `FAILED` `INTERRUPTED`.
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Implement. `cutOff` is `evalCount >= num_predict`.
- [ ] **Step 4:** Run; expect PASS. Commit.

### Task 9: IPC and application wiring

**Files:** Create `ipc.js`, `index.js`, `test/hostedgpu-ipc.test.js`. Modify `controller.js`, `electron/main.js` (beside the Dual-Brain block), `electron/preload.js`.

**Interfaces:**
- `ipc.register(handle, controller) -> channel[]`; channels `hostedgpu:` + `status, setEnabled, refreshAccount, pickCli, pickPrompts, prepare, approveAndSubmit, runLocal, cancelLocal, discard, resolveUnknown, deleteRemote, jobs, job, results, exportResults, openOnKaggle`.
- `window.desktop.hostedGpu.<same name>(request)`.
- `index.js`: `{ create: createHostedGpu, ipc }`.
- Controller adds `pickCli()`, `exportResults(jobId)`, `openOnKaggle(jobId)`, with injected `pickExe`, `pickSavePath`, `openExternal`.

- [ ] **Step 1:** Failing tests, following `test/dualbrain-ipc.test.js`: unknown property, bad `jobId`, or a path-like property is `BAD_REQUEST`; all but `status`/`setEnabled` refuse while off; a response containing a key named `path`, `dir` or `file` is `BAD_RESPONSE`; `openOnKaggle` opens only `https://www.kaggle.com/code/<owner>/<slug>`; export writes only to the dialog's path.
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Implement. In `main.js`: `dataDir` is `<userData>/hostedgpu`, flag `hostedGpuEnabled`, `confirm` from `createNativeConfirm`, `ollama` from `dual-brain/ollama`, `getLeases` builds `createLeases` on `modelStudio.internal.ensure()` with `measureFreeMb` and `foreignModels` as `dual-brain/controller.js` does; stop the timer on `before-quit`. The picked CLI path is stored as `hostedGpuCli`.
- [ ] **Step 4:** Run `node test/run.js` (whole suite); expect the baseline plus the new tests, 0 failed. Commit.

### Task 10: Panel

**Files:** Create `dist/hostedgpu/view.js`, `dist/app.hostedgpu.js`, `test/hostedgpu-view.test.js`. Modify `dist/index.html` (two script tags after the Dual-Brain pair).

**Interfaces:** `window.CSHostedGpuView` / `module.exports`: `settingsCardHtml(state) -> string`, `panelHtml(state) -> string`. `state = {enabled, status, preview, jobs, detail, busy, error}`.

- [ ] **Step 1:** Failing tests: an answer, prompt, error or log containing `<img src=x onerror=alert(1)>` appears only escaped; unknown quota or status reads `unknown`; signed out shows `kaggle auth login`; **Approve and submit** appears only for a `PREPARED` job with its prompts shown; no cancel control for a Kaggle job; partial and cut-off answers are labelled; flag off renders only the switch.
- [ ] **Step 2:** Run; expect FAIL.
- [ ] **Step 3:** Implement following `dist/dualbrain/view.js` and `dist/app.dualbrain.js`, inside the Settings card. Controls exactly as spec 6.11. Turning off with an active job warns that it keeps running on Kaggle.
- [ ] **Step 4:** Run the tests and `npm run smoke` (exit 0). Start the app, switch the feature on, screenshot the panel, switch it off. Commit.

### Task 11: Verification, report and live acceptance

**Files:** Create `docs/hosted-gpu/HOSTED_GPU_REPORT.md`.

- [ ] **Step 1:** Run `node test/run.js`, `npm run smoke`, `npm run acceptance`. Record counts.
- [ ] **Step 2:** Write the report: what was built, test results, model table, unsupported capabilities (spec 3), unverified items (spec 8), and `Live acceptance: NOT RUN`.
- [ ] **Step 3:** Commit.
- [ ] **Step 4:** Ask the user to sign in to Kaggle and, in the app, approve one 10-prompt `qwen3.5:9b` job (made-up prompts), then run it on this PC. Record job id, GPU, timings, quota before and after, and failures. If it fails, report it as failed.
- [ ] **Step 5:** Update the report and spec section 8. Commit.

# Hosted GPU: build report

Date: 2026-11-27. Branch `feat/hosted-gpu`, from `feat/android-a15` at `7ef0fb9`. Not merged, not pushed. Release stays BLOCKED.

**Live acceptance: PASSED on 2026-11-27** (one Kaggle job and one run on this PC, both completed). This covers the success path only; see "Live acceptance result". Passing it does not check that the answers are correct.

## What was built

A feature that is off by default (Settings > Advanced > Hosted GPU):

- pick a prompts file (a JSON list of texts), see every prompt, prepare a job;
- approve one upload in a native dialog, then the job is submitted through the Kaggle CLI;
- status checks, download, validation and display of results, restart recovery;
- run the same job on this PC through the local Ollama server;
- export, open on Kaggle, delete the Kaggle notebook (with its own confirmation).

Code: `electron/lib/hosted-gpu/`, `dist/hostedgpu/`, `dist/app.hostedgpu.js`. Changes to existing code: dialog wording for `gpu_` approvals, one extra export in `model-registry.js`, wiring in `main.js`, `preload.js`, `index.html`. No new dependency and no change to the Model Studio database.

## Test results (this PC, commit `ca8557d`)

| Check | Result |
|---|---|
| Full suite | 8545 passed, 0 failed (baseline before the work: 8183, 0 failed) |
| Of which Hosted GPU | 362 |
| `npm run smoke` | exit 0, no renderer errors |
| `npm run acceptance` | 39/39 |
| Skipped | the refusal of a file link as a results file (this account cannot create links) |

All Hosted GPU tests use test doubles for the Kaggle CLI, the model server and the dialog. **They are not evidence that a GPU job works;** the live run below is the only such evidence.

Checked in the real application: the panel renders with the switch off and on, nothing is created while off at start-up, and **Check connection** read the real CLI (2.2.5, signed in, quota). That is a read-only call; nothing was uploaded.

The native upload dialog, the prompts file picker and a real local run were exercised in the live run. The delete dialog, the export and program pickers and CI on this branch have **not** been.

## Review

One independent review of the whole branch: no critical findings, three important, four minor.

Fixed, each reproduced by a failing test first:
- a server error or dropped connection during upload was shown as a failed job although Kaggle might be running it;
- "Kaggle says: not found" appeared for any failed status check;
- answers saved by a run that Kaggle ended early were thrown away;
- (reported as minor) a submission stopped after approval blocked that job for 30 minutes.

Left open:
- the CLI is run with a minimal environment, so sign-in through `KAGGLE_API_TOKEN`, a custom config folder or a proxy variable does not work; `kaggle auth login` or a token file does;
- if setup uses the whole time budget, the job is labelled partial with no answers;
- if the CLI program cannot be started at all, the job is shown as unclear instead of not sent.

Found in the live run's records, fixed afterwards, each reproduced by a failing test first:
- audit entries with a missing value (such as a state change without an error) were saved as invalid JSON, so their details could not be read back. The fix is in the shared `modelstudio/audit.js`, so it also covers Model Studio;
- the automatic download and check of results were recorded with the actor `user`; they are now `system`.

Entries written before the fix stay as they are (the audit log is append-only), including those of the live run.

## Models

| Model | Digest | State |
|---|---|---|
| `qwen3.5:9b` | `56671c2ab938` | enabled; ran on a Kaggle T4 and on this PC through this code |
| `qwen2.5-coder:7b` | `dae161e27b0e` | disabled: no live run, licence not recorded |
| `gpt-oss:20b` | `f38aa0c53da5` | disabled: no live run, may not fit on one T4, licence not recorded |

## Differences from the design

- The runner stops itself 2 minutes before the time cap so that partial results are saved.
- A copy made by **Run on this PC** has its own input hash (the upload names the job id); prompts and settings are identical.
- After an early end on Kaggle the app also tries to download results.

## Not supported

Dual-Brain, SovereignMind and SovereignClaw connections; automatic choice between local and Kaggle; embeddings, voice work, training; a second GPU; LM Studio as an executor; cancelling a submitted job; signing in from inside the app; more than one Kaggle job at a time.

## Not verified

- That Kaggle accepts the largest allowed upload.
- Failure status names (`ERROR`, `CANCEL_ACKNOWLEDGED`) as printed by CLI 2.2.5.
- Whether output survives a run stopped by the time cap.
- How quota is charged in general (one observation below).
- Failure paths, restart recovery, deleting the notebook and exporting, against the real service.
- Kaggle's current terms for this use.

## Live acceptance result

Run by the user in the app on 2026-11-27 (times UTC). Same 10 prompts (`live-acceptance-prompts.json`), `qwen3.5:9b` digest `56671c2ab938`, Ollama 0.40.18, 1024 output tokens, 30 minute cap. Figures are from the app's job database, results files and logs.

| | Kaggle | This PC |
|---|---|---|
| Job | `gjob_27eb81fac000b6fd` | `gjob_d8608725c1ce7661` |
| State | COMPLETED, 10/10, none cut off | COMPLETED, 10/10, none cut off |
| Submitted or started | 06:39:35 | 07:27:48 |
| Finished | 06:48:15 | 07:42:01 |
| Total time | 8 min 40 s | 14 min 14 s |
| Time generating answers | 215 s | 839 s |
| Output tokens | 5455 | 5244 |
| Output tokens per second | 25.4 | 6.2 |
| GPU reported | 2 x Tesla T4 (15360 MiB each); only the first showed memory in use | none reported |

- Kaggle setup: install 74 s, server 12 s, model download 44 s, load 144 s. The first answer arrived 297 s into the script. The app saw the job running 36 s after submission.
- Quota: 26.85 h left before (read 06:39), 26.71 h after (read 07:45), about 8 minutes, close to the script's run time. Other use of the account in between was not ruled out.
- Approval: one native dialog, box ticked, 18 s, used once. The audit chain verifies (17 entries).
- The notebook metadata says private. The notebook `codesovereign-job-27eb81fa` had not been deleted when this was written.
- Failures: none.
- Speed: this batch finished 1.6 times faster on Kaggle in total, and generation was about 4 times faster. By these timings Kaggle only pays off above roughly 5 such prompts, more with a longer queue.

## Live acceptance procedure

1. Sign in: `kaggle auth login`. The saved access token lasted about 3 hours when observed.
2. Start the app from this branch and switch Hosted GPU on.
3. Choose `docs/hosted-gpu/live-acceptance-prompts.json` (10 made-up prompts), model `qwen3.5:9b`, 30 minutes.
4. **Prepare**, then **Approve and submit**, and read the dialog before approving.
5. After it completes, **Run on this PC** on the same job.
6. Record here: job id, GPU reported, timings, quota before and after, failures.

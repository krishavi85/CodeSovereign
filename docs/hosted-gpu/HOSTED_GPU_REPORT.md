# Hosted GPU: build report

Date: 2026-11-27. Branch `feat/hosted-gpu`, from `feat/android-a15` at `7ef0fb9`. Not merged, not pushed. Release stays BLOCKED.

**Live acceptance: NOT RUN.** No job has been uploaded to Kaggle from the application. The notebook runner has never run on Kaggle.

## What was built

A feature that is off by default (Settings > Advanced > Hosted GPU):

- pick a prompts file (a JSON list of texts), see every prompt, prepare a job;
- approve one upload in a native dialog, then the job is submitted through the Kaggle CLI;
- status checks, download, validation and display of results, restart recovery;
- run the same job on this PC through the local Ollama server;
- export, open on Kaggle, delete the Kaggle notebook (with its own confirmation).

Code: `electron/lib/hosted-gpu/`, `dist/hostedgpu/`, `dist/app.hostedgpu.js`. Changes to existing code: dialog wording for `gpu_` approvals, one extra export in `model-registry.js`, wiring in `main.js`, `preload.js`, `index.html`. No new dependency and no change to the Model Studio database.

## Test results (this PC, commit `ccf4e84`)

| Check | Result |
|---|---|
| Full suite | 8542 passed, 0 failed (baseline before the work: 8183, 0 failed) |
| Of which Hosted GPU | 359 |
| `npm run smoke` | exit 0, no renderer errors |
| `npm run acceptance` | 39/39 |
| Skipped | the refusal of a file link as a results file (this account cannot create links) |

All Hosted GPU tests use test doubles for the Kaggle CLI, the model server and the dialog. **They are not evidence that a GPU job works.**

Checked in the real application: the panel renders with the switch off and on, nothing is created while off at start-up, and **Check connection** read the real CLI (2.2.5, signed in, quota). That is a read-only call; nothing was uploaded.

The native upload and delete dialogs, the file pickers, a real local run and CI on this branch have **not** been exercised.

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

## Models

| Model | Digest | State |
|---|---|---|
| `qwen3.5:9b` | `56671c2ab938` | enabled; benchmarked on a Kaggle T4 by a throwaway script, not yet by this code |
| `qwen2.5-coder:7b` | `dae161e27b0e` | disabled: no live run, licence not recorded |
| `gpt-oss:20b` | `f38aa0c53da5` | disabled: no live run, may not fit on one T4, licence not recorded |

## Differences from the design

- The runner stops itself 2 minutes before the time cap so that partial results are saved.
- A copy made by **Run on this PC** has its own input hash (the upload names the job id); prompts and settings are identical.
- After an early end on Kaggle the app also tries to download results.

## Not supported

Dual-Brain, SovereignMind and SovereignClaw connections; automatic choice between local and Kaggle; embeddings, voice work, training; a second GPU; LM Studio as an executor; cancelling a submitted job; signing in from inside the app; more than one Kaggle job at a time.

## Not verified

- Installing the pinned Ollama archive (`v0.40.18`, `ollama-linux-amd64.tar.zst`, checksum from the release's `sha256sum.txt`) inside Kaggle's image, including `zstd`, the archive layout, disk space and root access.
- That Kaggle runs the uploaded script as expected and accepts its largest size.
- Status names other than `QUEUED` and `COMPLETE` as printed by CLI 2.2.5.
- Whether output survives a run stopped by the time cap.
- How quota is charged.
- Kaggle's current terms for this use.

## Live acceptance procedure

1. Sign in: `kaggle auth login`. The saved access token lasted about 3 hours when observed.
2. Start the app from this branch and switch Hosted GPU on.
3. Choose `docs/hosted-gpu/live-acceptance-prompts.json` (10 made-up prompts), model `qwen3.5:9b`, 30 minutes.
4. **Prepare**, then **Approve and submit**, and read the dialog before approving.
5. After it completes, **Run on this PC** on the same job.
6. Record here: job id, GPU reported, timings, quota before and after, failures.

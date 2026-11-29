# PR 3.1: training control-plane acceptance and authorization hardening

Branch `feat/modelstudio-pr3-1` (baseline `c2359bd`, kept intact on `feat/app-sovereign-agents`). Local only: nothing pushed or merged;
PR #17 and Windows security settings untouched. **No real training, no model weights, no network.** Production release gate: BLOCKED.

## Verdict: **CONDITIONAL PASS**

Every scenario the task listed passed in the **packaged** app, the fail-closed dialog behaviour is in place and tested, and the
approved-specification bindings are enforced at start. The condition: there is still **no recorded positive native approval with the new
evidence** (I cannot click the dialog, and nobody did during this run), and OS-level isolation / network enforcement remain
unestablished.

## 1. The approval that came back "granted" in PR 3: what I could and could not establish

Trace of an approval, as the code stood at `c2359bd`: page -> `approvalDecide({paramsHash, decision})` -> controller -> `approvals.decide`
-> `confirm()` supplied by `main.js` = `dialog.showMessageBox(win, {buttons:['Approve','Deny'], defaultId:1, cancelId:1}).response === 0`
-> `approvals` rows set `granted` with an expiry -> `jobCreate` re-hashes the request, finds the granted rows, **consumes** them
(single-use, bound to the job) -> queue -> worker start.

Code review result: a grant required exactly `response === 0`; there was **no** environment variable, flag, page field or fallback that
could approve; a missing `confirm` threw `NO_CONFIRMATION`; the default button is Deny, so a bare Enter denies. So the code did not
auto-approve. But the record was **insufficient**: it stored no source, no dialog identity, no times, no checkbox, and nothing stopped a
scripted click from approving instantly. That is the authorization-evidence gap, and it was real.

What actually happened in the earlier packaged run: the call stayed pending about 12 s (twice, ~12 s and ~21 s) and then returned granted
while my UI Automation had **not located the dialog and had sent no click**. Both facts are consistent with a person clicking Approve,
and with nothing else I could find, but I could not prove it then and **cannot prove it now** (the decision was not recorded with
evidence). I am not treating that run as verified human approval. In this branch's packaged run the same call, **left untouched**, was
**denied by timeout after 4007 ms** and recorded as such, which shows the packaged app has no implicit-approval path.

## 2. What changed (all fail-closed, all recorded)

* `native-confirm.js`: a grant needs **Approve + the "I have read these exact settings" checkbox + an answer slower than 600 ms**. Deny,
  Esc, the close button, a hidden/minimised/destroyed/missing window (dialog not even shown), a timeout (120 s default, an AbortSignal
  *and* a race so a dialog that ignores the abort still ends in denial), an exception, or a malformed result are all denials. The only
  knob is a **shorter** timeout (`CODESOVEREIGN_MS_DIALOG_TIMEOUT_MS`); nothing in the environment can approve.
* `approval_decisions` (migration 4, append-only): per decision the params hash, decision, **source** (`native_dialog`,
  `injected_confirm` = a test double, `user_denial`, `no_confirmation`), dialog id, outcome, shown/answered times, elapsed, button,
  checkbox, scopes, approval ids. The dialog text is never recorded. Also written to the hash-chained audit trail. `approvalList` returns them.
* One dialog per request at a time (`DIALOG_ALREADY_OPEN`).
* **Bound to what was approved**, enforced again at start (before any process exists): the parameter hash re-derived from the job's
  stored specification must equal the hash on every approval consumed for that job; the dataset must still verify and equal the bound
  manifest (`DATASET_CHANGED`); the output location must equal the approved one (`AUTHORIZATION_MISMATCH`). The specification (config,
  output location, adapter) is immutable in the database (trigger). A worker checkpoint outside the approved step range fails the job.
* **What executed is recorded**: per attempt `spec_hash` (hash of the exact specification sent to the worker) and `program_sha256`
  (the worker file launched), plus an "executing" log row (zero environment variables). A test re-derives the hash independently.
* `verifyOutputs` / `jobVerify`: re-checks registered checkpoints and the output folder after the fact (hash, size, header, unregistered files).

## 3. Defects found by this work (all fixed)

| Found by | Defect | Fix |
|---|---|---|
| stress test | Two worker **processes** could be alive at once (the next job started as soon as the previous job's state was final, while its worker was still exiting) | the next job starts only after the previous worker has exited (bounded wait if a launcher never reports an exit) |
| design review + race test | A lost submit race (same approvals or same output folder at the same instant) left a job stuck in `PREFLIGHT`, and `mkdir -p` let two jobs share a folder | approval consumption + non-recursive folder creation are one transaction; the loser ends `BLOCKED` |
| **packaged acceptance** | The worker's pid was never recorded in the packaged app (an Electron utility process has no pid until it has spawned), so process checks and recovery evidence were empty | pid read lazily and stored on `ready` |
| **packaged acceptance** | The Training Jobs list did not notice a job submitted while nothing was running (polling only ran when a live job was already listed) | poll every 3 s while idle, every 1 s while active |
| review | repeated `cancel` threw; a checkpoint outside the step range was accepted; no re-verification at start | idempotent cancel; range check; start-time authorization checks |
| test | one test assumed an ordering the process-level concurrency fix intentionally changed (failed in 4 of 7 runs, once while the machine was quiet) | test corrected (deterministic, not load related) |

## 4. Evidence

**Packaged app** (`scripts/modelstudio-acceptance/pr31-packaged.js`, unpacked build, throwaway profile; approvals for the non-dialog
scenarios were written into the throwaway registry by the harness, which is *not* an app feature; the dialog was never clicked). Last
run: **18 of 18 PASS** (log kept in the session notes):

| Scenario | Result |
|---|---|
| Training Jobs list refresh | the open screen went to "Completed" by itself |
| Cancellation during execution (UI Cancel button) | CANCELLED; worker process gone |
| Worker termination, recovery | killing the worker -> RECOVERABLE / WORKER_CRASH with evidence; resume = new linked attempt from the verified checkpoint; completes |
| Application kill + restart | DB still RUNNING, worker died with the app; after restart RECOVERABLE / APP_RESTART with recovery evidence; resume completes; all checkpoints verify |
| Checkpoint integrity | verifies; one flipped byte detected; restored verifies |
| Approval denial and expiry | denial recorded as `user_denial`, job BLOCKED_PERMISSION; expired approval refused |
| Unauthorized output destinations | traversal/absolute/odd labels rejected; existing folder BLOCKED_POLICY; approval for another label unusable; path field rejected; nothing created outside the store |
| Concurrent submissions | 5 simultaneous submissions all complete; never more than 1 active job and 1 live worker process; each wrote only in its own folder |
| Native dialog left untouched | denied by timeout (4007 ms), recorded; no job could start |

**Node tests**: `modelstudio-authz` (72 checks: dialog/evidence/binding/verification/concurrency cases incl. fake-dialog failure
modes, dataset swapped while queued, approval and budget tampered in the database, forged worker messages, 6 simultaneous submissions,
double submit, same-folder race, triple cancel, two restarts in one job). Whole Model Studio set (583 checks): 6 quiet and **4 under 16
busy-loop processes, all passed** after the test correction; before it, 4 of 7 runs failed on that one ordering assumption.
Full repository suite on the final tree: **6105 passed, 0 failed** (6032 at the PR 3 commit).

## 5. Reproduce

```bash
node test/run.js modelstudio                      # all Model Studio suites
npx electron-builder --dir --win --publish never -c.directories.output=<scratch dir>
node scripts/modelstudio-acceptance/pr31-packaged.js <scratch dir>/win-unpacked/CodeSovereign.exe node_modules/electron/dist/electron.exe out.json
```

To produce the one missing piece of evidence, run the app with Model Studio on, prepare a job, press **Approve** in the dialog **with the
checkbox ticked**, and read `window.desktop.modelStudio.approvalList()`: the newest `decisions` entry should show `source: native_dialog`,
`outcome: approved`, `response: 0`, `checkbox: 1` and the elapsed time.

## 6. Remaining limitations

* No recorded positive native approval with the new evidence (above). Dialog failure modes are proven with a fake dialog in Node and, for
  the timeout path only, in the packaged app.
* **No OS-level isolation; default-deny network still a rule, not an enforced boundary**: the worker runs as the signed-in user.
  The `spec_hash`/`program_sha256` record what was launched; they do not prevent a malicious program from doing more.
* The harness wrote approval rows directly into a throwaway registry for the non-dialog scenarios; anyone with file access to a real
  profile could do the same (application-level integrity, as documented in the threat model).
* Installer-based packaged runs were not repeated for 3.1 (unpacked build only); a true version-to-version upgrade is untested.
* One worker at a time; no pause support; wall-clock limits; `lora-bf16` remains declared-but-unavailable.
* Dialog hardening (checkbox, minimum delay) raises the bar for scripted approval but cannot stop a process with UI-automation rights
  from ticking the box and waiting 600 ms: that needs an OS boundary, not a dialog.

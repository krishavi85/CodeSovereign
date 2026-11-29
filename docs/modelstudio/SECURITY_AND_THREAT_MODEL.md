# Sovereign Model Studio: security boundary and threat model

**Scope of every control below: application level.** They run in the Electron main process as the signed-in Windows user. None of
them is operating-system isolation, a sandbox, a separate account or a VM, and none of them stops a local user (or malware running as
that user) from reading or rewriting the files. Where a control can be defeated by someone with that access, it says so.

## Assets

1. The user's source folders (read-only inputs; **never modified**).
2. Dataset files and manifests (integrity matters more than secrecy: a poisoned dataset poisons the model).
3. The registry database and audit trail (metadata + history).
4. Secrets that might be inside source folders (must not reach a dataset, a model or a log).
5. The user's other agents (SovereignMind, SovereignClaw, the coding agent): Model Studio must not enlarge their authority.

## Trust boundaries

```
 renderer (untrusted page)        --- IPC, sender-guarded, schema-validated --->   main process (controller)
   - shows data, sends plain,                                                         - owns flag, paths, registry, files
     schema-checked requests                                                          - resolves opaque ids to approved folders
   - never a path, executable, option                                                 - the ONLY writer of datasets/registry
 main process  ---(future PR 3)--->  training worker (default-deny network, no remote code)
 user folders  --- read-only walk --->  dataset factory (Node, in the main process)
```

* The renderer **cannot** name a path, an executable, an output location or a network target. Folders are chosen in a native
  dialog by the main process and referred to by an opaque `src_...` id. Requests with unknown properties are rejected, including
  `outputPath`, `executable`, `command`, `trust_remote_code` and a raw path in place of an id.
* Every channel is registered through the existing sender guard: a foreign page, a sub-frame, or a frameless sender is refused in
  the main process (tested for all 14 channels).
* Model Studio is **not an agent tool**: nothing in `agents/`, the coding agent, the MCP bridge or the command policy references it
  (tested by scanning those files). No agent gains any new authority; the feature adds no way to run a command.
* The flag is **off by default** (`modelStudioEnabled` in `desktop-state.json`, or the developer variable `CODESOVEREIGN_MODEL_STUDIO=1`).
  While off, no registry is created and nothing is written to disk.

## Threats and mitigations

Rows that describe dataset handling (T3-T9, T11) are implemented by the Dataset Factory (PR 2); the rest are implemented in PR 1.

| # | Threat | Mitigation | Evidence | Residual risk / limit |
|---|---|---|---|---|
| T1 | Compromised/malicious page asks main to read or write an arbitrary path | Opaque ids; path-free request schemas (`additionalProperties:false`); response check refuses any path-like field; error messages scrubbed of paths | `test/modelstudio-ipc.test.js` | A page that runs inside the app window can still call the allowed methods (e.g. start an import of an already-approved folder); the native dialog is the user's consent. |
| T2 | Another window/frame calls the channels | `ipc-guard` (top frame of `dist/index.html` only) | ipc test, 14 channels x 3 senders | Relies on Electron's `senderFrame`; no OS isolation. |
| T3 | Path traversal / symlink / junction escape from the approved source | Canonical real paths; links are never followed (listed as skipped); each file's real path re-checked to lie under the root; `..`, drive-letter, UNC and NUL names refused in every relative path we accept | dataset tests (symlink/junction, traversal) | A TOCTOU window between the check and the read is narrowed (the handle is opened first, then `fstat` + `realpath`) but not eliminated. File symlinks cannot be created without privilege on Windows, so that branch is tested only where the OS allows. |
| T4 | Secrets/credentials in source code end up in a dataset (and later in model weights) | Typed scanners + the builder-bridge `redact()` catch-all; secret-dense files and private keys are **rejected**, not patched; sensitive file names (`.env`, `*.pem`, `id_rsa`, ...) are never opened; rejected content is stored only as a hash | dataset tests scan every output file for the planted secrets | Heuristic: unknown secret formats, secrets split across lines and secrets in prose are missed. A redacted example is marked as such. |
| T5 | Personal data (email, phone, SSN-like, card numbers with Luhn, user-profile paths) | Redacted with typed markers; counted in `verification.redactions` | dataset tests | Names and free-text PII are **not** detected. |
| T6 | License contamination: training on code the user may not use | Provenance + license verdict is recorded before any file is read; unknown, ambiguous, copyleft and non-commercial licenses **block** the repository; a declared license that disagrees with the detected one blocks; "public" is not permission; only an explicit ownership attestation overrides (recorded and audited) | dataset tests | License detection is by distinctive text, not legal advice; a wrong or forged LICENSE file in the folder is believed. |
| T7 | Dataset poisoning / prompt injection in training data | Files with instruction-like markers ("ignore previous instructions", chat-template tokens ...) are rejected; exact and near-duplicate removal limits repeated payloads; the sealed set is separate | dataset tests | Subtle poisoning (a plausible but vulnerable code pattern) is **not** detectable here. |
| T8 | Train/test leakage inflating evaluation | Split by repository group, near-duplicate repositories merged into one group, exact duplicates removed, sealed evaluation collection stored apart and checked against training in **both** directions; `verify()` re-derives the invariants from the files | dataset tests | Near-duplicate detection is a MinHash estimate (threshold 0.80); content that is paraphrased rather than copied is not caught. |
| T9 | Tampering with a dataset after creation | Immutable manifest (self hash + per-file sha256 + content root), manifest hash also in the registry, files marked read-only, atomic publish, DB triggers forbid editing/deleting a dataset row; a job binds to the manifest hash and `resolveTrainingManifest()` re-verifies before binding | dataset tests (modified example, swapped manifest, deleted file) | Someone who can rewrite **both** the registry database and the dataset folder (any process of the same Windows user) can forge a consistent state. |
| T10 | Audit trail edited | Append-only table (triggers) + hash chain verified on demand | foundation tests | Same limit: a full database rewrite re-chains. |
| T11 | Resource exhaustion by a hostile folder | Caps: 20,000 files, 512 MiB read, 256 KiB per file, depth 25, 5,000 jsonl lines per file, one import at a time; the walk is async | dataset tests | An import still runs on the main process's event loop between awaits. |
| T12 | Supply chain: remote code, pickled weights | `requires_remote_code` is a CHECK constraint fixed at 0; weights format fixed to safetensors; no download code exists in this build | foundation tests | The PR 3 worker must keep these (design requirement). |
| T13 | Exfiltration: telemetry, network use | Network is default-deny (`policy.NETWORK`); PR 1/2 contain no network or process-spawning code (static test); telemetry is the local audit table only | ipc test | Design only for workers until PR 3 exists. |
| T14 | SQL injection | Every statement binds parameters; no string-built SQL with user data | foundation test | n/a |
| T15 | A job on a model the user never approved | Seeded base model is `unverified`, no revision; a job needs an approved, revision-pinned, license-verified model and records BLOCKED_MODEL otherwise | foundation tests | There is no approval UI yet. |
| T16 | Training in place on an active model | No in-place path exists: model versions are immutable rows (artifact hash frozen by trigger), jobs bind to a dataset manifest and a base model for life | foundation tests | Enforced in schema; the worker that would write artifacts does not exist yet. |

## What this build does not defend against

* A hostile local user or malware running as the same Windows user.
* Anything about training, evaluation or deployment: those do not exist in this build.
* Malicious *content* that is syntactically fine and plausible (see T7).
* Legal questions: the license check is a conservative filter, not legal advice.

## PR 3 additions (job control plane)

| # | Threat | Mitigation | Limit |
|---|---|---|---|
| T17 | A page starts a privileged operation without the user | Approvals per scope, bound to the exact parameter hash, single-use, 30-minute expiry, granted only after a native dialog built from stored parameters | The user can approve without reading |
| T18 | A page names a program, path, environment or output folder | Request schema has none of them; adapters map to fixed scripts; output folder is `outputs/<label>` chosen by main; existing folders refused | none known |
| T19 | A worker lies about its output | Supervisor re-reads, re-hashes, parses the safetensors header, checks sizes and the disk budget; unknown files fail the job | A hostile worker can still write unregistered bytes before it is stopped |
| T20 | A worker hangs, crashes or runs away | Heartbeat, start and wall-clock limits, grace-then-kill, crash evidence, bounded retries (3), resume from verified checkpoints | Wall-clock only |
| T21 | Application crash mid-job | Recovery on start: evidence row, RECOVERABLE, no trust in stored pids | Mock exits when its parent dies; a real worker needs the same property verified |
| T22 | Agents gain training authority | No reference from SovereignMind/SovereignClaw/coding agent (tested); approvals are not inherited from their queues | Future agent-to-Studio requests need their own authenticated interface (not built) |
| T23 | Overstating isolation | Documented as application-level supervision; no OS boundary established | A real worker needs one first |

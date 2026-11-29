# Sovereign Model Studio: PR 1 / PR 2 acceptance report

Baseline: commits `1ae7d69` (PR 1) and `ca389f5` (PR 2); this report and the two test changes below are a third local commit. Nothing
pushed or merged; release restrictions unchanged (production release gate BLOCKED). Controls are application-level, not OS isolation.

Verdict scale: **PASS** = demonstrated or tested with evidence; **CONDITIONAL PASS** = works, with a stated limit or an unexercised branch;
**BLOCKED** = must be fixed before PR 3. **No finding is BLOCKED.**

| # | Area | Verdict | Evidence |
|---|---|---|---|
| 1 | `node:sqlite` in the packaged app | **PASS** | An unpacked packaged build (`electron-builder --dir`, unsigned, output in a scratch folder, no installer made or run) was launched twice on one throwaway profile. First launch: flag off, rail unchanged; the Settings switch created the registry (version 2), audit chain ok. Second launch (restart): flag persisted, registry reopened at version 2 with no re-migration, audit chain ok, capability = `BLOCKED_RESOURCE`, base model `unverified`. The asar holds all 29 Model Studio files plus `dist/vendor/acorn.js`, `builder-bridge.js`, `builder-plan.js` (the dependencies the dataset code loads). |
| 2 | Installer lifecycle (install / upgrade / uninstall) | **PASS (upgrade = same version over itself)** | After your go-ahead, `npm run dist:win` built the NSIS installer (unsigned, in the gitignored `release/`). Silent per-user install into a throwaway folder: ok, uninstaller present, one HKCU uninstall entry. Launch 1 on a throwaway profile: flag off, Settings switch created the registry (v2). Reinstall over the existing install (an upgrade in place; no earlier build exists to upgrade from, so a real version upgrade was not tested): ok. Launch 2 on the same profile: flag and registry survived, audit chain ok. Silent uninstall: app removed, HKCU entry removed, profile data kept. No pre-existing CodeSovereign install was present and the real %APPDATA% profile was not used. |
| 3 | Feature flag | **PASS** | Off by default; off = no nav entry, no screen, no files, channels refuse; on = nav + screen; persists across restart (packaged). One Settings card is visible while off (disclosed). |
| 4 | Native folder picker + real-window import | **CONDITIONAL PASS (not exercised)** | I tried to drive the real dialog with Windows UI Automation against the packaged app; the automation never located the dialog and the call stayed pending, so nothing was proven. The same code path was run with the picker replaced by an injected path inside Electron main (PR 2 report) and over the bridge in the real app (rejects paths as ids). Needs a manual click-through. |
| 5 | Provenance and license gate | **PASS** | Tests: none / GPL / proprietary / "public" claim / declared mismatch blocked; ownership needs attestation (audited); eval-only scope; blocked repository never opened (spy on `fs.openSync`). Limit: phrase-based detection, forged LICENSE files are believed. |
| 6 | Secret / PII detection | **CONDITIONAL PASS** | Planted AWS/GitHub/JWT/password/email/phone/card/user-path/private-key all absent from every output byte (including the SQLite file). **Advisory, not a guarantee**: unknown formats, split secrets and free-text PII are missed; some harmless long strings are redacted. |
| 7 | Symlink / junction / traversal | **PASS (one branch unexercised)** | Directory junctions skipped and not followed; folder swapped to a junction after approval is refused; artifact store refuses `..`, absolute paths and links out of its root. File symlinks need a privilege this machine lacks: not exercised. |
| 8 | Splits, dedup, contamination, reproducibility | **PASS** | Whole-repository groups, near-duplicate repositories share a split (25 seeds), exact copies across repos removed, sealed set cross-checked both ways and unbindable, same folder + seed = same dataset id and labels on a second store, 10/10 repeat runs on random temp paths. Limits: MinHash estimate, 3 chars/token estimate, modification-time chronology, one-repository datasets have no real hold-out. |
| 9 | Manifest integrity / tamper detection | **PASS** | Edited example, forged file + forged manifest (caught by the registry copy), deleted file, planted file, changed split/role, corrupt manifest, traversal name; jobs refuse a tampered dataset. Limit: whoever can rewrite both registry DB and folder can forge consistency. |
| 10 | Untrusted dataset content cannot execute or change permissions | **PASS** | New runtime test: a hostile folder (script that would write a marker, `postinstall`, git hook, git `fsmonitor`/`sshCommand`, workflow, Makefile, `setup.py`, file names with `;`, `$()`, backticks, `&&`) was imported with every `child_process` entry point replaced by a throwing spy: zero process creations, no marker, flag and schema unchanged, hook/config/build files not read as examples. Static test: no Model Studio file spawns or opens a socket. |
| 11 | Resource feasibility | **PASS** | Measured in Electron on this machine: Ryzen 7 5700U, 31.3 GB, integrated Radeon -> not capable of 9B bf16 LoRA; CPU request refused with remediation. Dataset preparation and local inference remain available. |
| 12 | `agents-m315-race` intermittent failure | **PASS (cause found; test fixed)** | Reproduced 2 of 12 runs under CPU load. Instrumented evidence: every "missing" file was in `projx` (the real folder, left renamed by the killed attacker process with a fresh empty `proj` beside it), none outside the workspace; the neighbouring assertion "not one write put content outside" held in both failing runs. So the implementation was not at fault; the test's after-the-fact check looked only in `proj`. The check now accepts `proj` or `projx`; 3/3 clean afterwards. Not re-stressed after the fix beyond that. |
| 13 | Full regression suite | **PASS** | `node test/run.js` on the final tree: **5893 passed, 0 failed** (5888 before + 5 new no-exec checks). |

## Heuristic limitations (all documented in DATASET_FACTORY.md)

Secret/PII patterns, license phrases, near-duplicate MinHash estimate, estimated tokens, injection-marker list, uncalibrated quality score,
JSON/JavaScript-only syntax checks, file-modification-time chronology. Treat all as advisory filters.

## Before PR 3 (conditions, none blocking the foundation)

1. A human click-through of the real folder dialog and import (item 4).
2. (Done) installer lifecycle, see item 2; a true version-to-version upgrade needs a second build.
3. PR 3 must add explicit user approvals for model download, training-data access, resource budget, subprocess execution and output
   destination before any worker exists; a worker must keep default-deny network, safetensors only and no remote code (already enforced in the schema).
4. Architecture direction recorded: Model Studio stays independent of SovereignMind/SovereignClaw at the security boundary; agents may later
   *request* dataset preparation, jobs and evaluations only through controlled application interfaces that carry the same approvals
   (the registry already records per-agent adapters and deployments). Nothing of that exists yet and no agent can reach Model Studio today (tested).

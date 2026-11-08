# M3.9 final installation safety review (before any elevated run)

Subject: `scripts/m39-broker-account-setup.ps1` and `scripts/m39-lib.ps1` at the commit that adds this file. Reviewed on 2026-11-06. **Windows was not modified, the account was not created, Provision mode was not executed** (only the dry run, pure-function tests and static checks ran).

## Recommendation

| Way of running it | Recommendation |
|---|---|
| `-Mode Provision -Unattended`, or running it without watching each step | **BLOCKED** |
| `-Mode Provision` as written (it asks before **every** step), from an elevated PowerShell you opened, stopping at the first surprise, with the Remove command ready | **PASS, conditional** (conditions below) |

Why not an unconditional PASS: three behaviours can only be observed on a real elevated run and were never executed: `secedit /configure` applying a partial rights list, Task Scheduler honouring the task permission string (and whether it lets you *end* the task), and rollback or removal of real changes. The script now contains a check after the one riskiest step, a rollback, and refusal to touch anything pre-existing, and the logic that decides those was tested; the interaction with Windows was not.

Conditions for the supervised run:
1. Do not use `-Unattended` the first time. Read each step before answering `y`; answer `N` to stop. Stopping or failing triggers the rollback of completed steps.
2. Keep an independent copy of your logon rights before step 6 (`secedit /export /cfg C:\Users\<you>\secpol-mine.inf /areas USER_RIGHTS` in the same elevated window). The script also saves one, but yours is outside its control.
3. Have the removal command ready: `-Mode Remove -Consent "I approve removing the CodeSovereignBroker account"`.
4. Do not run it with other Windows security tooling changing policy at the same time.

## Review items

**1. Every operation reviewed.** All 8 provisioning steps and 5 removal steps were read line by line; the full dry run was captured (section "Dry-run output"). The table below lists every administrator-level change.

**2. How existing logon rights are preserved.** Step 6 exports the current rights, parses every entry (SIDs and names such as `Guest`), builds an INF that contains **only** the four rights `SeBatchLogonRight`, `SeDenyInteractiveLogonRight`, `SeDenyRemoteInteractiveLogonRight`, `SeDenyNetworkLogonRight`, each = existing entries + this account's SID, applies it with `/areas USER_RIGHTS`, then re-exports and compares with the saved export. Any difference other than "this SID added to those four rights" restores the exact previous lists (all rights) and fails the step (which triggers the rollback). Tested in real PowerShell on a realistic export: existing entries including `Guest` kept; exactly four rights written; removal restores the original lists; the comparison accepts the clean change and flags a changed entry elsewhere, this account added to another right, or a missing addition. **Not tested:** whether `secedit /configure` on this machine leaves unlisted rights untouched (documentation says so; the post-check would catch otherwise).

**3. Scheduled task permissions and account restrictions.** Account: standard local user in Users only (never Administrators or Remote Desktop users), cannot change its password, no interactive, remote or network logon (deny rights), "log on as a batch job" granted, outbound traffic blocked by a rule keyed to its SID. Tasks: run as that account with a stored credential that Windows holds (the script never writes it down), `RunLevel Limited`, no trigger, fixed command line, 8-hour limit; security descriptor gives SYSTEM and Administrators full access and you read and execute. `MultipleInstances IgnoreNew` could make a restart a no-op after a hang; the launcher now ends the old instance first. **Unverified:** that the task actually starts under the batch right alone, and that "execute" lets you end it (cancellation of an uninterruptible write depends on it; otherwise that write simply completes or the 8-hour limit ends it). Residual: the optional probe task runs an **unrestricted** Node as the broker account with a fixed, administrator-owned script; remove it after the acceptance run with `-Mode RemoveProbe`.

**4. Installation failure handling.** Each provisioning step carries an undo; a thrown error runs the undos of completed steps in reverse and exits non-zero. Undos remove only what this run created (flags), never pre-existing items. Rollback of real changes is **untested** (the dry-run and unit tests cannot create the account).

**5. Removal restores only this installation's changes.** It unregisters the two tasks, deletes the firewall rule by its unique name, removes this account's SID from the four lists (verified against the other entries), deletes the account, the install folder (and its parent only if empty and named for CodeSovereign) and each sentinel folder only if it holds nothing but `secret.txt`. The control folder `C:\CodeSovereignBroker` is intentionally left for you to inspect. It never edits any other ACL or right. **Untested** on a real installation.

**6. Can it weaken permissions on your existing projects?** No code path touches them: all five `icacls` calls target folders the script creates in the same run (static test); provisioning refuses to start if any of those folders, the account or the task already exists; the path guard refuses `C:\RecoveredProjects` and everything under it, drive roots, system and profile folders, network and relative paths; a name filter requires "CodeSovereign". The only ACL changes are on new, inheritance-removed folders; nothing on `C:\` or any project is edited. The firewall rule and rights affect only the new account. (The finding that every local account can already modify `C:\RecoveredProjects` is separate and unchanged.)

**7. Dry run.** Captured below; it changes nothing (state before and after: no account, folders, task or rule).

**8. Every administrator-level modification the script makes** (Provision):

| # | Object | Change | Undo |
|---|---|---|---|
| 1 | `C:\ProgramData\CodeSovereign\broker-setup` | create folder, ACL: SYSTEM and Administrators only; change log and rights exports (no credentials) | removed contents only if this run created it |
| 2 | Local account `CodeSovereignBroker` | create standard user; member of Users only; password never expires, cannot be changed; password held in memory, given to Task Scheduler, discarded | `Remove-LocalUser` |
| 3 | `C:\CodeSovereignBroker` (+ `workspace`, `spool`) | create; inheritance removed; SYSTEM/Administrators full; workspace: broker modify, you read+execute; spool: broker and you modify | folder deleted if created by this run |
| 4 | `C:\Program Files\CodeSovereign\broker` | create; copy 6 broker files; write `broker.config.json`; ACL: SYSTEM/Administrators full, Users read+execute | folder deleted if created by this run |
| 5 | Windows Firewall | add outbound block rule `CodeSovereignBroker-block-outbound` for the account's SID | removed by name |
| 6 | Local security policy (user rights) | add the account's SID to `SeBatchLogonRight`, `SeDenyInteractiveLogonRight`, `SeDenyRemoteInteractiveLogonRight`, `SeDenyNetworkLogonRight`; verified; exact restore on any other change | SID removed, verified |
| 7 | Task Scheduler | register task `CodeSovereignBroker` (runs as the account, stored credential, on demand), set its security descriptor | unregistered |
| 8 | `C:\CodeSovereignSentinel-default`, `%USERPROFILE%\.codesovereign-sentinel`, task `CodeSovereignBrokerProbe`, `os-probe.config.json`, `manifest.sha256` | two sentinel folders each with `secret.txt`; probe task (unrestricted, fixed command); config and manifest | tasks unregistered, folders deleted if created by this run |

Not modified: the registry directly, services, other accounts or groups, any existing folder's ACL, the Windows sandbox branch or its account, UAC or firewall profiles. Side effects Windows creates itself: a profile folder `C:\Users\CodeSovereignBroker` the first time the task runs; removing the account deletes it.

## Changes made to the script because of this review

- Pure helpers moved to `m39-lib.ps1` and unit-tested; post-change verification of the rights with automatic exact restore.
- Transactional provisioning: per-step undo, reverse-order rollback, `exit 1`.
- Per-step confirmation (`-Unattended` opt-out).
- Refusal to start when any target folder, the account or the task already exists; path guard (CodeSovereign-named, never `C:\RecoveredProjects`, roots or system folders); account-name validation, applied even in a dry run.
- Firewall rule created and removed by unique name; `Add-LocalGroupMember` tolerates "already a member"; removal works when the account or state is already gone; `-Mode RemoveProbe` added.
- Task launcher ends an older instance before starting.

## Tests run for this review

`test/agents-mind-m39-safety.test.js` (12 checks): five static properties of the script, helper purity, rights merge/compare on a realistic export, path guard, refusal of unsafe paths and wrong consent phrases, dry run output. All pass. None changed Windows; none supplies the real consent phrase.

## Dry-run output (complete, `Mode: DryRun`, not elevated)

See the captured text in `docs/evidence/agents/m39-setup-dry-run.txt`.

## What remains unverified until a supervised run

`secedit /configure` partial lists; task start under the batch right and the user's execute-only permission (stop right); real rollback and removal; whether the stored-credential task starts when the account has no profile; the tasklist owner format used by the identity check.

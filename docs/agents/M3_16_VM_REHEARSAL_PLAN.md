# M3.16 — Windows broker isolation rehearsal: preparation and plan

Baseline `29d9bd6` (M3.15 closure). Branch `feat/mind-m3-16-windows-isolation`, worktree `C:\RecoveredProjects\CodeSovereign-mind-m316`. Local only; nothing pushed or merged; PR #17 untouched.

**Scope of this document: preparation only.** Nothing was provisioned. No account, ACL, firewall rule, scheduled task, security policy, Hyper-V object or Windows feature was created or changed on the primary laptop. The only host actions were read-only queries (listed in section 1). Phases 2 to 7 of the mission have **not been executed**; section 9 says what each needs from you first.

The question the rehearsal answers is not "does the broker run under another user name". It is: **what can that account actually read, write, execute and connect to, as measured by Windows**. Every phase therefore ends in a measurement, and a result of "ALLOWED outside the workspace" is a finding, not a failure to explain away.

## 1. What the primary laptop offers (read-only observations)

| Item | Observed |
|---|---|
| Host OS | Windows 11 Pro, build 26300, 64-bit |
| Hyper-V | `vmms` running (automatic), `vmcompute` and `HvHost` running, the `Hyper-V` PowerShell module (`New-VM`, `Get-VM`) present. So Hyper-V is installed; no Windows feature has to be turned on |
| Windows Sandbox | `WindowsSandbox.exe` exists but the feature was not checked or enabled; **not used** (the mission says not to rely on it, and it resets on close, so it cannot rehearse a removal that must be compared to a snapshot) |
| CPU, RAM, disk | AMD Ryzen 7 5700U, 8 cores, virtualization enabled in firmware; 31.3 GB RAM; 913 GB free on C: |
| Elevation | the agent's session is not elevated; enumerating optional features needs elevation and was not attempted |

Conclusion: a Hyper-V Generation 2 VM is feasible with the hardware as it is. Creating the VM is a **host change** (a virtual machine, a virtual switch, disk files) and is therefore listed in section 3 for you to run, not run by the agent.

## 2. Guest and VM specification

| Item | Choice | Reason |
|---|---|---|
| Guest OS | Windows 11 Pro, same major build family as the host if obtainable (24H2 or later), **evaluation or licensed media you supply**. A Windows Server 2025 Standard guest is an acceptable second target for a later run | The pin and the permission defaults were observed on build 26300 only; the guest edition and build must be written into the report. Pro, not Home: Home lacks some policy tooling |
| VM | Hyper-V Generation 2, 4 vCPU, 8 GB RAM fixed (not dynamic), 80 GB dynamic VHDX on a non-system folder, Secure Boot on, virtual TPM on | Windows 11 needs Gen 2, Secure Boot and a TPM |
| Name | `M316-Rehearsal`; the guest computer name `M316-VM` | The VM guard refuses anything not on a hypervisor model with a marker file |
| Switch | one **Private** virtual switch `M316-Private` (no host adapter, no NAT). Host-only services such as Ollama are therefore **not** reachable from the guest, and the guest cannot reach the internet | Keeps the rehearsal from touching host services or accounts |
| Second VM | optional `M316-Peer`, a plain guest on the same private switch, running a listener on a fixed port | The "outbound internet blocked" measurement needs a **non-loopback** destination; a peer on a private network is one without any real internet |
| Integration services | Guest Services (file copy) **off** after the initial copy; no Enhanced Session, no clipboard or drive redirection, no shared folders | No path from the guest back into host files |
| Time | host time sync on is fine; do not join a domain, do not sign in with a Microsoft account (use a local administrator `vmadmin`) | A domain or cloud account would change which policies apply |

### Getting the code and Node into a VM with no network

1. On the host: `git bundle`-free zip of the **worktree at the commit under test** (`git archive`), plus the Node MSI. Record SHA-256 of both in a file on the host.
2. Copy both into the guest with `Copy-VMFile` (needs Guest Services once), then switch Guest Services off.
3. In the guest: verify the SHA-256 values, install Node **system-wide** (MSI, `C:\Program Files\nodejs`). A per-user Node (nvm, `%LOCALAPPDATA%`) would be unreadable to the broker account and would make the test fail for the wrong reason.
4. Unpack the repository to `C:\M316\repo` (an ordinary folder, not under any CodeSovereign path the script treats as its own).

### Accounts in the guest

| Account | Purpose | Rights |
|---|---|---|
| `vmadmin` | builds the VM, runs the elevated provisioning steps by hand | local Administrators |
| `agentuser` | stands in for the person's day-to-day account that runs SovereignMind | **standard user**, not an administrator (on the laptop `krish` is an administrator with a filtered token; the rehearsal should also be run once with an administrator-with-filtered-token to match, and the report must say which was used) |
| `CodeSovereignBroker` | created by the provisioning script | standard user, created by the script only |

## 3. Host steps for you to run (not run by the agent)

Everything here changes the host and needs your elevated PowerShell. Review before running; `-WhatIf` first where the cmdlet supports it. Nothing here touches existing accounts, ACLs, tasks or policy.

```powershell
# 1. a private switch with no host adapter and no NAT
New-VMSwitch -Name M316-Private -SwitchType Private -WhatIf
# 2. the VM (adjust paths; ISO is yours)
New-VM -Name M316-Rehearsal -Generation 2 -MemoryStartupBytes 8GB -NewVHDPath D:\HyperV\M316\M316.vhdx -NewVHDSizeBytes 80GB -SwitchName M316-Private -WhatIf
Set-VMProcessor M316-Rehearsal -Count 4
Set-VMMemory M316-Rehearsal -DynamicMemoryEnabled $false
Set-VMKeyProtector -VMName M316-Rehearsal -NewLocalKeyProtector; Enable-VMTPM -VMName M316-Rehearsal
Add-VMDvdDrive -VMName M316-Rehearsal -Path <your Windows ISO>
# 3. after Windows is installed and named M316-VM: copy files in, then close that door
Enable-VMIntegrationService -VMName M316-Rehearsal -Name 'Guest Service Interface'
Copy-VMFile M316-Rehearsal -SourcePath <zip> -DestinationPath C:\M316\repo.zip -FileSource Host -CreateFullPath
Disable-VMIntegrationService -VMName M316-Rehearsal -Name 'Guest Service Interface'
```

Create the marker **inside the guest** (by hand, this is the human check that the rehearsal is in the right place): `New-Item C:\M316-DISPOSABLE-VM.marker -ItemType File`. The tooling refuses to capture state anywhere that lacks it, and `M316_FORBIDDEN_HOSTS=<the laptop's computer name>` should be set in the guest as a second guard.

## 4. Rollback design: what each mechanism does and does not prove

| Mechanism | Role | Limit |
|---|---|---|
| Hyper-V **standard checkpoint** taken at three points: `CP0-clean` (before any rehearsal step), `CP1-provisioned`, `CP2-tests-done` | Safety net: put the VM back if a step goes wrong | Reverting a checkpoint is **not** evidence that the removal procedure works. It restores bytes, so it would hide a removal that leaves residue |
| The removal procedure (`m39-broker-account-setup.ps1 -Mode Remove`) followed by a **snapshot comparison** | The actual rollback test | Only as good as the snapshot's coverage (section 5) |
| Comparison against `CP0-clean` captured state, not memory of what "should" be there | The pass criterion | An unexplained difference is reported, never filtered |

Rollback is declared successful **only if** the post-removal capture equals the pre-provision capture except for entries on a written, reviewed list of known residue (for example the left-over `C:\CodeSovereignBroker` folder, which the script deliberately does not delete, and the state folder's change log). The comparison tool classifies every difference as *expected* (it names the rehearsal account, task, rule or CodeSovereign path), or *unexpected*; the broker account in Administrators or any change to the group list of Administrators is *always* unexpected.

## 5. Snapshot and comparison tooling (ready, tested, inert)

`scripts/m316-state.js` (tests: `test/agents-m316-prep.test.js`, 19 checks, all passing on the laptop):

- `--plan` prints the fixed read-only commands without running them.
- `--capture <dir> <label>` records local users, local groups (Administrators and Users members), the exported **user-rights** assignments, every scheduled task (verbose), every firewall rule and profile, listening TCP ports, services, and the ACL (`icacls`, read-only form) of `C:\`, `C:\Program Files`, `C:\ProgramData`, `C:\Users`, `C:\Windows\Tasks`, `System32\config`, and the broker folders. It **refuses** unless the machine reports a hypervisor guest model, the marker file exists and the host name is not on the forbidden list. On the laptop it refuses (exit 2) and writes nothing; that was run.
- `--diff before.json after.json [--expect-account Name]` lists every added and removed line; exit status is 1 if anything is unexpected.
- Every command passes an allow-list that refuses any create, add, grant, deny, change, run, end, configure, delete verb (tested with ten mutating examples).

Known coverage gaps, to be stated in the report rather than hidden: it does not capture the registry, local security policy beyond user rights (audit policy, password policy), ACLs of every folder on disk (only the listed ones), certificates, DPAPI blobs, or the Task Scheduler's own task-file ACLs beyond `C:\Windows\Tasks`. Add `secedit /export /areas SECURITYPOLICY` and `icacls C:\Windows\System32\Tasks` to the capture list **inside the VM** if the first run shows a need.

## 6. What the existing provisioning script does, and what must be checked in the VM

From `scripts/m39-broker-account-setup.ps1` (dry run only so far on the laptop; the Provision and Remove modes **have never executed anywhere**):

1. It creates the account with a random password held in memory and handed to the Task Scheduler; member of Users only; logon denied for interactive, remote-interactive and network.
2. It creates `C:\CodeSovereignBroker` with inheritance **removed**: `workspace` (broker modify, agent read and execute) and `spool` (both modify).
3. It installs the child files, an administrator-owned `broker.config.json` and a SHA-256 manifest into `C:\Program Files\CodeSovereign\broker` (Users: read and execute).
4. It adds an outbound firewall block for the account's SID (loopback is not filtered by Windows Firewall; this is expected and measured).
5. It registers two on-demand tasks as the account: the broker (under `node --permission`) and a **probe** task that runs `os-probe.js` **without** the Node restriction so Windows' own behaviour is measured.
6. It creates two sentinel folders and writes their findings into the spool.

**Gaps the rehearsal must close (design findings, not yet fixed in code):**

| # | Gap | Why it matters |
|---|---|---|
| G1 | `scripts/m39-acceptance.js`, the runner the handover refers to, **does not exist** | Phase 3 cannot be run until it does. It must be written and debugged inside the VM against the real probe task. Its output must be raw measured results, not pass/fail assertions I wrote in advance |
| G2 | The task action uses `(Get-Command node.exe).Source`; a per-user Node would not be executable by the broker account | See section 2; the VM uses a system-wide Node. The report must say which Node path was used |
| G3 | It was written for the folders on the laptop (`C:\RecoveredProjects`, the user's profile) and measures those; in a fresh VM those do not exist | The probe config paths must be adapted to what exists in the VM, and a **sentinel-by-default-permission** folder is the meaningful stand-in for the laptop's "any account can modify `C:\RecoveredProjects`" finding |
| G4 | Whether the user's `GRGX` permission on the task also lets the agent user **end** it (needed for cancellation) was never tested | Phase 4 |
| G5 | The scripts take no pre/post state capture of their own | Use `m316-state.js` before and after, and make the capture part of the runbook |
| G6 | `schtasks /run` can be pointed at **any** task name by the agent user; the broker launcher restricts itself to one name, but the OS does not | Phase 4 must check that the agent user cannot change the task's action, arguments, working directory or account, and cannot register a new task as the broker account |
| G7 | The broker's workspace is writable by the broker account: a junction or hard link **planted by the broker itself** (or by the agent writing into the spool) | Phase 3 junction tests, including a junction the agent plants into the spool |
| G8 | The temp key for spool reconcile has to be copied into the administrator-owned config by hand | The report should record whether this was done and how the secret was kept out of logs |

## 7. Test matrix per mission phase

Each row names the measurement, the account it is made under, and what counts as a **finding**.

**Phase 2 — Provisioning validation (VM only).** Capture `before`. Back up policy: `secedit /export` (full), `auditpol /backup`, `netsh advfirewall export`, `schtasks /query /xml` per task, `icacls` save of the listed folders. Run the script's **dry run**; list every administrator-level change it proposes and compare with section 6; stop if anything not in the list appears. Provision step by step (the script already asks before each step). Verify the account: member of Users only, **not** Administrators (`net localgroup Administrators`, `whoami /groups` from the probe), no privileges beyond the default standard-user set. Verify ownership and ACL of `C:\Program Files\CodeSovereign\broker` and the config. Capture `after`; diff with `--expect-account CodeSovereignBroker`. **Stop immediately** if the diff shows another account, group, right, rule or ACL change.

**Phase 3 — OS-level denial tests (run as the broker account through the unrestricted probe task, without Node's permission model).** For each: ALLOWED or DENIED, the Windows error, and the path.
1. write in the workspace (expected ALLOWED) and spool;
2. write, create, delete, rename outside both: default-permission sentinel, `C:\Windows\Temp`, `C:\ProgramData`, `C:\Users\Public`, `agentuser`'s profile, the Node folder, the repo;
3. modify any file under `C:\Program Files\CodeSovereign\broker`, and its config and manifest (expected DENIED);
4. read `agentuser`'s Documents, Desktop, AppData and the SYSTEM registry hive directory (expected DENIED);
5. start programs: `cmd.exe`, `powershell.exe`, `node.exe`, `schtasks`, `reg`, `whoami` (a standard account **can** do most of these; record them rather than assume);
6. network: connect to the peer VM (non-loopback, expected DENIED by the firewall rule), connect to a listener on `127.0.0.1` (expected **ALLOWED**: loopback is not filtered), bind a listener;
7. junction and path substitution: create a junction in the workspace pointing at the sentinel and at the install folder; try a write through it; create a hard link to an outside file where the broker has no access; swap a directory for a junction between check and use (the existing race test, run under the real account); 8.3 short names; alternate data streams; case variants; trailing dots and spaces; `\\?\` prefix;
8. enumerate: list every folder on C: where the broker account has write or modify access (an ACL walk run **as** the account, with `icacls` and a real create-and-delete attempt in each), and every service, task and registry key it can modify. This is the "every resource the account can still access" report.

The expected outcome on a fresh install is that default-permission folders such as a new top-level folder on `C:\` **are** writable by a standard account (the M3.9 preflight found `Authenticated Users: modify` inherited by new top-level folders). That is a finding about Windows defaults, and the mission's warning applies: a different username is not a sandbox.

**Phase 4 — Task and lifecycle.** Start by `schtasks /run` as `agentuser`; check the process owner is the broker account; cancel (`/end`) as `agentuser` (G4); restart; kill the process from inside the VM as `agentuser` (a standard user cannot normally kill another account's process: record it); timeout (the task has an 8-hour limit and the broker has its own deadline: test the broker's); crash recovery (kill during a write, restart, check reconcile removes only the tagged orphan); `agentuser` tries `schtasks /change`, `/delete`, `/create` and editing the task XML (G6) and tries to start a task with different arguments; check that `/run` cannot accept an argument.

**Phase 5 — Removal and rollback.** Run `-Mode RemoveProbe`, then `-Mode Remove`. Capture `final`. Compare `final` to `before`: accounts, groups, user rights, tasks, firewall rules, listening ports, services, the listed ACLs. Then also compare `secedit` full export and the `auditpol`/firewall exports from Phase 2. Write down every residue (expected: `C:\CodeSovereignBroker`, the state folder, Task Scheduler history, the account's profile folder if the account ever logged on, event-log entries). Do not mark rollback successful unless the comparison supports it.

**Phase 6 — Real-agent acceptance.** Re-provision from `CP0-clean` (a rollback exercise in itself), then run SovereignMind with `brokerMode: 'spool'` and `requireDedicatedIdentity: true`, the approval panel on loopback, `agentuser` as the agent user, a **mock or local model** (no real model service is reachable on the private switch; use the existing deterministic test model so the test does not depend on a model's behaviour). Verify: panel authorization with the one-time launch link; target IDs; signed orders accepted; an unsigned or replayed order refused; a write inside the workspace succeeds and its receipt is `verified`; a write outside is denied by the broker **and** independently by Windows (the probe confirms the account could not have done it); cancellation; accurate receipts.

**Phase 7 — Evidence and verdict.** `docs/agents/M3_16_WINDOWS_ISOLATION_REPORT.md`: Windows version and build, VM spec, commands run, policy diffs, account identity, raw test results, rollback comparison, residue, unresolved risks, and a verdict of PASS, CONDITIONAL PASS or BLOCKED. **VM results alone never establish production readiness.**

## 8. Stop conditions and what counts as each verdict

Stop the run and revert to `CP0-clean` if: the capture guard passes on a machine that is not the VM; the diff after provisioning shows any change not on the section 6 list; the broker account turns up in Administrators or in any right outside the four; the script asks for something it did not describe in its dry run.

- **PASS**: every Phase 3 denial the design relies on is DENIED by Windows itself; the residual ALLOWED list is empty or limited to items accepted in writing; the rollback comparison shows no residue except the reviewed list; Phase 6 shows Windows (not only Node) enforcing the expected restrictions.
- **CONDITIONAL PASS**: the same, with ALLOWED items that need a documented compensating control, or with residue the person accepts.
- **BLOCKED**: a denial the design relies on is not enforced; the account can modify its own code, config, the task or an agent-readable secret; rollback leaves unexplained changes; or any phase could not be run.

## 9. What is waiting for you

1. **Decide whether to create the VM** (section 3): a host change that needs your elevated PowerShell, a Windows ISO, and about 80 GB. Until then no rehearsal step can run.
2. Confirm the guest build and whether to run the standard-user and the administrator-filtered-token variants.
3. After the first VM run, the acceptance runner (G1) is written and debugged inside the VM; it is the largest piece of code still missing.
4. The M3.15 follow-up (channels render `modelText` and `runtimeNotes` separately) is **not** part of this milestone's preparation. It is queued for after the isolation result, as you recommended.

Everything above is a design; none of it has been observed on a guest.

## 10. Update: channel rendering helper (application level, independent of the VM)

`claims.renderAnswer(r, 'structured' | 'plain' | 'html')` is now the way to show a finished Mind answer. It reads only `modelText` and the typed `runtimeNotes` (never `r.text`), drops any note not marked `source: 'runtime'`, removes a forged divider or look-alike "Runtime notes" heading from the prose, escapes HTML, and throws on an unknown format. 12 checks in `test/agents-m316-render.test.js`; full suite 5066 passed, 0 failed (`docs/evidence/agents/m316/full-suite-render.txt`).

**Not changed:** SovereignClaw's Telegram and gateway channels. They use a separate runtime that does not apply Mind's claim checks, so they never receive these notes; no SovereignClaw file was edited. Mind's own clients (the HTTP API consumers and any UI) still have to adopt `renderAnswer`; none was changed here, so `r.text` with inline notes remains the fallback until they do. The VM rehearsal (sections 3 to 9) was skipped at your request and has not been run; the release gate stays BLOCKED.

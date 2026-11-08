# SovereignMind M3.9: read-only preflight, threat model and provisioning plan

Branch `feat/mind-m3-9`, child of `feat/mind-m3-8` (baseline `2d358e7`). PR #17, SovereignClaw, the native coding agent, the Windows sandbox branch and `agents/shared/**` are untouched.

**Update: design B was chosen; see `M3_9_PROVISIONING_HANDOVER.md` for what was built since and what is still waiting for you. Provisioning is still not performed.**

**Status (at the preflight): preflight done, provisioning NOT authorised and NOT performed.** No account, group, ACL, firewall rule, service, task, policy or registry value was created or changed. The broker still runs as your own Windows user. The M3.9 completion criteria (separate identity, OS-level denial) are therefore **not met**; this document is the material for your decision.

Evidence: `docs/evidence/agents/m39-preflight.json` (12 read-only commands, `changesMade: none`), produced by `scripts/m39-preflight.js`, whose allow-list refuses any other command and which is covered by `test/agents-mind-m39.test.js`. The provisioning script `scripts/m39-broker-account-setup.ps1` was **only dry-run and syntax-checked**; its Provision and Remove modes have never been executed.

## 1. Preflight results

| Item | Observed |
|---|---|
| Windows | registry reports `Windows 10 Pro 26H2`, build 26300.0x25ef (the product-name string is stale; the OS is Windows 11 build 26300) |
| Node | v24.22.0 at `C:\Program Files\nodejs\node.exe` (readable and executable by ordinary accounts; no ACL change needed) |
| Agent's account | `krish`, a member of Administrators **running with a filtered (non-elevated) token**, Medium integrity, one enabled privilege (`SeChangeNotifyPrivilege`) |
| Provisioning prerequisites | you can approve a UAC elevation yourself; Secondary Logon, Task Scheduler and Windows Firewall services are running; the .NET Framework compiler `csc.exe` exists (a launch helper could be built locally) |
| Proposed account name `CodeSovereignBroker` | free. `CodeSovereignSandbox` exists (from the sandbox branch); it was not used or modified |
| Other local accounts | Administrator, CodexSandboxOffline, CodexSandboxOnline, K4-C5, WsiAccount, DefaultAccount, Guest, WDAGUtilityAccount (names only) |
| Firewall | Domain off; Private and Public on |

### Findings that change the design

1. **A dedicated account does not, by itself, confine reads or writes on this machine.** `C:\` carries `Authenticated Users: (OI)(CI)(IO)(M)` and `Users: (OI)(CI)(RX)`; `C:\RecoveredProjects` and its subfolders inherit both. A new standard account would be able to **read and modify** every project folder under `C:\RecoveredProjects` (all 26 folders there, among them BeatShore, OSINT, QuantumTrader-AI, KOSongs and this repository), and 17 of the 27 top-level folders on `C:\` (`pinokio`, `My Softwares`, `Scratch`, `tmp`, `ProgramData`, the backup folders, ...). So the broker must live and work **outside** those trees, on folders whose inheritance has been removed. This is also a finding about the machine independent of this project: any local account can currently modify your projects.
2. **The broker's own code must not be writable by the broker account.** If it ran from this repository, a compromised broker could rewrite its own source (and any project) and persist. The plan installs the three needed files into an administrators-only folder under Program Files.
3. **Your profile is protected** by default ACLs: Documents, Desktop and AppData\Roaming (and Temp) are not readable by other accounts; `.ssh` does not exist. Good: no change needed.
4. **Loopback cannot be denied by account or firewall.** Windows Firewall does not filter loopback; the machine listens on 127.0.0.1 ports including Ollama (11434), 1001, 1235, 8765, 28894 and others. A broker under any local account could still connect to them. Outbound internet can be blocked per account; local services cannot, short of custom Windows Filtering Platform filters (not planned).
5. **Starting a process as another account without its password is not possible from a standard Node process.** Two launch designs follow.

## 2. Threat model: what Windows enforces and what application policy enforces

| Boundary | Enforced by | Notes |
|---|---|---|
| Write only inside the workspace | **Windows (NTFS ACL)** once the account exists and the ACLs are set: modify on the workspace, nothing elsewhere. Also the broker's own path checks | The ACL layout must be verified by measurement (section 6). |
| Read only the minimum | **Windows**, partially | Readable by design: Node, the 3 broker files, Windows system files, the workspace. Readable unless ACLs are removed: anything inheriting `Users: read` (all of `C:\RecoveredProjects` today). Cannot be reduced without changing those folders' ACLs, which the plan does not do. |
| Junction and symlink tricks | **Application** (`fileops.js` refuses links) plus Windows: an account that cannot write outside the workspace cannot be redirected into a place it has no write access to. This is the first case where a junction escape is stopped by the OS rather than by JavaScript | To be demonstrated. |
| Path substitution and swap races | **Application** for the check-then-use window; the **OS limits the blast radius** to the workspace | The window is not closed by a different account. |
| Network (internet) | **Windows Firewall rule** for the account | Verify by measurement. |
| Network (loopback) | **Not enforced by anything** | Residual risk. |
| Process creation | **Application** (the protocol has no such command; the Node permission model denies child processes) and the account's rights; Windows does not stop a standard account from starting programs it can read | Residual risk: arbitrary code in the broker could start programs as the broker account, confined by its ACLs. |
| Credential access | **Windows** (profile ACLs); the broker account has its own empty profile and no user secrets | The task credential is held by Windows (design B) |
| Broker IPC authentication | **Application** (HMAC orders) plus, in design B, **ACLs on the spool folder** | |
| Compromise of the broker account | contained to the workspace by ACL, plus read access to the world-readable set above, plus loopback | Recovery: stop the task, run the removal procedure, delete the workspace after inspection. |
| Compromise of the agent process (your account) | **not contained**: the agent runs as you. It can read the workspace, can start the task, and in design A can read the stored password | The broker protects your files from a broker compromise, not from an agent compromise. |

## 3. Provisioning plan (what the script would do; each step is reversible)

All steps need an elevated PowerShell **you** open, plus the consent phrase. Credentials are never printed, logged or stored by the script.

1. State folder `C:\ProgramData\CodeSovereign\broker-setup` (administrators and SYSTEM only): change log, ACL backups, manifest. No credentials.
2. Account `CodeSovereignBroker`: standard local user, random 40-character password generated in memory, member of Users only, never expires, cannot change it. Distinct from `CodeSovereignSandbox`.
3. Install `child.js`, `fileops.js`, `protocol.js`, `probe.js` to `C:\Program Files\CodeSovereign\broker` (administrators and SYSTEM full; Users read and execute). SHA-256 manifest saved; the agent would refuse a broker whose files do not match it.
4. New folder `C:\CodeSovereignBroker` with **inheritance removed**; `workspace` = broker account modify, **your account read and execute only** (so the agent cannot write there directly); `spool` = broker and your account modify (orders in, results out). No existing folder's ACL is changed.
5. Windows Firewall outbound block for the account.
6. Local security policy: grant "Log on as a batch job"; deny interactive, remote-interactive and network logon for the account. Exported first to `secpol-before.inf`. **Known defect to fix before approval:** the draft replaces those four rights lists instead of merging into them.
7. Scheduled task `CodeSovereignBroker` running as the account (credential held by Windows), on demand, started by you or the supervisor but not editable by you, running exactly `node --permission ...flags... child.js` with the workspace and spool as the only readable and writable folders.

**Removal** (`-Mode Remove`, same consent mechanism): unregister the task, delete the firewall rule, restore the policy from the backup, delete the account, delete the install folder; the workspace and spool are left for you to inspect and delete. Because step 4 only creates new folders, there is no existing ACL to restore. **Failure recovery:** each step logs to the state folder; the removal mode tolerates a half-finished provision.

### Launch design (decision needed)

| | A. Helper executable | B. Scheduled task plus spool folder |
|---|---|---|
| How the agent starts the broker | a small C# helper (CreateProcessWithLogonW), stdio pipes as in M3.8 | the agent runs the registered task |
| Password | stored encrypted for **your** account (the agent can decrypt it) | held by Windows only; nobody outside Windows can read it |
| What a compromised agent gains | the broker account's password: can start **any** program as that account | can start only the fixed broker command |
| IPC | unchanged (pipe, HMAC) | **needs a redesign**: orders and results as files in the spool folder, polling, cancel files; start-up about a second |
| Interactive logon | must stay allowed (conflicts with the deny rights in step 6) | denied |
| Work to integrate | small | moderate; Phase 4 would implement and test it |

Recommendation: **B**, because it leaves a compromised agent with strictly fewer capabilities. A is the smaller change.

## 4. What provisioning will not fix (state this before relying on it)

- Reads of anything that inherits `Users: read` remain possible for the broker account, including all of `C:\RecoveredProjects` today (unless you change those folders' ACLs, which is a separate, larger decision).
- Loopback access (Ollama and other local services) remains possible.
- The check-then-use window remains; only its consequences are bounded.
- Node still starts programs a standard account may start; the protocol exposes none and the permission model denies them, but an exploit of Node itself is outside this design.

## 5. Decisions for you

1. Authorize provisioning at all? If yes, who runs the elevated script (you, in your own elevated PowerShell)?
2. Design **B** (recommended) or **A**?
3. Workspace location: `C:\CodeSovereignBroker\workspace`, or another folder outside `C:\RecoveredProjects` and the Users-writable top-level folders?
4. Do you want the wider machine finding (any account can modify `C:\RecoveredProjects`) handled separately? Not part of M3.9; changing those ACLs affects every project.
5. Fix the step 6 defect (merge rights lists) before the first elevated run: yes, it will be done and re-reviewed before you are asked to run anything.

## 6. After authorization (not started)

Phase 4: switch the launcher to the chosen design with no same-user fallback (broker unreachable means the write fails). Phase 5: run `scripts/m38-broker-identity-check.js --launcher` and a new Windows acceptance suite as the real identity: approved writes succeed; denied writes and reads outside the workspace fail with Windows "Access is denied" (not a JavaScript refusal); junction swaps; loopback and internet probes; crash, cancel, replay, restart; and the same through the real agent and model. The M3.9 report will state exactly which of those the OS enforced.

## 7. Noted, not started

- The prepared shared approval queue patch still needs a compatibility review against SovereignMind and SovereignClaw before any change under `agents/shared/`.
- Model path accuracy: replace free-text paths with application-selected target IDs so the model cannot silently change the destination after approval. Design only; no code yet.

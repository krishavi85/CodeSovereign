# M3.9 provisioning handover (design B): what you would run, and what happens next

**Nothing here has been run.** Design B was chosen. The agent cannot and must not perform the elevated steps: they create a Windows account, change ACLs, a firewall rule, local security policy and scheduled tasks. They are for **you** to read, approve and run in your own elevated PowerShell.

## 1. What is ready

| Item | State |
|---|---|
| Spool broker (`broker/spool-child.js`), spool client with manifest check and identity gate, Windows task launcher | implemented; 21 checks pass with a **same-user stand-in launcher** (protocol, forgery, replay, limits-from-config, spool tampering, crash, cancel, restart, no fallback, identity gate, integrity). These do not prove OS isolation. |
| Windows task launcher (`schtasks /run`, `/end`, process-owner identity check) | argument handling unit-tested with a fake runner; **never run against a real account** |
| `scripts/m39-broker-account-setup.ps1` | dry-run executed, syntax-checked. Provision and Remove **never executed**. The earlier defect (replacing the logon-right lists) is fixed: it now reads the current lists and adds or removes only this account's SID |
| OS probe (`broker/os-probe.js`) | runs; baseline as your own account: everything allowed (expected) |
| Acceptance runner for the real identity | **not written yet** (it needs the account to exist to be debugged) |

## 2. What the script will do when you run it (8 steps)

1. Admin-only state folder `C:\ProgramData\CodeSovereign\broker-setup` (change log, SID, rights export; no credentials).
2. Create local account `CodeSovereignBroker` (standard user, random password kept only in memory and handed to Windows Task Scheduler, never shown, logged or saved).
3. Create `C:\CodeSovereignBroker` with inheritance removed: `workspace` (broker: modify; you: read and execute only) and `spool` (broker and you: modify).
4. Install the broker child files, an administrator-owned `broker.config.json` (limits, overwrite off) and a SHA-256 manifest into `C:\Program Files\CodeSovereign\broker` (read-only for everyone but administrators).
5. Outbound firewall block for the account.
6. Add the account to "Log on as a batch job" and to the deny interactive / remote / network logon lists (reads current lists, changes only this SID).
7. Register on-demand task `CodeSovereignBroker` running as the account with a fixed, permission-restricted Node command; you may read and run it, not edit it.
8. Create two sentinel folders (one with default permissions on `C:\`, one private in your profile), and an on-demand `CodeSovereignBrokerProbe` task that runs an unrestricted probe as the account so Windows' own behaviour can be measured.

Reversal: `-Mode Remove` unregisters both tasks, deletes the firewall rule, removes this SID from the four rights, deletes the account, the install folder and the (empty-except-secret) sentinels. `C:\CodeSovereignBroker` is left for you to inspect and delete.

## 3. Before you run anything

1. Read `scripts/m39-broker-account-setup.ps1` (about 150 lines). It is a draft; I could not execute its real modes.
2. Run the dry run (changes nothing):
   `powershell -ExecutionPolicy Bypass -File scripts\m39-broker-account-setup.ps1`
3. Only if you approve, open **PowerShell as Administrator yourself** and run:
   `powershell -ExecutionPolicy Bypass -File C:\RecoveredProjects\CodeSovereign-mind-m3\scripts\m39-broker-account-setup.ps1 -Mode Provision -Consent "I approve creating the CodeSovereignBroker account"`
4. Tell me when it finishes (or paste any error). I will not log in as, or ask for, the account password.

Things I could not verify and that may need a fix on first run: secedit parsing of your machine's rights lines; whether the user's `GRGX` task permission also allows ending the task (needed for cancellation during an uninterruptible write; otherwise the broker stops when that write finishes or at its 8-hour limit); whether the task can start with the batch-logon right alone on this edition; the exact `tasklist` owner format used for the identity check.

## 4. What I will do after you tell me it has run (no elevation)

1. Re-run the preflight read-only; compare ACLs with the plan.
2. Write and run the acceptance runner: start the probe task; read its findings; confirm each boundary against what Windows enforces (writes denied outside the workspace and spool, install folder and manifest not writable, your private sentinel and `System32\config` unreadable, internet blocked); record what stays possible (default-permission folders, `C:\RecoveredProjects`, loopback, starting programs, creating junctions in the workspace).
3. Switch Mind to `brokerMode: 'spool'` with `requireDedicatedIdentity: true`; run the broker tests, crash/cancel/replay/restart, junction tests (a junction would have to be planted by you or an administrator because you can only read the workspace), and the real model through the real agent.
4. Write `docs/agents/M3_9_BROKER_ISOLATION_REPORT.md` stating exactly which denials the OS enforced and which remain; then the full suite and a local commit.

## 5. Configuration the agent will use afterwards

```
fileWrite: { enabled: true, workspace: 'C:\\CodeSovereignBroker\\workspace', brokerMode: 'spool', requireDedicatedIdentity: true,
  broker: { spool: 'C:\\CodeSovereignBroker\\spool', installDir: 'C:\\Program Files\\CodeSovereign\\broker',
            manifestFile: 'C:\\Program Files\\CodeSovereign\\broker\\manifest.sha256', taskName: 'CodeSovereignBroker', account: 'CodeSovereignBroker' } }
```
The workspace location `C:\CodeSovereignBroker\workspace` was my default; tell me if you want another place outside `C:\RecoveredProjects` and the user-writable top-level folders. Hardening the machine's wider ACLs (any local account can modify `C:\RecoveredProjects`) is a separate decision and is not part of this.

## 6. Safety review

See `M3_9_INSTALL_SAFETY_REVIEW.md` (recommendation: BLOCKED for unattended use; conditional PASS for a supervised, step-by-step run). The script now asks before every step, rolls back on failure and refuses to touch anything that already exists.

# Running the file broker under a dedicated Windows identity (not done in M3.8)

**Status: designed, not demonstrated.** Creating a Windows account, setting file permissions or firewall rules is a system change that needs an administrator and the user's decision. M3.8 did not do any of it and did not use the existing `CodeSovereignSandbox` account. The `launcher` hook in `broker/client.js` is where it would plug in, and `scripts/m38-broker-identity-check.js` is the measurement to run once it exists.

## What the identity must satisfy (to be measured, not assumed)

1. A standard local account, no administrator or backup rights, no interactive logon.
2. NTFS: **modify** on the one authorised workspace folder and nothing else it can write; read on the folder holding the broker source and on Node itself. No access to the user's profile, documents, other projects, the agent home, the Mind data directories or credential stores.
3. World-readable folders: the sandbox branch found the account can still read anything inheriting "Users: read" (for example other folders under a drive root). The check script must show these reads, and the workspace must not live under such a parent, or deny ACEs must be added.
4. Network: a per-user outbound firewall rule if the machine allows it. Loopback is not filtered by the Windows firewall (the sandbox branch's finding), so a broker running as this account could still reach local services such as Ollama; the broker contains no network code but the OS would not stop it.
5. The launcher starts exactly: `node --permission --allow-fs-read=<workspace> --allow-fs-write=<workspace> --allow-fs-read=<broker folder> ... child.js`, with piped stdio. AppContainer cannot be used: it breaks Node's piped stdio (sandbox audit 5.1).

## Procedure when the user approves it

1. Administrator creates or designates the account (the sandbox branch's `scripts/sandbox-user-setup.ps1` is one way; review it first).
2. Grant modify on the workspace only: `icacls <workspace> /grant "<account>:(OI)(CI)M"`.
3. Write a launcher file that runs the command line as that account and run
   `node scripts/m38-broker-identity-check.js --launcher <launcher.json>`
   Compare with `--confined` (same user) and the baseline. Every "ALLOWED" outside the workspace is a finding.
4. Pass `fileWrite.broker.launcher` in the Mind config and re-run `test/agents-mind-m38.test.js` and `agents/eval-m38.js`.

Until step 3 shows the denials, the broker's isolation level is *process separation plus the Node permission model*, and the report says so.

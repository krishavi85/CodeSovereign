# Android builds: what real isolation would take (options, no changes made)

Status: analysis only. Nothing was enabled, installed, launched or changed on this machine; the facts below come from read-only probes (2026-11-15). **Production release gate: BLOCKED**, and the word "verified" stays unused until one of these exists and has been exercised with a negative control.

## Why this is the gate
Every Android result so far (A0-A9) ran the project's own Gradle scripts, the compiler and the unit tests with the user's rights, on the user's real files, with the user's network. Build scripts are code. The app's controls (approvals, pinned toolchain, task and flag allow-list, dependency-source scan, minimal environment) lower the risk and make the runs honest, but they are not a boundary: a script that avoids the patterns can read or write anything the user can. The emulator is a VM, but it is started by tools outside any boundary and only runs the finished APK.

## What this machine has (read-only probe)
* Windows 11 Pro, build 26300; a hypervisor is present (`HypervisorPresent: True`); WHPX works (the emulator's own `-accel-check` said so).
* `C:\Windows\System32\WindowsSandbox.exe` exists; the Hyper-V PowerShell module (`Get-VM`) is available; `wsl.exe` exists.
* Whether the Windows Sandbox feature is actually enabled could not be read: it needs elevation, and this session is not elevated and will not change Windows features.

## Options
| Option | Boundary | Build in it? | Emulator in it? | Needs | Main drawbacks |
|---|---|---|---|---|---|
| **A. Windows Sandbox** (`.wsb` config) | Disposable VM; nothing persists; folders reach it only if mapped (read-only or read-write); networking on or off as a whole; clipboard/GPU/audio can be switched off | Yes: JDK/Gradle/SDK mapped read-only, the project mapped read-write (or copied in), network on for dependency download | **No** in practice (nested virtualization is not available inside Sandbox), so the emulator stays on the host and only ever receives the finished, hash-checked APK | The Sandbox feature enabled once by the user (admin, a Windows setting this project will not change on its own) | All-or-nothing network (the whole internet from inside the VM, but cut off from host files); a cold start of tens of seconds; one Sandbox at a time; the build output crosses back through the mapped folder and must be treated as untrusted |
| **B. A Hyper-V VM** (Pro) | A persistent VM with checkpoints, its own virtual network and switch rules | Yes | Possibly with nested virtualization enabled | Admin to create; disk space; a base image and licence | Heavy; the user must own and maintain a VM; slower iteration |
| **C. Host sandboxing** (a restricted token, a Job object with limits, an AppContainer) | Windows access control on the host | Partly | Yes (unchanged) | No admin for a Job object; AppContainer needs ACL work | Gradle, the JDK and the SDK write in many places and expect a normal profile; an AppContainer that is permissive enough to build is hard to argue is a boundary; high engineering cost, high chance of a false sense of safety |
| **D. WSL2 distro** | A Linux VM, mounts the host disk by default | A Linux toolchain only (different artifacts) | No | WSL set-up | Not the same build; the default mounts expose the Windows disk; not a fit for a Windows-first product |

## Recommendation
Prototype **A**, with the emulator kept on the host and fed only the APK. It is the only option that is both a real boundary and cheap to operate, and it keeps the existing pinned toolchain and approvals unchanged.

### Sketch of the flow (nothing built yet)
1. The user turns the Sandbox feature on once, in Windows (outside CodeSovereign, by their own decision). CodeSovereign only detects it (read-only) and says so; it never enables it.
2. A native approval names exactly what will be mapped: toolchain folder read-only, one project folder read-write (or a copy), nothing else; and that network is on.
3. CodeSovereign writes a `.wsb` into its own folder, starts the Sandbox, and runs the same five-stage build inside it through one fixed command (a script mapped read-only), with logs written to a mapped output folder.
4. The host reads back the APK as untrusted data: size, SHA-256, the existing zip check; then the existing emulator steps (on the host) install only that file.
5. The Sandbox is closed (it forgets everything).

### What "verified" would require (so the word cannot be used loosely)
* An **execution ledger** entry per run, written by the host before and after: the Sandbox's identity, the exact mapped folders and their modes, the network mode, the command, start and end times, the SHA-256 of the output, and the stage results read back from the output folder.
* **Negative controls** that are part of the acceptance, run inside the same Sandbox configuration: (a) a canary file on the host outside the mapped folders cannot be read; (b) a write to a read-only mapped folder fails; (c) the toolchain folder is unchanged afterwards (hash of its manifest); (d) a build script that tries to read the user's profile finds nothing.
* A separate **human trial** of the real approval and the result screens, and an independent security review of the new code (both still open from earlier phases).
* Until all of this exists the label stays "built / unit-tested, NOT isolated".

## Not done
* No feature was enabled and no Sandbox, VM or WSL instance was started.
* No prototype `.wsb` was written. Writing one is cheap; running it opens a VM window and needs the feature to be enabled, so it waits for the user's decision.

## Decision needed from the user
Whether to enable Windows Sandbox (a Windows optional feature, requires administrator rights and probably a restart), so that a prototype of option A can be built and exercised. If the answer is no, the label "NOT isolated" simply stays, and the product still works as described in A0-A9.

## Update (2026-11-15): the Sandbox boundary was exercised, negative controls only
After the user enabled Windows Sandbox (and restarted) a prototype lab was run (`scripts/android/sandbox/sandbox-lab.js launch`, evidence `docs/plans/evidence/a10b-sandbox-controls.json`, **11/11 PASS**). Configuration: networking, clipboard, printers, audio/video input and vGPU disabled; one folder mapped read-only, one read-write, one host canary NOT mapped; the Sandbox ran a fixed probe script and powered itself off (57 s from launch to result).
* The probe ran inside the Sandbox's own machine as `WDAGUtilityAccount` (not the host user or computer name).
* The unmapped host canary, the host projects folder and the host user profile were not visible inside, and the canary's random token appears nowhere in the result.
* Creating, overwriting and deleting inside the read-only mapping were refused, and on the host that folder is byte-for-byte unchanged; the unmapped canary is unchanged.
* The read-write folder contained only the result and the write test.
* With networking disabled there was no DNS answer and no TCP connection.
**What this does NOT show:** no build ran inside the Sandbox; no toolchain was mapped; networking was OFF (a real build needs it ON for dependencies, which changes the exposure to "the whole internet from inside a VM"); no execution ledger exists yet; the output of a real build crossing back through the read-write folder was not exercised. "Verified" is still not used and the production gate is unchanged. A `WindowsSandboxServer.exe` host process was still listed shortly after the Sandbox powered off.
**Next step if the user agrees:** map the toolchain read-only plus a project copy, enable networking, run the five build stages inside, read the APK and stage results back as untrusted data, write the execution ledger entry, and repeat the negative controls under that configuration.

## Update 2 (2026-11-15): a real build ran inside Windows Sandbox (A11)
A WorkoutLog build ran inside Windows Sandbox with the toolchain read-only, the project snapshot read-only, one read-write output folder and networking on: five stages passed, all six negative controls passed under that configuration, an execution ledger (hash-chained, 4 entries) was written before and after each run, and the host emulator installed and ran the APK whose SHA-256 matched the ledger. Details, defects found and limits: `ANDROID_A11_REPORT.md`. Still open before the word "verified" may be used: an adversarial test project, the in-app option with its own approval, an independent security review and a human trial.

## Update 3 (2026-11-15): the hostile project and the VM's network reach (A12)
* A hostile build script (reads of host files, writes into the read-only mappings, forged results, 150 MB of junk, links aimed at host paths) ran inside the Sandbox: every read and write attempt failed, and the HOST-OBSERVED checks (toolchain fingerprint, read-only input, canary hash, output folder) all held (12/12, `evidence/a12-hostile.json`). The script did forge the VM's own `controls.json`, so the host's verdict rests on what the host observes itself, never on VM reports. Limits: the VM refused to create links in the output folder at all, so the host's link handling is covered by unit tests only; one project, one machine.
* **Network reach (finding):** with networking on, the VM (172.22.76.6) reaches its gateway/DNS at 172.22.64.1, which is the host side. Of eleven TCP ports tried on it, only **135 (RPC endpoint mapper)** answered; 445, 3389, 5985 and the rest did not (`evidence/a12-network-reach.json`).
* **Options, if that is not acceptable (none applied; each is the user's decision):** (1) block inbound TCP 135 from the Sandbox subnet with a host firewall rule (a Windows security setting this project will not change on its own); (2) run the build with networking OFF against a dependency cache prepared beforehand (the cache would have to be filled by a separate, approved, hash-checked download step); (3) accept the exposure and keep the label "network on inside the VM". Until one is chosen the isolation claim stays: "your files are not mapped and the toolchain is read-only; the VM can reach the internet and one Windows service of the host".

## Decision (2026-11-15): option 3, accept and label
The user chose to accept the VM's network reach (the internet and the host's TCP port 135) and label it. Implemented as a wording change only: the Sandbox build's label (`LABEL` in `electron/lib/android-build/sandbox.js`, covered by a test) now says that network is ON inside the VM and that it can reach the internet and one Windows service of this PC (TCP port 135). No firewall rule, Windows setting or networking change was made. **Revisit** if the product ever builds projects from untrusted sources by default: the offline-cache option (2) removes the exposure and is the stronger design.

# M3.15 — Race-resistant file operations on Windows

Scope: `agents/sovereignmind/broker/fileops.js` (`safeWrite`), used by the in-process development write and by the confined broker process.
Status: implemented and tested on the development machine (Windows 11 Pro 10.0.26300, Node v24.22.0, NTFS local disk). This is an application-level mitigation. It is **not** operating-system isolation and it does not replace a dedicated broker identity.

## The problem (M3.14 finding C-F2)

Node.js on Windows offers no handle-relative open (`openat` / `NtCreateFile` with a root handle). `safeWrite` therefore checked the folder chain by path (`lstat` on every component, `realpath` of the parent) and then created, wrote and published by path. Between the last check and the creation of the temporary file, a second process running as the same Windows user could rename the target folder and put a junction in its place. The temporary file, **with the approved content**, was then created through the junction, outside the workspace. The write was refused afterwards and the temporary file removed, but the content had existed outside the authorised folder for a moment. Plain Node path checks do not close this window, and this report does not claim they do.

## What was tried

Experiments (`docs/evidence/agents/m315/pin-experiment-1-ordinary-handle.js` and `pin-experiment-2-exclusive-share.js`, with their recorded outputs beside them) on the development machine:

| Attempt | Result |
|---|---|
| Hold an ordinary open file inside the folder (Node's default sharing includes `FILE_SHARE_DELETE`) and rename the folder or its ancestors | Renames refused (`EPERM`) |
| Same, then `rm -r` the folder from another process | **Allowed**: the open file is deleted, the folder removed, and a junction can be put in its place. An ordinary handle is not a pin. |
| Hold a file opened with **no sharing** (libuv `UV_FS_O_EXLOCK`, numeric flag `0x10000000`, passed to `fs.openSync`) and, from a second process, rename the folder, rename each ancestor, `rm -r` the folder, `rm -r` the whole chain, delete the pinned file, rename-away-and-junction, `cmd rmdir /s` | **All refused** (`EPERM` / `EBUSY`); the folder stayed a real directory |
| Write and hard-link a different file inside the pinned folder | Works normally |
| Release the pin | The folder can be renamed again |

So the mechanism is a Windows sharing rule: a file that cannot be opened for delete or rename by anyone else keeps its folder, and every folder above it, from being renamed, deleted or replaced.

## What `safeWrite` does now

1. Existing lexical and `lstat` checks, unchanged.
2. **Pin**: create an exclusive-share pin file (a tagged `.m37-…tmp` name) in the target folder. If the pin cannot be taken, the write is refused (`PIN_FAILED`); there is no fallback.
3. **Verify with the pin held**: `realpath` of the parent is the expected in-workspace path **and** `realpath` of the pin is exactly where it was meant to be. If not, the folder was swapped before the pin was placed: the empty pin is removed from wherever it really is, and the write is refused (`PATH_DENIED`, stage `pin`). **No content has been written anywhere at this point.**
4. Create and write the temporary file, publish (`link` for create, `rename` for overwrite), read back. The pin is held until after the read-back, then released and removed.

Result: the content can no longer be written through a swapped folder on this platform. The residual: an **empty** marker file can be created outside the workspace if the swap lands in the few microseconds between the last `lstat` and the pin, and it is removed again; and another process can still delete the write's own (ordinary) temporary file, which fails that one write with `TEMP_LOST` — it cannot redirect it.

## Evidence

| Check | Where | Result |
|---|---|---|
| Deterministic old window, pin off (M3.14 behaviour): swap between last check and temp file creation | `test/agents-m315-race.test.js` | Content written outside the workspace for a moment, then removed — C-F2 reproduced |
| Same swap, pin on | same | Swap refused by the OS (`EPERM`), content never outside, write completes in the real folder |
| Swap before the pin is placed | same | Detected at the pin stage; nothing outside except a removed empty marker; no content anywhere |
| Folder and both ancestors renamed from inside the write window | same | `EPERM` ×3; write completes in the unmoved folder |
| Recursive delete from inside the window | same | Folder survives; the write completes or fails with `TEMP_LOST` |
| Second-process attacker swapping the folder for a junction in a loop during 120 writes | same | Writes succeeded and were refused as expected; **0 files with content outside**; every reported success is at the real path with exact content |
| Confined broker process mid-write, folder rename and remove attempted from the test process | same | Both refused; write completes, `pinned: true` |
| Randomised attack, pin off vs on (3 × 200 and 1 × 200 writes) | `docs/evidence/agents/m315/race-baseline.js` | Honest result: **no content leak was reproduced by the randomised attack without the pin either** (the window is a few microseconds); with the pin there were 0 unexpected errors against 1–4 without it, and more writes completed. The deterministic hook test above is the evidence that the old window existed and is now closed; the randomised run is evidence of no regression and of the attacker being held off (23–29 renames refused by the OS per run). |

## What this does not establish

* **Other file systems.** The sharing rule was observed on local NTFS. ReFS, exFAT/FAT, network shares and some virtualised or filter-driver set-ups may behave differently; `PIN_FAILED` covers the case where the pin cannot be taken, but not a file system that accepts the open and does not enforce it. Untested.
* **Other Windows builds.** One build tested. The behaviour is a long-standing Windows sharing rule, but it is not a Node API contract; a Node or libuv change to how `UV_FS_O_EXLOCK` is mapped would silently remove the protection. The test suite fails if it does (the `chain` and `old window` cases).
* **Non-Windows.** `PIN_AVAILABLE` is false. The previous behaviour applies (check by path, narrower window) and the result says `pinned: false`. POSIX would need `openat`/`O_NOFOLLOW` which Node does not expose; the blocker is the same as before.
* **A privileged or kernel-level attacker**, or any process that already holds a handle opened with delete sharing on a path *above* the workspace before the pin and renames through that handle: not addressed.
* **OS-enforced isolation.** The attacker modelled here is a process of the same Windows user. The pin makes the folder swap fail while a write is in progress; it does not stop that process from reading the owner token or presenter key, writing the workspace directly, or killing the broker. A dedicated broker identity (design B, M3.9) is still the real boundary and remains blocked on provisioning.

## Recommendation

Keep the pin on by default on Windows (it is). Treat "dedicated broker identity" as the next real boundary; the pin reduces what the same-user attacker can do to a *running* write, it does not change who the attacker is.

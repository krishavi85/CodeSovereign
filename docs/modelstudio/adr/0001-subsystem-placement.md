# ADR 0001: Subsystem placement: main-process controller, off by default

Status: accepted (PR 1/2).

## Decision

Model Studio (SMS) lives in the Electron main process under `electron/lib/modelstudio/`, with its page in `dist/app.modelstudio.js` + `dist/modelstudio/`.

## Details

* A controller in the main process owns the flag, paths, registry and files. The renderer only displays and requests.
* Registered through the existing sender guard; the module takes the guarded `handle` function instead of touching `ipcMain` (the repository's own static test forbids other files from registering handlers).
* Feature flag `modelStudioEnabled` (default OFF). While off, nothing is created on disk and every channel except `status`/`setEnabled` refuses.
* Not an agent tool: no agent, MCP bridge or command policy references SMS, so no agent's authority grows.

## Trade-offs

Rejected: a separate server process/port (a new network surface); logic in the renderer (it must never hold paths or write files).
Consequence: the dataset factory runs on the main process (async, capped); heavy work moves to a worker in PR 3.

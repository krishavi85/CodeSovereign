# Baseline verification (spec vs. this repository)

The engineering specification was written against the public GitHub `main`. This work was done in the worktree
`CodeSovereign-app-agents` on branch `feat/app-sovereign-agents` (Electron 43.6.0, Node 24 inside Electron, Windows 11).
Before building anything, every file the spec names was checked against that worktree.

## Files named by the spec

| Spec names | Exists here | Reality / adaptation |
|---|---|---|
| `electron/main.js` (IPC registration) | yes | Every `ipcMain.handle/on` is registered **inside `registerIpc()` after `ipcGuard.install(...)`**. `electron/lib/ipc-guard.js` wraps both so a handler answers only the top frame of `dist/index.html`. A static test (`test/ipc-guard.test.js`) fails if any *other* electron file registers a handler. **Adaptation:** `electron/lib/modelstudio/ipc.js` never touches `ipcMain`; `main.js` passes it the already-guarded `handle` function. |
| `electron/preload.js` (`window.desktop`) | yes | `contextBridge.exposeInMainWorld('desktop', {...})` with one object per area. Added `window.desktop.modelStudio` (14 methods, no spawn/exec/write/path method). The window is `sandbox: true`, `contextIsolation: true`. |
| `electron/lib/aihost.js` | yes | Local-model discovery (Ollama / LM Studio / llama.cpp etc.). Not modified; the future inference adapter (PR 5/9) is the intended consumer. |
| `dist/app.chat.js` | yes | Not modified. |
| `dist/app.chat.agent.js` (`CSChatAgent.runLoop`) | yes | `CSChatAgent` and `runLoop` exist (asserted in `test/modelstudio-ipc.test.js`). Not modified. Model Studio is not registered as a tool there (asserted). |
| `dist/app.js` | yes | One line added to `renderAll` so `S.screen === 'modelstudio'` renders `window.renderModelStudio()` (same pattern the existing `sovereign` screen uses). |
| `dist/index.html` | yes | Two `<script>` tags added after `app.sovereign.js`. CSP unchanged. |
| `scripts/eval-agent.js` | yes | Not modified (PR 4 territory). |
| `test/run.js` | yes | A dependency-free runner, **not** Jest/Mocha: each `test/*.test.js` exports `async function (t)` with `t.ok/equal/deepEqual/match/...`. New tests follow it (`node test/run.js modelstudio`). |

Things the spec did not know about and that shaped the design: the existing sender guard (`ipc-guard.js`), the
`builder-bridge.js` `redact()` function (reused by the dataset scanner), `hardware.js` (`probe()` is what the capability matrix
classifies), `store.js` (the flag lives in `desktop-state.json`), and the `.sovereign`/Builder integration (S1–S4) whose
screen/rail wiring was used as the template for the Model Studio screen.

## External claims in the spec

| Claim in the spec | Status in this repo |
|---|---|
| Qwen3.5-9B is Apache-2.0 | **Unverified.** The model card text that was fetched did not show a license field. The registry seeds `license_status = unverified_from_spec`. |
| Qwen3.5-9B has a 262,144-token context | **Seen on the public model card** (fetched 2026-11-10 from huggingface.co/Qwen/Qwen3.5-9B: "Context Length: 262,144 natively"), **not verified against a pinned revision**; the registry keeps `context_status = unverified_from_spec`. |
| Hybrid attention architecture | **Seen on the model card** (a Gated DeltaNet / Gated Attention layout) but the registry keeps it unverified. The card also describes a *causal language model with a vision encoder* (image-text-to-text, ~10B parameters in the safetensors listing), which differs from the spec's "text/code only, 9B": training on text only still has to be designed and tested in PR 3. |
| Unsloth: ~22 GB VRAM for bf16 LoRA; advice against 4-bit QLoRA | **Unverified, from the spec.** Not looked up. The capability matrix uses its own checkable arithmetic (weights alone: 9e9 x 2 B = 16.8 GiB) and a 24 GB planning floor that is *not* a measurement. |
| Python 3.x training stack (torch, peft, ...) | Not verified. `python --version` answers on this machine, but no training package was probed or installed. |

No revision of any model is pinned, nothing was downloaded, and nothing was trained.

## Host facts used

* `node:sqlite` loads in Node 24.22 **and inside the Electron 43.6.0 main process** (a throwaway one-file Electron app was run from a
  temp folder: it created an in-memory database with `PRAGMA foreign_keys`, inserted and read a row; SQLite 3.53.4, Node 24.20.0 inside
  Electron). It was **not** verified inside a packaged (asar) build: no installer or packaged build was made.
* The dev host (Windows 11 laptop, Ryzen 7, 32 GB, integrated Radeon) is classified by `capability.js` as *not capable* of practical 9B
  bf16 LoRA training; the tests use a fixture that describes this host. The GPU name is only visible through Electron's own GPU report,
  so a plain-Node measurement cannot confirm it.

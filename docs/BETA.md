# CodeSovereign beta: read this before you use it

This is an invited beta of an unfinished app. It is **not** a public release, and the release gate is still BLOCKED.

## The main risk

**There is no operating-system sandbox for the app's commands.** The coding agent, the builder, the generated tests and the
terminal run programs with your full Windows rights. The app asks before many actions, but a project script that is allowed
to run (`npm test`, `npm run build`) can do anything you can do.

- Open and build only projects you trust.
- Do not use Auto mode on a project you did not write or check.
- Do not use it on a computer that holds data you cannot afford to lose, and keep backups.
- No independent security review has been done.

## Before you start

- Windows only (64-bit). macOS and Linux are not tested.
- The installer is **not code-signed**, so Windows is likely to warn you. Install only the file you were given directly.
- JavaScript projects need Node.js installed.
- The app needs a model: a local one (Ollama, LM Studio, llama.cpp) or a cloud API key that you enter yourself. With a cloud
  model, your prompts and code are sent to that provider.

## What the results mean

| Result | Meaning |
|---|---|
| SOVEREIGN VERIFIED | Nothing failed and everything that applies was checked |
| CHECKS PASSED — NOT FULLY PROVEN | Nothing failed; the certificate lists what was not checked |
| NOT VERIFIED / BLOCKED | Something failed, or a needed tool is missing |

Expect "not fully proven" most of the time. No result means the app is free of bugs or does what you meant: the checks run
the project's own tests and do not count them. The coding agent's own "verified" means only that the project's tests passed.

## Known limits

- A project without a folder ("scratch") is kept in memory only: use **Save Project** before closing. Unsaved work is not
  recovered after a crash, and a run can replace files in your folder. Details: [PROJECT_PERSISTENCE.md](PROJECT_PERSISTENCE.md).
- Small local models often fail on harder changes (renames across files, longer features, subtle bugs).
- Experimental features are off by default and have had little or no use by a person: Model Studio (trains no real model),
  Dual-Brain, Autonomous Learning, Hosted GPU (uploads to your own Kaggle account when you approve), Android builds in
  Windows Sandbox, SovereignMind and SovereignClaw.
- The Hermes Agent installer has never been run against a real Hermes install.
- The page inside the app can read the API keys you saved, because it needs them to call the model.

## If something goes wrong

Tell the person who invited you what you did, what you expected and what happened. Do not send API keys, passwords or
private code.

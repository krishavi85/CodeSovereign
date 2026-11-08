# M3.13 phase 2: approval panel, real-browser acceptance (manual, one run)

- Date: 2026-11-07. Branch `feat/mind-m3-13-integration`, tree = `ba069d7` plus the uncommitted panel files that this commit adds.
- Setup: disposable SovereignMind runtime (scripted model, disposable home and workspace), panel on `127.0.0.1:47999`, registered presenter, owner token held only by the panel process.
- Request: one privileged `write_workspace_file` to `notes/plan.txt` with content containing markup (`<b>not bold</b> & "quotes"`).
- Observed in the Claude desktop app's built-in browser pane: the request was listed with operation, source agent, user, route, target, session/run, content hash and expiry, the stated consequences and the full text. Markup showed as plain text.
- Action: one click on "Approve this exact request".
- Result: the agent's run returned `ok: true` ("The file was read back and matches"); the file held exactly `Weekly plan\n- ship M3.13\n- <b>not bold</b> & "quotes"`.
- Not covered: other browsers, narrow screens, keyboard-only use, screen readers, a human actually reading the text, deny from the real page (deny is covered by the HTTP test), OS isolation.
- Panel is disabled by default: `agents/approval-panel.js` refuses to start without `--enable`.

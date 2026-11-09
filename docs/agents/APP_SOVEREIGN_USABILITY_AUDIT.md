# Usability audit: SovereignMind and SovereignClaw in the desktop app

Baseline `86c0b1b`. Branch `feat/app-sovereign-agents`, local only. Nothing pushed or merged; PR #17 and the native coding agent untouched; no Windows account, ACL, firewall or policy changed. **The release gate stays BLOCKED**; this audit is about usability, not security.

## Method

`electron/audit-sovereign-ui.js` (`electron . --audit-sovereign-ui`) runs the **real app** (real main process, preload, agents, approval window, your Ollama `qwen2.5:7b-instruct`) in a throwaway data folder and drives the page through its **real buttons** (clicks and typed text), capturing a screenshot of the actual window at each state (21 states), then runs automated accessibility and layout checks on the live page (accessible names, keyboard reachability, contrast, text size, overflow, tab order). It was run twice: before the fixes (`docs/evidence/app/ux-audit-before/`) and after (`docs/evidence/app/ux-audit/`). Native dialogs were answered by the harness. A person did not use these screens in this audit; the findings are from the screenshots and measured page facts, read by me.

## Findings and what was done

| # | Finding (evidence) | Severity | Status |
|---|---|---|---|
| 1 | **Status chips went stale or flipped.** The Settings screenshot showed SovereignMind *Stopped* right after it was started; a later screen said *Running* beside an error "SovereignMind is not running". Cause: status reads that started before an action finished overwrote the action's result, and nothing re-read the state. Consequence seen in the first audit: the approval window did not open by itself (the page believed the agent was stopped) | High | **Fixed**: per-agent revision guard on refreshes, the state is re-read every 4 s on Settings and the Sovereign screen, a "not running" error forces a re-read, repaints keep the typing position. After: the page noticed an externally stopped agent by itself, and the approval window opened by itself |
| 2 | **File access could not be enabled without leaving Settings.** "Enable file access…" stayed disabled with the hint "set up approvals in the Sovereign chat header" | High | **Fixed**: a "Set up approvals…" button inside the File access block; the button enables by itself once approvals exist |
| 3 | **The new feature was hard to find.** The Sovereign card sat far below the long OpenClaw and Hermes cards in Settings, Agents (the first screenshot shows only the old list) | High | **Fixed**: the card is now first in the Agents section |
| 4 | **The chat list could not be reached with the keyboard** (list items were clickable `div`s with no tab stop) | High (accessibility) | **Fixed**: real buttons, `aria-current` on the open chat, visible focus rings. Tab order is now: header buttons, New chat, chats, message box, Send |
| 5 | **Low contrast**: white text on the app's purple measured 3.85:1 (11 findings) | Medium | **Fixed** for the Sovereign buttons (`#5b44e8`, about 6:1). After: 0 findings. The app's own purple elsewhere is unchanged |
| 6 | **Text under 12 px** (20 findings: chips 10.5 px, labels 11 px) | Medium | **Fixed**: minimum 12 px. After: 0 findings |
| 7 | The top bar's "No model connected" chip on the SovereignMind screen read as a contradiction beside a running agent with a model (it describes the app's own AI provider, a different feature) | Medium | **Fixed**: hidden on the Sovereign screen |
| 8 | Refusing a broad folder showed **seven near-identical lines** | Medium | **Fixed**: one sentence naming the protected folders |
| 9 | Two buttons called "Stop" (stop the agent) and "Stop generating" (stop the answer) | Medium | **Fixed**: "Stop agent" with an explanatory tooltip |
| 10 | The busy state was a bare "Working…" for answers that take many seconds | Medium | **Fixed**: elapsed seconds, and after 20 s a note that a larger model can take a while and Stop generating is available |
| 11 | Runtime notes carried stray outer square brackets | Low | **Fixed** (display only; the agent's text is unchanged) |
| 12 | Failure text was the raw status ("The run ended with status \"failed\": …") | Low | **Fixed**: plain words, the cause from the agent, and what to do (for example start Ollama) |
| 13 | The message box had only a placeholder, no accessible name | Low | **Fixed**: `aria-label` |

Automated totals across the audited screens, before and after: buttons or inputs without a name 0 and 0; clickable-but-not-keyboard-focusable 4 and **0**; text under 12 px 20 and **0**; low-contrast text 11 and **0**; horizontal overflow none at 1400 px or at the minimum window size (1024 px).

## Not fixed (recorded for later)

- **The approval window's Approve and Deny buttons sit below the fold** of its 980x740 window (the request is shown in full first, by design). A sticky action bar would help, but that page belongs to the existing security-reviewed approval panel, so it was **not changed** here.
- The app's own "Scratch project, not saved to disk" bar overlaps the bottom of the Settings page (it is hidden on the Sovereign screen but not on Settings).
- Answers arrive whole (no streaming of words), and model text is plain text (no formatting of lists or code).
- No way to rename or delete chats; chat titles are the first 40 characters of the first message.
- SovereignClaw has only status and Start/Stop; its scheduler, gateway and channels are not reachable from the app.
- Disabled buttons look faint (contrast is not required for disabled controls, but a clearer reason text would help).
- The app's other screens (Home, Agent, IDE) were not part of this audit.

## Verification

- 21 screenshots before and 21 after (`docs/evidence/app/ux-audit-before`, `docs/evidence/app/ux-audit`), plus `audit-run.json` with the measured page facts.
- Sovereign targeted tests: 159 pass (new checks for the stale-status guard, keyboard access, contrast computed from the stylesheet, minimum text size, card placement, notes display, error wording and labels).
- Real-app acceptance after the changes: **39/39**. Full suite: **5231 passed, 0 failed** (`docs/evidence/app/full-suite-ux-audit.txt`).
- Not done: a person using the screens; a screen-reader test; the installed (not unpacked) copy was not rebuilt with these changes.

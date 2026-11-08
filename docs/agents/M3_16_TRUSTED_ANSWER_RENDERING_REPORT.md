# M3.16 — Trusted Answer Rendering and Client Adoption

Baseline `fa7e9cf`. Branch `feat/mind-m3-16-windows-isolation` (the name is historical). Local only; nothing pushed or merged; PR #17 untouched.

**No Windows isolation rehearsal occurred in this milestone.** No VM was created, no account, ACL, firewall rule, task or policy was provisioned or changed, and nothing about OS-enforced isolation was measured. The VM plan (`M3_16_VM_REHEARSAL_PLAN.md`) and the read-only state tool exist, unused. **Release gate: BLOCKED** until OS isolation and independent human security review are done.

## 1. Inventory: who consumes a SovereignMind answer

| Consumer | How it gets an answer | Status after this change |
|---|---|---|
| `POST /v1/sessions/:id/messages` (wait mode) | JSON run result | **Adopted.** Result now has `answer` `{ modelText, runtimeNotes[] }`, `answerHtml`, `textLegacy: true`. `text` is unchanged and legacy |
| Same, `stream: true` (SSE) | `run.finished` event, then a final `result` event | **Result event adopted** (same fields). The `run.finished` event is emitted by `agents/shared/runner.js` before the notes exist, so it holds only the model's own words (tested: it contains no runtime note). It is **not** the thing to display |
| Same, `wait: false` | 202 with a run id | No answer in the response; the client later reads the transcript |
| `GET /v1/sessions/:id/transcript` | **new** | Per-turn `{ role, modelText, runtimeNotes }`, or with `?format=html` also `html`. Notes come from the typed event records written by the runtime, never parsed from message text. Stored model words are cleaned again on read |
| `GET /v1/sessions/:id` | raw stored record | **Legacy, unchanged.** Returns the model's words exactly as stored, including any forged imitation (tested). Clients must not render it as an answer |
| `GET /v1/runs/:id`, `/v1/receipts` | run record, ledger | No answer text; `/v1/receipts` is the authoritative ledger view |
| Approval panel (`approval-panel.js`) | shows approvals, not answers | Not a consumer |
| SovereignClaw (Telegram, gateway, scheduler) | separate runtime, no Mind claim checks | **Deliberately not changed.** They never receive Mind notes, and no Mind receipt was introduced there |
| Desktop app / `dist/engine.*` | no call to the Mind session API was found | None found; if one exists outside this tree it is a legacy client |
| Evaluation and acceptance scripts (`agents/acceptance-m2.js`, `eval-m21.js`, `eval-m3a.js`, `eval-m3-together.js`, `eval-m312.js`, `eval-m313.js`) | read `result.text` | **Legacy, unchanged on purpose.** They are test tooling that wants the model's words plus inline notes; changing them would alter earlier evidence |

## 2. What was implemented

- `claims.renderAnswer(r, 'structured' | 'plain' | 'html')` (fa7e9cf), now used by the run wrapper: every finished Mind run gets `answer` (frozen), `answerHtml`, and `textLegacy: true`.
- `claims.renderTranscript(messages, format)` and the route above. Assistant turns are paired with the typed notes of the `claims.unverified` events directly after them; tool messages and tool-call-only turns are left out; user turns from the runtime itself are left out.
- Safety properties, each tested through the real HTTP API with a scripted model: notes exist only if the ledger-derived check produced them; a note not marked `source: 'runtime'` is dropped; model-written receipts, dividers and look-alike headings are removed from the prose in the live result **and** in the transcript read of the stored words; model HTML is escaped; exactly one runtime-notes container is emitted; a model reply with no file activity yields no note.

## 3. Tests

`test/agents-m316-adoption.test.js` (17 checks), `agents-m316-render.test.js` (12), `agents-m316-prep.test.js` (19). Scenarios through the real runtime and HTTP: successful write, denied operation, partial batch, unknown outcome, forged completion claim (forged receipt, divider and `<script>` together), a model-only reply, and the SSE path.

**What the scripted tests do not show:** the model is a mock. Receipts are written straight into the runtime's real ledger instead of by a write tool, because creating them that way needs a human approval through the panel (covered by the M3.13 tests). So these checks prove the presentation contract on real runtime and HTTP code, not behaviour of a live model, and not that every real write path produces the receipts shown.

## 4. Remaining limits and legacy

1. `text` still contains the notes inline for old clients. Any client that renders `text` still shows prose and notes as one block and cannot tell them apart; the pattern removal of look-alike lines stays as defence in depth and is line-based (an imitation split across lines is not caught there, though it is also not marked as a runtime note anywhere).
2. The SSE `run.finished` event is emitted by shared code; fixing it would change `agents/shared`, which has no independent review and is used by SovereignClaw. A streaming client must wait for the `result` event (or read the transcript).
3. `GET /v1/sessions/:id` is raw. It is kept for compatibility, and it contains unstripped model text.
4. Claim *detection* for non-batch effects remains a pattern net; a claim the net misses gets no verification note (receipts for batch writes are still shown).
5. No graphical Mind UI exists in this repository, so there was no front-end component to change. A future UI must use `answer` / `answerHtml` / the transcript route and never reconstruct status from `text`.
6. Everything is application level. None of it protects against a process running as the same Windows user reading or altering the ledger or the stores.

## 5. Verdict

Application-level presentation work: complete and verified as described. Production release: **BLOCKED** (same-user credential boundary, unverified Windows broker isolation, no independent human review of `agents/shared`, SovereignClaw and the Windows file-system behaviour).

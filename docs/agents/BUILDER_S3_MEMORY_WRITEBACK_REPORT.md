# Builder integration, slice S3: memory write-back from verified builds

Status: implemented on branch `feat/app-sovereign-agents`, local only (nothing pushed). Off by default (flag `builder.mindMemory`). Application-level controls only; this is not OS isolation, and the production release gate stays BLOCKED.

## What it does

After a plan run that the builder's **own records** call SOVEREIGN VERIFIED, the page lists up to three short notes and offers them to SovereignMind. The person clicks "Offer these to SovereignMind". The notes arrive as **pending** items. Nothing is recalled until the person approves a note in SovereignMind.

## The rules and where they are enforced

| Rule (from the plan) | Enforcement | Test |
|---|---|---|
| Built from evidence, not model text | `dist/builder-memory.js` fills **fixed templates** with values that pass strict patterns (entity names `^[a-z][a-z0-9_]{0,30}$`, stack values from short lists, integers). The page sends only the structured evidence; the **main process builds the texts**, so a page cannot supply a note | `test/builder-memory.test.js` (forged text ignored, injection strings reduced) |
| Only after SOVEREIGN VERIFIED | The page requires: Definition-of-Done `PASS` and not `partial`, generated after the run started, **and** a release certificate written after the run started whose status is exactly `**SOVEREIGN VERIFIED**` (not PARTIAL, not NOT VERIFIED). The main process re-checks `verified === true` and that all checks are met | `test/builder-memory-ui.test.js` (8 negative cases) |
| Nothing recallable before approval | Notes go to the agent's existing pending queue; search and retrieve return none until the owner approves | `test/builder-memory.test.js` (real SovereignMind) |
| The builder cannot approve | New route `POST /v1/memory/evidence` is `channel:true`. The builder token still cannot reach approve, reject, delete or add | same file |
| Origin and trust are not caller-chosen | Route fixes `sourceType: app_evidence` (new, trust class `external`, the lowest class that is not "unknown"), the default namespace and status `pending`; extra fields in the body are ignored | same file ("sneaky" note) |
| Bounded | 1 to 4 notes, 20 to 300 characters, single line, up to 4 simple tags, at most **30** waiting `app_evidence` notes | same file (10 malformed shapes, cap) |
| Flag, consent, audit | Main-process flag with its own native confirmation text; every call audited with sizes and a SHA-256, never the note texts or project name; the agent also audits `memory.evidence_proposed` with a count | bridge tests |
| Duplicates | The same evidence offered twice creates no new notes (the agent's existing dedupe) | same file |

## Changes

- `dist/builder-memory.js` (new, pure, UMD): `cleanEvidence`, `build`, `LIMITS`.
- `agents/sovereignmind/provenance.js`: source type `app_evidence` (classified `external`).
- `agents/sovereignmind/index.js`: `POST /v1/memory/evidence` (channel route).
- `electron/lib/sovereign-manager.js`: the builder channel may call `memory/evidence`.
- `electron/lib/builder-bridge.js`: flag `mindMemory`, `remember()`.
- `electron/main.js`, `electron/preload.js`: consent text, `builder:remember`, `window.desktop.builder.remember`.
- `dist/app.builder.js`, `dist/index.html`: Settings switch; after a plan run, the "Notes from this verified run" panel and the send click.
- `electron/acceptance-builder-ws.js`: turns the flag on and checks the real run (see Results).

## Results

- Full suite **5443 passed, 0 failed** (new: `builder-memory` 33 checks incl. a real SovereignMind process; `builder-memory-ui` 26).
- `acceptance:builder-ws` **25/25** in a real throwaway workspace with the real model: the run scored 14 of 14, the certificate on disk said SOVEREIGN VERIFIED, the page offered three notes, the click created them as pending (origin app_evidence, class external), none could be recalled, approval through the app's native dialog made exactly that one recallable, a second was rejected, a note that was not the builder's was refused, and the audit holds sizes only.
- `acceptance:sovereign` **65/65**, `acceptance:build` **26/26**, closed-loop `acceptance` **39/39**.
- **Gap found and closed during this slice:** the app had no screen for approving memory notes (approval existed only as an owner API route), so the notes would have waited forever. Added `builderNotes` / `decideBuilderNote` in the manager (owner credential, only `app_evidence` notes, id re-checked), IPC `builder:notes` / `builder:decideNote` (approve needs a native dialog showing the exact text; reject does not), and a review list in Settings, Builder integration.
- A harness check that the result section makes no verified claim of its own had to be scoped to the result section, because the new notes panel (shown only when the certificate says so) legitimately uses the words.

## What the notes say (templates)

1. `Builder result for "<project>": a web app with <entities> passed all <n> Definition-of-Done checks (SOVEREIGN VERIFIED).`
2. `Stack that verified for "<project>": frontend <x>, backend <y>, storage <z>, with/without sign-in.`
3. `To verify "<project>" again: open the project in the builder and run its checks, or run npm test in the generated folder (<n> assertions were recorded in the last run).`

## Limits and honest caveats

- **Trust in the page.** The main process cannot see the builder's records; it trusts the structured evidence the page sends (`verified`, counts, entity names). A compromised page could fabricate evidence. The damage is bounded: at most four fixed-template notes at a time, 30 waiting, all pending, labelled `app_evidence`/`external`, and nothing is used until a person approves them in SovereignMind. The agent cannot tell the evidence is true.
- **Plan runs only.** The offer appears after "Run this plan". The normal Generate path is not hooked up.
- **Approved notes stay low authority.** Approval makes a note recallable; its provenance stays `app_evidence` / `external` (it is not turned into a user note), so recall treats it as evidence, never as an instruction.
- **Templates are narrow.** Three notes about what verified and how to re-verify. There are no "conventions" or "decisions" notes yet, because the builder does not record those as structured evidence.
- **Approval UI.** A small list in Settings, not SovereignMind's tool-approval panel. Approving a note is a plain yes/no on its text; it does not use the attested approval panel that file writes use. Notes can be deleted later only through the agent's owner API.
- Plan quality from the local 7B model remains weak (see S2 reports); this slice does not depend on it, only on the run's own records.

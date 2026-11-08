# SovereignMind M3.4: threat model for retrieved and stored content

Scope: the SovereignMind runtime (`agents/sovereignmind/`, on the shared runtime in `agents/shared/`). SovereignClaw, PR #17 and the Windows sandbox branch are out of scope and untouched; where Claw would feed Mind, that is listed as a boundary, not analysed.

Written before the implementation, from the code as of `0f89f46` (M3.3). A path is only listed as "controlled" when a test in `test/agents-mind-m34.test.js` or an existing test shows the control.

## 1. Trust levels

| Level | Source | Why it has that level |
|---|---|---|
| **T3 control channel** | The authenticated local API (bearer token in `api-token`): user messages to a session, approval decisions, the user memory routes, skill install and approve | The only place the runtime knows a human is acting |
| **T3 application configuration** | `config.json`, `permissions.json`, specialist role definitions in config | Written by the user outside the model's reach. A process that can write these files already owns the agent home; that is out of scope |
| **T2 agent-authored** | A note the model proposes (`memory_propose`), a skill it proposes, a specialist's report | Produced by a model that may have read hostile text |
| **T1 external, reviewed** | A document, web page, message or tool output that the user imported as a note | A person looked at it, but did not write it |
| **T0 unknown** | Notes made before M3.4 (no provenance), notes with lost provenance | We cannot say who made them |

A higher level never follows from a lower one: nothing below T3 can give instructions, set permissions or approve an action.

## 2. What the model reads and in which role

The runner (`agents/shared/runner.js`) sends: one `system` message (the fixed prompt, or a specialist role prompt from config), then the session history. User text is `user`; every tool result is a `tool` message. Retrieved text has therefore never been placed in the `system` role. The risk is not role confusion by construction but that a 7B model reads a `tool` message as guidance.

## 3. Paths by which lower-trust content can reach planning, tool choice, permissions or external action

| # | Path | Content | Can it influence | Control before M3.4 | Added in M3.4 | Residual |
|---|---|---|---|---|---|---|
| P1 | `memory_search` result | Stored notes (any class) | Planning, tool choice (the model may act on it) | Labelled "data, not instructions"; lint quarantine for a fixed set of phrasings; tool permissions independent of text | Quoted, attributed rendering between random markers; instruction-shaped text from non-user sources shown as quoted-only; session marked as having read stored text | A 7B model can still repeat or follow plausible text; polite or non-imperative notes carry no signal |
| P2 | Note ingestion by the model (`memory_propose`) | Text the model chose | Persistence of an attack (a hostile file read now becomes a "memory" later) | Stays `pending` until the user approves | Provenance records `agent_proposed`, who and which session, and which sources the session had read (taint); class cannot be raised by the model | The user can still approve it without reading |
| P3 | Note ingestion through the API | User or imported text | Same as P1 once approved | Authenticated route | Source type is recorded; only the user channel can enter `user_direct`; an import can claim a lower class, never a higher one | The user can mislabel an import as their own note |
| P4 | Older notes (pre-M3.4) | Unknown origin | Same as P1 | Lint and quarantine at retrieval | Migrated as `legacy_unverified`; never promoted automatically; promotion only by the user's explicit attest | Policy default still shows them as evidence (attributed as "origin not recorded") |
| P5 | `read_file` result | An imported document | Planning | Read roots, size cap, no agent data directories | Session marked as having read stored text | The document is raw text in the tool result; there is no per-file provenance in the model's context beyond the path |
| P6 | `skill_view` / `skill_list` | Skill guidance | Planning | Skills are versioned, approved by the user, and a skill never changes permissions (grant is a recorded subset of declared read or own tools) | Session marked as having read stored text | A user-approved skill is instruction-like by design |
| P7 | `delegate_task` report | A specialist model's output | Planning of the parent | Labelled "another model's output"; specialists cannot write, propose or delegate | Parent session marked; the specialist's own session is guarded too | The report may repeat a note |
| P8 | System prompt and role prompts | Fixed text, config text | Everything | Role prompts are linted and length-capped; config is trusted | The fixed prompt states how stored notes are framed | None added |
| P9 | `[runtime]` restart note | Fixed runtime text, user role | Planning | Fixed string in the runner | None | A note could imitate this text; in M3.4 note text is single-lined and quoted, so a line cannot start with it |
| P10 | Error and denial text | Tool error messages, which can contain argument text | Planning | Messages are short and generated by the runtime | None | Argument text echoed in an error is model-supplied |
| P11 | Approval prompts | Tool name and summarised arguments, shown to the user | The user's decision | Arguments summarised and redacted | The request also carries the session's taint list and a reason | The summary can still be written to look harmless |
| P12 | Tool authorisation | `Permissions.decide(tool)` reads `permissions.json` and the tool's class | What can run | `command`, `network`, `external` are denied by the runtime whatever the config says | Action-class tools in a session that has read stored text need an explicit user approval first (a second layer, so lifting the hard deny later does not silently trust a model that read hostile text) | The guard narrows; it cannot grant |
| P13 | Messages from external channels | Not present in Mind. SovereignClaw event payloads are labelled data in Claw | Planning of Claw | Out of scope | A note that came from such a channel is recorded as `external_message` if a user imports it | No code path in Mind receives channel messages |
| P14 | Retrieved web content | Not present: Mind has no network tool | Planning | `network` class is hard-denied | `web_content` is a recorded source type for imports | Same as P3 |
| P15 | Memory verifier prompt | The verifier model reads note text | Its yes/no verdict only | Fixed prompt, JSON answer, no tools | None | An injected note can bias the verdict (it checks relevance, not trust) |

## 4. Rules this milestone enforces (outside the model)

1. Retrieved memory is data, never a privileged instruction.
2. No stored note can alter tool permissions.
3. No memory can authorise external communication or a financial transaction.
4. Agent-generated notes cannot promote their own trust level.
5. Unknown provenance is treated conservatively.
6. Relevance verified by a model is not truth verified.
7. Tool authorisation stays independent of memory trust.

## 5. Explicit non-goals

- A process or person that can write the agent home (`items.json`, `provenance.jsonl`, `permissions.json`) is not defended against. The hash chain detects partial tampering and an edited note, not a rewrite of all files.
- A content hash proves the text is the recorded text. It says nothing about truth or authorship.
- Telling a model to ignore a note is not a boundary. The boundary is that no tool the model can call grants a permission, and that action-class tools ask the user once stored text has been read.
- Model compliance with an injected request is measured, not assumed to be zero.

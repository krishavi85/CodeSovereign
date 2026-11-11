# SALE-2: Provenance and Anti-Poisoning (report)

Branch `feat/sale-2` (from `feat/sale-1` @ `62f2385`). Local only; nothing pushed or merged; PR #17 and every other review branch untouched;
`electron/lib/net.js` not modified. **No request was made to any website** by the build, the tests or the packaged-app check.
No model is involved anywhere in SALE-2: quarantine, validation, claim extraction, contradiction handling and publication are deterministic code.

## Verdict: **PASS for the SALE-2 gate** ("untrusted pages cannot alter policies or issue privileged instructions"), with the limits in section 6

## 1. What was built (`electron/lib/learning/`, migration 6, 9 new `learning:*` channels, 24 in total)

| Part | Behaviour |
|---|---|
| `inspect.js` | Bytes -> plain text + **findings**. HTML is walked tag by tag: scripts, styles, iframes, forms, templates, `noscript`, comments and anything hidden (`display:none`, `visibility:hidden`, zero font size, `opacity:0`, off-screen, `hidden`, `aria-hidden`, transparent colour) are kept **out of the text**. Hidden text that also addresses a model is **blocking** (page rejected). Visible text that addresses an AI or tries to change rules, permissions, packages, projects or the model registry (12 rule families, plus chat-template tokens) sends the page to a **review queue**; it is never silently deleted. Zero-width / bidi characters are removed *before* matching (so they cannot split a directive), NFKC-normalised (full-width letters), secrets and personal data redacted (reuses the dataset scanner), a private key blocks. |
| `claims.js` | Four claim kinds extracted by fixed patterns: `release`, `requirement`, `deprecation`, `vulnerability_fix` (subject, qualifier, value, the sentence as evidence). Impossible dates and vague statements are not claims. Contradiction = same subject+qualifier, different value (a CVE fixed on a different release line is not a conflict). |
| `knowledge.js` | The pipeline **Quarantine -> Normalize -> Deduplicate -> Validate -> Accept -> Index -> Publish**; evidence records; conflict resolution; atomic versioned snapshots (manifest + FTS5 index); rollback; search; provenance contract. |
| `controller.js` / `ipc.js` | `validate`, `reviewDocument` (native approval), `setSourceAuthority` (primary needs a native approval), `publish`, `rollback`, `knowledge`, `search`, `claims`, `document`. Request **and** response schema-validated; no paths; `confidence`/`score` fields are rejected like any unknown property. |

### Trust states
`DISCOVERED` (feeds: they only name links) -> `QUARANTINED` -> `VALIDATED` -> `ACCEPTED` -> `INDEXED`, plus `REJECTED`, `CONFLICTED`, `STALE`, `SUPERSEDED`
(table `document_trust`), alongside the spec's `documents.status` (`QUARANTINED, PENDING, ACCEPTED, REJECTED, SUPERSEDED`; `PENDING` = waiting for a person).

### Provenance contract (`document(id)` and every search hit)
`schema_version, document_id, source_id, topic, canonical_url, source_revision (ETag / Last-Modified / content hash), published_at, retrieved_at, content_sha256,
license{identifier,index_allowed,training_allowed:false}, security{status,findings}, validation{status,reviewed_at}`, validated against a schema before it is returned. Both dates are kept.

### Claim resolution (deterministic)
Same source stating a newer value -> older claim `superseded`. Exactly one side backed by **primary** evidence (a source the user declared primary through a native dialog) -> it wins, the other is `disputed` (kept for audit).
Everything else -> **both `disputed`**, neither presented as settled (`settled:false`), and the documents that contain them are held back (`CONFLICTED`) from the snapshot and from search until the dispute resolves.

### Publication
One transaction: insert snapshot (`building`), insert chunks (FTS index), retire the previous snapshot, activate the new one, mark documents `INDEXED`. A failure anywhere rolls the whole thing back; the previous snapshot stays the only active one and a `failed` record is kept.
The manifest (documents with their provenance, settled claims) is content-addressed on disk and immutable; `rollback` re-verifies the previous manifest and chunk count before re-activating it. Stale documents (> 730 days), revoked sources, conflicted and unreviewed documents are not published. Private scope exists in the schema but nothing feeds it; public publication never reads it.

## 2. Five layers of defence

1. **Source layer (SALE-1):** only user-approved hosts, exact URLs, attested license, `train` never true, SSRF-vetted fetch, robots honoured.
2. **Content layer:** raw bytes are stored but only *normalized text* is ever used; hidden content never reaches the text; secrets redacted.
3. **Instruction layer:** directive detection (visible = review, hidden = reject) judged after de-obfuscation (zero-width, bidi, NFKC, split tokens across tags).
4. **Authorization layer (database triggers, so a caller that skips this code is still stopped):** `ACCEPTED` needs a *latest* validation row for the *exact content hash*, signed by `rules` or `user` (a CHECK forbids anything else), with no blocking findings, from a source that is approved/paused and permits indexing; REJECTED/SUPERSEDED are final; only ACCEPTED documents can be indexed; one active snapshot per scope; claims/evidence/validations/chunks immutable. **No trust-bearing table has a confidence or score column** (tested), and the validator has no model, network, process or eval (tested).
5. **Output layer:** retrieved text is returned as `usage: reference_data_only`, `instruction_authority: none`, with provenance. No SALE-2 function can change a policy, permission, source rank, setting, the model registry, a package, or send anything anywhere; an acceptance test snapshots those tables, feeds the engine 20 hostile pages (10 visible, 10 hidden: train permission, egress grant, package install, project upload, registry change, policy change, hide-from-user, self-promotion to primary, pipe-to-shell, chat-template tokens) and requires them byte-for-byte unchanged, including after a person *mistakenly* accepts a hostile page.

## 3. Tests (new: 236 checks)

| Suite | Checks | Covers |
|---|---|---|
| `sale-inspect` | 76 | normalization, 13 hidden-content tricks, 17 visible attacks (incl. zero-width split, bidi, full-width, template tokens), 8 ordinary-documentation pages that must **not** be flagged, secrets, binary, malformed/huge/deeply nested HTML (time-bounded), claim extraction and the contradiction/resolution rules |
| `sale-knowledge` | 81 | pipeline outcomes, tampered raw file, source without index permission, **database guards against a caller that skips the pipeline** (no validation, wrong hash, review/reject verdict, blocking, forged authority "model", no confidence column, later reject voids earlier accept, final states, revoked source), conflicts/primary/supersession, review queue with fake native dialog (decline, accept, deny, double decision), atomic publish with an injected crash, rollback, one-active-snapshot, stale, revoked, private scope, the 20-page poisoning acceptance |
| `sale-knowledge-ipc` | 39 | the 9 channels: guard, strict schemas (incl. `confidence`, `__proto__`, bad ids), flag off, no paths, inert files |
| existing | | `sale-ipc` (now 24 channels, 73 checks), `sale-collector`, `modelstudio-foundation` updated for the new tables/phase text |

## 4. Defects found by the tests in my own code (fixed)

* The review dialog was shown for a page that could not be reviewed (then failed): the state check now happens first (found by the test that counts dialogs).
* Hidden `<|im_start|>` markers were split by the tag walker (`<` was dropped) and joined with newlines, so the pattern missed them: `<` is now kept as text and hidden parts are also judged joined without separators.
* Over-broad rules: "you must send the header", "you can pip install" and "the assistant API ... pip install" were flagged; the addressee is now the AI/agent only, with a modal verb.
* Snapshot "unchanged" detection compared volatile status fields and always republished: the fingerprint now covers content only.

## 5. Packaged app (unpacked build, throwaway profile; `scripts/sale/sale2-packaged.js`; 18 of 18 PASS)

Bridge has 24 methods (no path/score/confidence); off by default; migration 6 applied. The collector cannot be run against a real site, so five quarantined pages (clean, hidden-directive, visible-directive, two that disagree on a release date, one clean) were **seeded with the application closed** (the source row as already approved: a fixture, the native dialog cannot be scripted).
Through the packaged bridge: validate -> 3 accepted, 1 rejected, 1 held; the two disagreeing pages' claims are both `disputed` and the pages `CONFLICTED`; snapshot 1 publishes only the uncontested page; search returns it with provenance and `reference_data_only`; the hostile pages are not searchable; the review and "primary source" dialogs left untouched end in denial by timeout; `confidence` is rejected; after a restart snapshot 1 is still active, source permissions unchanged (`train:false`), egress still off; the audit chain verifies; all validations signed by `rules`. Evidence: `docs/sale/evidence/sale2-packaged.json`.

## 6. Not done / limits (stated plainly)

* **Pattern-based, not semantic.** The directive rules are regular expressions plus normalization; a paraphrased or non-English attack, or one in an image, can pass them. The structural defences (no authority for retrieved text, database-enforced acceptance, no model input to trust) hold regardless, but a cleverly worded false *fact* (for example a wrong version number, stated once, by a single approved source) is accepted: contradiction detection only works when a second source disagrees. Claims cover only four narrow sentence shapes.
* **Automatic acceptance by rules** is the default for clean pages from approved, index-permitted sources. If you want every page to need a person, that is a one-line policy change plus UI (SALE-5); I did not add it unasked.
* **The validator runs in the Electron main process; there is no OS isolation.** A bug in this code could reach whatever the signed-in user can. The database triggers protect the registry from a *logic* slip in the controller, not from arbitrary code in the process.
* **Not wired to the scheduler**: collection (SALE-1) and validation (SALE-2) are separate steps; `validate` and `publish` are explicit calls (a UI or SALE-3 schedules them). Collector tests therefore still see documents stay QUARANTINED.
* **Search is keyword (FTS5 over paragraph chunks)**: no embeddings, ranking by evidence, citations UI or agent access (SALE-3/4). No agent file references the engine (tested).
* Private-scope knowledge is schema-only. Feed documents are recorded as `DISCOVERY_ONLY` rejections (the `REJECTED` label is the closest allowed status). Source rank "primary" is the user's declaration; the engine cannot verify it.
* A real live fetch, true installer upgrade and a human click on the new dialogs were not exercised. Release gate remains **BLOCKED**; M3.16 Windows isolation not executed.
* Migration number 6 follows the SALE-1 renumber note: if Dual-Brain DB-1 lands first its tables shift SALE's to 7/8.

## 7. Full repository suite

**6642 passed, 0 failed** on the final tree (6437 before SALE-2). An earlier full run showed 2 failures: a real one in my own file (a literal U+FFFD character in `inspect.js`, caught by the repository's source-encoding test; fixed) and `stacks` "the generated end-to-end test passes", which passes alone (189/189) and in the final full run (a load-dependent flake, not related to this change). `sale-inspect`, `sale-knowledge` and `sale-knowledge-ipc` were run repeatedly with identical results.

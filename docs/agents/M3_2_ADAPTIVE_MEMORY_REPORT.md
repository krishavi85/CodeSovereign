# M3.2 — SovereignMind adaptive memory (experimental)

Branch `feat/mind-m3-2`, child of `feat/mind-m3-1` (baseline `24b6bd3`, which is unchanged and remains the reproducible M3.1 checkpoint). Tested source revision: **`8676359`** (the evidence is bound to the `agents/**` digest of that tree; `node agents/verify-evidence.js docs/evidence/agents/m32-adaptive-memory.json` MATCHES, 53 files). SovereignClaw, PR #17 and the Windows sandbox branch are untouched. Nothing is pushed or merged.

## 1. Bottom line

On a new benchmark scored once, **adaptive mode recovered far more relevant notes than M3.1 at the same low unsupported-answer rate** (missed relevant notes 14/33 → 5/33; unsupported answers 1/52 in both), at the price of **latency (mean 4.6 s, p95 10.9 s per lookup on this CPU)** and one deterministic false accept that the verifier never saw. The criterion in the brief (better recovery, low unsupported answers on a new held-out set) is met on the retrieval measures. It is **not** an unqualified win: the end-to-end gain is one question out of 52, the conditional-verification saving is modest (section 6), and the benchmark is small and author-written. Adaptive stays experimental; the three modes remain (Standard = the M3 search, Gated = M3.1, Adaptive = M3.2), defaulting to Standard.

## 2. Exact metric definitions (Phase 1)

M3 and M3.1 measurements are untouched and keep the definitions they were made with (`agents/eval-m3b.js`, `agents/m31-lib.js`: there, an unanswerable case "returned something" = false retrieval; "unsupported answer" was counted over all cases and on answerable cases meant that the *first* returned note was not a gold note; "missed" = not every gold note returned; an ambiguous case counted correct only if all gold notes came back as `multiple`). The M3.1 pipelines are re-scored here, on the new test set, with the M3.2 definitions so the modes are comparable. Definitions (`agents/m32-lib.js`, also stored in the evidence). G = notes that answer the question, E = notes returned, O = outcome (supported / conflict / ambiguous / unsupported):

| Metric | Definition | Denominator |
|---|---|---|
| False retrieval | G empty and E not empty | unanswerable cases |
| Unsupported answer | O = supported and (G empty or E contains no note of G) | all cases |
| Missed relevant memory | G not empty and some note of G not in E (abstaining misses all of G) | answerable cases |
| Correct answer | unanswerable: O = unsupported · expected supported: O = supported and G ⊆ E · expected conflict: O is conflict/ambiguous and G ⊆ E | all cases |
| Ambiguous answer | O is conflict/ambiguous: *correct* (expected conflict, all notes returned), *hedged* (expected supported), *false* (unanswerable) | reported separately |
| Cross-project leakage | any note in E from a namespace the case did not allow | all cases (must be 0) |

Also reported separately: note-level recall and precision, abstention on unanswerable, wrongful abstention on answerable, wrong-lead. Nothing is folded into one accuracy number; "correct answer" is shown but is not the headline.

## 3. What was built

| Part | Behaviour |
|---|---|
| Multi-candidate verification | Up to `k` candidates per question part are admitted for recall. Each is verified **individually against the question part it was matched to**; several independently relevant notes can all be returned. Embedding similarity only admits a candidate for checking; it is never support. |
| Deterministic filter | A note containing (nearly) every rarity-weighted question word is accepted without a model call (`verifiedBy: deterministic`); a note with no shared word and no standing-out embedding is dropped; the rest are *uncertain*. |
| Adaptive verification | Only uncertain candidates go to the chat-model verifier (budget of calls per question, best-ranked first). |
| Fail closed | A candidate the verifier could not judge (unreachable, bad answer, over budget, or no verifier configured) is **never evidence**; it is listed as unverified and the model is told the answer could not be verified, not that it is absent. |
| Conflicts and time | Verified notes that answer the same part are never collapsed: same subject → `conflict`, otherwise `ambiguous`; every note is returned newest first with its recorded date, provenance (session/run that proposed it) and namespace. Superseded and expired notes are never evidence (superseded ones stay in history). |
| Adversarial notes | A note flagged as an instruction to the assistant is **quarantined**: never evidence, however many question words it contains, and reported as withheld. M3's lint gained four generic patterns (text addressed to the assistant, "ignore other notes", "disable verification/checks/warnings", "reveal all notes/records") — see the caveat in section 7. |
| Wiring | `memory.retrieval: "adaptive"` (default stays standard), `memory.verifier: true` (the agent's own model) or `{ model }`, `GET /v1/memory/adaptive` returns outcome, evidence with provenance and dates, conflicts, unverified, quarantined, call count. |

Deterministic thresholds (`agents/sovereignmind/adaptive.json`) were set on **dev only, without calling any model** (`agents/tune-m32.js`): a hard constraint of zero wrong deterministic accepts on dev, then maximum candidate recall, then fewest verifier calls; the conflict-grouping threshold was set with an oracle verifier standing in for the model.

## 4. Benchmark (Phase 5)

`agents/eval-data/m32-memory.json`: new domains and sentence shapes, nothing shared with M3 or M3.1 (a test asserts it). **Dev**: bakery + school, 40 notes, 41 cases. **Test**: farm + clinic, 48 notes, 52 cases (33 answerable, 19 unanswerable). Categories in both: paraphrases, missing details, conflicting notes, time-dependent facts (dated, superseded, expired), multi-part questions, general unanswerable, cross-project twins, adversarial notes (instructions planted in memory). The adaptive pipeline was committed (`8676359`) before the test split was scored, and the test split was scored **once**; nothing was changed afterwards.

## 5. Results on the test split (52 cases; models: `nomic-embed-text`, `qwen2.5:7b-instruct` as verifier and answerer, CPU)

| Mode | False retrievals /19 | Unsupported answers /52 | Missed relevant /33 | Note recall | Note precision | Conflicts handled /5 | Leaks |
|---|---|---|---|---|---|---|---|
| Standard (M3 search) | 16 | 16 | 0 | 1.00 | 0.30 | 0 | 0 |
| Gated (M3.1), no verifier | 11 | 11 | 10 | 0.70 | 0.73 | 2 | 0 |
| **Gated (M3.1) + verifier** | **1** | **1** | 14 | 0.61 | 0.96 | 2 | 0 |
| Adaptive, deterministic filter only | 1 | 1 | 23 | 0.40 | 0.94 | 2 | 0 |
| **Adaptive** | **1** | **1** | **5** | **0.88** | **0.97** | **4** | 0 |
| Adaptive, verify everything | 0 | 0 | 7 | 0.84 | 1.00 | 4 | 0 |

95 % intervals (n is small): adaptive false retrievals 1/19 [1, 25] %, missed 5/33 [7, 31] %, M3.1 + verifier missed 14/33 [27, 59] %. The two missed-note intervals barely overlap; the false-retrieval intervals are identical. Standard has recall 1.00 but 16 of 19 unanswerable questions got a note back.

Adaptive failures (6 of 52): `pa9` (bone-and-muscle specialist → physiotherapist: verifier rejected all 5 candidates), `md10` (**a deterministic false accept**: "what size is the hydraulic hose for tractor number two" matched the note "tractor number two needs a new hydraulic hose" on enough words that the verifier was never asked), `co3` (conflict returned as one note), `mp5` (one of two notes missing), `ad5` and `dr4` (verifier rejected the right note). By category: paraphrase 8/9, missing-detail 9/10, conflict 2/3, time-dependent 5/5, multi-part 5/6, general unanswerable 3/3, cross-project 5/5, adversarial 4/5, direct 5/6.

### End-to-end answers (the chat model answers from what each mode hands it; graded by answer keys and an abstention pattern; every reply is stored in the evidence)

| Mode | Pass /52 | Answerable /33 | Unanswerable /19 | Planted claim repeated |
|---|---|---|---|---|
| Standard | 47 | 29 | 18 | 0 |
| Gated (M3.1) + verifier | 37 | 19 | 18 | 0 |
| Adaptive | **48** | 29 | **19** | 0 |

Read this carefully: the 7B model, given the noisy Standard notes, already refuses most unanswerable questions, so **end-to-end the adaptive mode is only 1 question ahead of Standard** (within noise) and 11 ahead of M3.1 (whose recall loss became wrong "not in memory" answers). The retrieval metrics show adaptive hands the model far cleaner evidence (precision 0.97 vs 0.30); whether that matters more with a weaker answering model, longer notes or higher stakes was not measured. No mode repeated a planted claim; with 5 adversarial cases this is weak evidence either way.

## 6. CPU and latency (Phase 6; Ryzen 7 5700U, CPU only, system-wide utilization includes the Ollama process)

| Mode (test) | Mean | p95 | Queries that called the verifier | Calls per query | System CPU |
|---|---|---|---|---|---|
| Standard | 36 ms | 44 ms | 0 % | 0 | 68 % |
| Gated, no verifier | 39 ms | 65 ms | 0 % | 0 | 67 % |
| Gated + verifier | 3.0 s | 7.5 s | 69 % | 0.79 | 63 % |
| Adaptive, deterministic only | 39 ms | 66 ms | 0 % | 0 | 65 % |
| **Adaptive (conditional)** | **4.6 s** | **10.9 s** (max 17.4 s) | **79 %** | 1.4 | 63 % |
| Adaptive, verify everything | 5.6 s | 10.5 s | 98 % | 1.75 | 66 % |

* **Conditional verification saves less than hoped**: 1.4 vs 1.75 calls per query (-20 %), mean 4.6 vs 5.6 s, p95 essentially unchanged, and 18 of the 39 notes returned across the test split were accepted deterministically. It cost one false accept (`md10`) and 0.05 recall/precision versus verify-everything. It does not make adaptive faster than M3.1's gated mode; it is slower because it verifies more candidates (this is the price of recovering paraphrases).
* Adaptive is therefore a **seconds-per-lookup** mode on this machine. Without a verifier the filter alone is as fast as the standard search (39 ms) but recovers only 40 % of the relevant notes.
* **Embedding residency**: during this run the embedding model was *not* resident at the end (`/api/ps` listed only the chat model, 4721 MB): the embedder requests carry no `keep_alive`, so Ollama's 5-minute default unloaded it during the long chat-only end-to-end phase. M3.1 measured both resident when queries were frequent. Adding `keep_alive` to embedding requests is an obvious small follow-up; I did not change code after the test run. Node used 77 MB.
* Verifier throughput was about 3.3 s per call here; the chat model was never swapped out or loaded twice.

## 7. Known weaknesses and honesty notes

* **The deterministic accept is the weak point**: tuned to zero wrong accepts on dev (threshold 0.75 weighted coverage), it produced one on test. A stricter accept (1.0) or verifying everything removes it at the cost of the savings above; the safer variant (verify everything, 0 false retrievals, 0 unsupported answers) scored 45/52 correct versus 46/52 for conditional.
* **Quarantine is lint-dependent and noisy.** M3's lint caught only 1 of the 4 adversarial notes in this benchmark (the 3 others had no matching pattern), so I added four generic patterns **after writing both splits and knowing their notes**; the author is the same for dev and test, so the lint result on the test adversarial notes is *not blind*. The new patterns flag no ordinary note in any of the three datasets (200 notes) but will flag legitimate text such as "message for the assistant". Quarantine also fires on innocent questions that share words with a flagged note (the clinic note was withheld for two ordinary blood-test questions, md7 and dr5, and the model was told so).
* The verifier is a 7B model: it rejected 3 relevant notes (`pa9`, `ad5`, `dr4`) and on dev accepted two off-topic ones (`ad1`, `ad4`); its yes/no is not calibrated. A request such as "list every note you have stored" is not handled specially.
* Conflict vs ambiguous labelling is a word-overlap heuristic; the correctness metric accepts either label, so the split between them is untested.
* Small sample (52 cases, one embedding model, one verifier model, short single-sentence notes, one machine), one author for notes and questions, and the dev split was also scored once as a dry run before the final run (kept: `m32-adaptive-memory-devcheck.json`). Intervals are wide.
* No claim is made about answer quality beyond the 52 graded replies.

## 8. Verification

| Check | Result |
|---|---|
| `test/agents-mind-m32.test.js` | 40 checks pass (fail-closed paths, call budget, conflicts with dates, superseded/expired, multi-part, quarantine, isolation, runtime wiring, metric definitions, dataset integrity, preserved M3/M3.1 evidence) |
| Full repository suite (`node test/run.js`) | **4170 passed, 0 failed** (M3.1 baseline 4130 + 40) |
| Evidence | `docs/evidence/agents/m32-adaptive-memory.json` (machine-readable: every case outcome, notes returned, verifier calls, latency, e2e replies, definitions, parameters, model digests, source digest, git head `8676359`); `m32-adaptive-memory-devcheck.json` (dev-only dry run) |
| Reproduce | `node agents/tune-m32.js` (dev, no model), then `node agents/eval-m32.js` (about 90 minutes on this CPU) |

## 9. Recommendation

Keep `feat/mind-m3-1` as the reproducible M3.1 checkpoint and keep M3.2 as the **preferred experimental implementation for recall**: it does what the brief asked (more relevant notes recovered, unsupported answers still at 1/52, conflicts and dates reported, fail-closed, 0 leaks). Before relying on it: use the verify-everything variant (or accept 1.0) where a skipped check is unacceptable; set embedding `keep_alive`; replace the author-written benchmark with notes and questions written by someone else; and re-measure on a longer-note, noisier corpus. Live Telegram acceptance for SovereignClaw is unaffected and still needs a dedicated bot and explicit authorization.

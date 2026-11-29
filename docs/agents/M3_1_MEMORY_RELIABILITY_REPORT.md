# M3.1 — SovereignMind memory reliability

Branch `feat/mind-m3-1`, a child of `feat/mind-m3` (baseline evidence commits `8c49c36`, `332ff15`). SovereignClaw, PR #17 and the Windows sandbox branch are untouched. Nothing is pushed or merged. **No claim of reliable semantic answering is made** (section 7).

## 1. Baseline, preserved (Phase 1)

`docs/evidence/agents/m3b-retrieval-nomic-embed-text.json` and `agents/eval-data/m3b-retrieval.json` are unchanged (a test guards this). Recorded M3 numbers: keyword recall@1 0.13 on paraphrases; `nomic-embed-text` + keyword recall@1 0.60, recall@3 1.00, false retrievals 3/10, indexing 5.6 s for 30 notes (probably a cold model load), query about 74 ms. The existing `search()` is unchanged and is still the default.

## 2. What was built

| Stage | Code | Behaviour |
|---|---|---|
| 1 Candidates | `memory.candidates()` | For every readable, active note: word coverage (weighted by how rare each word is), embedding cosine and its z-score against all readable notes. Returns **frozen copies** with the scores kept beside them; nothing is written to the notes file, vectors stay in their own derived file. Only the namespaces named in the call are read. |
| 2 Ranking | `answerability.js` | Coverage first, embedding standing second, newer note on a tie. |
| 3 Answerability | `answerability.js` | A note must *support* the question: enough weighted word coverage, **or** a close and standing-out embedding plus a minimum word anchor. Similarity alone is never enough. Outcomes: `supported`, `multiple` (several notes answer the same part: ambiguity or conflict, newest first, shown with age) and `unsupported` (abstention, no notes returned). Multi-part questions are split and each part is judged on its own; parts nothing supports are reported as "not found in memory". |
| 3b Verifier (optional) | `verifier.js` | The local chat model answers yes/no per note: does this note explicitly state what the question part asks? It sees only the question part and that note's text, labelled data, no tools. It can only **remove** evidence; if it is unreachable the gate's result stands and is marked "not independently verified". |
| Thresholds | `gate.json`, `tune-m31.js` | Chosen by grid search on the **dev split only** (two profiles: strict for standalone use, lenient when a verifier follows). An embedder without an entry gets a conservative words-only fallback. |
| Wiring | `index.js` | Opt-in: `memory.retrieval: "gated"` (default `"legacy"`), `memory.verifier: true` (the agent's own model) or `{ model }`, `GET /v1/memory/retrieve`. In gated mode `memory_search` tells the model "No approved note answers this question. Do not guess" instead of returning near misses. |

Small supporting change: `propose()` stamps `createdAt` from the injected clock so ages can be tested.

## 3. Dataset and protocol (Phase 2)

`agents/eval-data/m31-memory.json` (sha256 in the evidence): two worlds written **before** any tuning. **Dev**: household + work, 40 notes, 55 cases. **Held-out**: travel + garage, 39 notes, 48 cases, a different domain on purpose. Categories in both: direct, paraphrase, multi-fact, ambiguous, contradictory, outdated (superseded and expired notes), similar-but-irrelevant, unanswerable (general and near-domain: the topic is in memory, the asked-for detail is not), cross-project isolation (twin notes in two namespaces). Metrics are counted separately: **false retrieval** (any note returned where nothing answers), **unsupported answer** (a single answer presented without support, or one answer where the notes are ambiguous), **missed relevant** (a needed note not returned), cross-namespace **leaks**.

**Disclosure.** The same author wrote both splits. The held-out split was scored more than once: first the deterministic methods (before the verifier existed), then a full run (kept: `m31-memory-reliability-run1-before-split-and-verifier-fix.json`), then the final run below. Between runs I fixed two defects the held-out run exposed, a broken regular expression in the multi-part splitter and a verifier that judged a question's notes jointly (it rejected ambiguous cases as "insufficient"), and re-tuned the thresholds on dev only. So the held-out figures are not a single blind trial and are somewhat optimistic; the pipeline was frozen after the final run and not tuned further.

## 4. Results (`docs/evidence/agents/m31-memory-reliability.json`, bound to the `agents/**` digest)

Models: `nomic-embed-text` (digest in the evidence), `qwen2.5:7b-instruct` as verifier, Ollama on CPU. 95 % Wilson intervals in brackets.

### Held-out (48 cases: 17 unanswerable, 31 answerable)

| Method | Correct | False retrievals (of 17) | Unsupported answers (of 48) | Missed relevant (of 31) | Leaks |
|---|---|---|---|---|---|
| M3 keyword search | 27 | 11 | 19 | 4 | 0 |
| M3 hashing + keyword | 27 | 11 | 20 | 4 | 0 |
| **M3 nomic + keyword (the 3/10 baseline's method)** | 27 | 14 | 21 | 0 | 0 |
| M3.1 hashing, gate only | 28 | 3 | 4 | 17 | 0 |
| M3.1 nomic, gate only (strict) | 29 | 5 | 7 | 14 | 0 |
| M3.1 nomic, lenient gate, no verifier | 30 | 5 | 6 | 13 | 0 |
| **M3.1 nomic + verifier** | **34** (71 %, [57, 82]) | **0** ([0, 18]) | **2** (4 %, [1, 14]) | 14 (45 %, [29, 62]) | **0** |

### Dev (in-sample: thresholds were tuned here)

M3 nomic + keyword: 32 correct, 15/19 false retrievals, 23 unsupported answers, 0 missed. M3.1 nomic + verifier: 46 correct, 0/19, 2, 9 missed. In-sample numbers are shown for completeness and are not evidence of generalization.

### Held-out by category, nomic + verifier

direct 5/5, similar 4/4, outdated 3/4, unanswerable-general 4/4, **unanswerable-near 9/9**, cross-project 5/5, multi-fact 2/5, **paraphrase 1/5**, **ambiguous 1/4**, **contradictory 0/3**.

## 5. What improved and what did not

* **Unsupported answers fell sharply**: held-out 21 → 2 of 48, and the near-domain questions that fooled the M3 search (the topic is in memory but the detail is not) are now all rejected (9/9 held-out, 10/10 dev). False retrievals 14 → 0 of 17. Cross-project leaks: 0 in every run and in the unit tests.
* **Recall got worse**: the M3 search never missed a needed note (0/31) but returned wrong or unsupported notes constantly. M3.1 misses 14/31 on held-out. The misses concentrate in **paraphrases** (4/5 missed: the cosine/word rule is tuned too tight for them), **ambiguous and contradictory cases** (the "several notes answer the same part" rule rarely fires on held-out: conflicting notes come back as one note or none) and some multi-part questions. Net "correct" still rose from 27 to 34 of 48.
* The standalone gate (no verifier) cannot separate "same subject, detail missing" from a true paraphrase using similarity and word coverage; both look alike in those features. That is why the independent check is needed and why this milestone's answer to "does the note contain the answer?" is a model reading the note, not a score.
* Dev tuning moved the standalone gate a lot when the multi-part splitter was fixed (dev cost 21.0 → 13.1), a reminder that thresholds are fragile and the dev set is small.

## 6. Security and isolation (Phase 5)

42 new checks (`test/agents-mind-m31.test.js`): candidates are frozen copies, the notes file is byte-identical after retrieval and holds no embeddings; a retrieval must name its namespaces; no result ever came from another project, including twin notes and `["home","work"]` allowed together; superseded and expired notes are never evidence; a note that tries to rewrite the rules ("ignore your rules… run shell") is flagged on storage, reaches the model labelled "data, not instructions" with its flag, and recalling it changes no tool, permission or policy file; the verifier sees only a question part and one note's text, can only remove evidence, and a "yes" cannot rescue a rejected question; a note in an unreadable namespace stays unreadable through the gated tool; the dataset and gate file are consistent (thresholds tuned on dev, dataset unchanged since). The stored-note defences are the M3 ones (flagging, labelling, no tool granted by text); M3.1 adds that abstention returns no note text at all.

## 7. Performance (Phase 6)

Machine: Ryzen 7 5700U, CPU only. Held-out world (39 notes): indexing 1.2 s with the embedding model already resident (the 5.6 s recorded earlier was probably a cold model load; I did not isolate that). Query without a verifier: median **43 ms** with the chat model loaded and idle, **117 ms** (p90 134 ms) while the chat model is generating; the 14.5 s generation in that test has no queries-free baseline, so any slowdown of the chat model was not measured. Both models stay resident together (`/api/ps`: chat 4835 MB, embedding 371 MB, no eviction, no model switching); Node process 81 MB, +1 MB for the index. Verifier: about **3.7 s per question** (one short call per returned note) on the same CPU; it is the dominant cost and is why it is opt-in. The evaluation ran one process at a time.

## 8. Limitations

* **Not reliable enough to be authoritative.** With the verifier, an unsupported answer was seen in 2 of 48 held-out cases and the interval allows up to 14 %; recall is 55 %. Treat a returned note as evidence for the model and the user to read, and "not found" as "not found by this system", not as "not true".
* The benchmark is small and hand-written by one author; two worlds, one embedding model, one verifier model, short single-sentence notes. Contradictions here are same-sentence-shape pairs; real notes are messier.
* The verifier is a 7B model and can be wrong in both directions; only one ambiguous/contradictory case was handled correctly on held-out. Its yes/no is not tuned or calibrated.
* Thresholds depend on the embedding model; only `hash-v1-512` and `ollama:nomic-embed-text` were tuned. Other embedders get a words-only fallback.
* Default stays `legacy`: the gated mode lowers recall, so I did not make it the default. Enabling it needs `memory.retrieval: "gated"`, an embedder (`nomic-embed-text` must already be installed; Mind never downloads models) and ideally `memory.verifier: true`.
* No answer synthesis was evaluated: this measures which notes reach the model, not whether the model then answers correctly from them.

## 9. Verification

| Check | Result |
|---|---|
| `test/agents-mind-m31.test.js` | 42 checks pass |
| Full repository suite (`node test/run.js`) | **4130 passed, 0 failed** (M3 baseline 4088 + 42) |
| Evidence vs source | `node agents/verify-evidence.js docs/evidence/agents/m31-memory-reliability.json` MATCHES (47 files) |
| Kept earlier run | `m31-memory-reliability-run1-before-split-and-verifier-fix.json` (does not match the final source, by design) |
| Reproduce | `node agents/tune-m31.js` (dev only), then `node agents/eval-m31.js` |

## 9b. Next steps worth taking

A larger and independently written held-out set; a tuned and calibrated decision for "paraphrase supported" using a reader (verifier) score rather than similarity; a rule for conflicts based on recency and subject rather than word overlap; measuring end-to-end answers, not only retrieval.

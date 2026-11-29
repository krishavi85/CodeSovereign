# SALE-0: compatibility and security audit for the Sovereign Autonomous Learning Engine

Branch `feat/sale-0` (from `feat/dual-brain-db0` @ `a29bed2`, which contains Model Studio PR 1 to 3.1 and the DB-0 audit). Local only;
nothing pushed or merged; PR #17 and every other review branch were read, not modified. SALE-0 adds this document and one read-only
probe (`scripts/sale/sale0-probe.js`, evidence `docs/sale/evidence/sale0-probe.json`). **No internet request was made, no model was
downloaded, nothing was installed or scheduled.** Verdict scale: PASS / CONDITIONAL PASS / BLOCKED.

## Verdict: **PASS for the SALE-0 gate**, with five findings that SALE-1 must address first (section 7)

Gate: "no regression to existing IPC, command or agent permissions": no product code changed; full suite re-run (section 8).

## 1. Repository state

Same as DB-0 (see `docs/dual-brain/DB0_COMPATIBILITY.md`): PR #17 is open and its tip is already an ancestor of this branch; the OS
sandbox exists only on the unmerged `security/os-command-sandbox`; M3.16 Windows isolation is NOT EXECUTED. The spec describes the public
`main`; the working branch is far ahead (SovereignMind/SovereignClaw runtimes, Model Studio). Dual-Brain (DB-1 onward) is **not yet built**:
DB-1 was approved and is queued on branch `feat/dual-brain-db1` (empty so far).

## 2. Spec vs. what exists

| Spec item | Reality | Consequence |
|---|---|---|
| `electron/lib/aihost.js` model discovery | exists (Ollama on 127.0.0.1:11434 etc.); no memory/lease logic | embeddings must go through the Dual-Brain compute lease (DB-3), not call Ollama ad hoc |
| `dist/app.chat.agent.js` "read-only knowledge retrieval" | `CSChatAgent` has a **fixed six-tool set** (`list_dir`, `read_file`, `grep`, `get_problems`, `write_file` proposal, `run_command` approval) | a retrieval tool is a **new tool** that puts untrusted text into the model context: needs its own capability policy and injection handling; not a free extension |
| SovereignMind / SovereignClaw adapters | independent processes with their own data folders; SovereignMind already has memory with a threat model (`docs/agents/M3_4_THREAT_MODEL.md`, `M3_5_TRUSTED_EVIDENCE_REPORT.md`) | SALE knowledge must stay a **separate scope** from agent memory; reuse the memory-trust lessons |
| Weekly scheduler | SovereignClaw has a persistent scheduler (`agents/sovereignclaw/scheduler.js`: durable queue, overlap skip, catch-up policy) and `cron.js` (five fields) in the **machine's local time, no timezone parameter** | the spec's fixed `America/Paramaribo` needs timezone-aware next-run logic (section 5) |
| Python ingestion worker "to avoid a native SQLite binding" | **Not needed**: `node:sqlite` (built into Node/Electron) has FTS5 (section 3) | keep ingestion in Node; fewer moving parts and no Python dependency |
| Hardened fetcher | `electron/lib/net.js` already pins the DNS answer, blocks private/link-local, same-host redirects only, 2 MiB body cap, timeout (used by `net:fetch`, behind a user confirmation) | reuse the approach, but see the **gaps** in section 4 |
| Quarantine / secrets / injection markers | `dataset/scan.js` (typed secret + PII redaction, injection markers) and `dataset/license.js` from the Dataset Factory | reuse for content quarantine; injection markers will false-positive on security documentation (needs a review queue) |
| Immutable versioned snapshots | Dataset Factory manifests (content root, self-hash, registry copy, atomic publish) | same pattern for knowledge snapshots |
| Source approvals, training-candidate approvals | Model Studio approvals + fail-closed native dialog; per-example `permission_scope`; dataset import for `chat_sft` | reuse; `train` defaults to false = scope `eval_only`/none |
| With/without-RAG benchmark | `scripts/eval-agent.js` + hidden tests | reuse in SALE-7 |

## 3. Measured on this host

| Check | Result |
|---|---|
| SQLite FTS5 via `node:sqlite` (Node 24.22) | **works** (SQLite 3.53.4): external-content table, the three sync triggers, `bm25`, update/delete consistency, `integrity-check` ok |
| ...inside the **Electron 43.6.0 main process** | **works** (same SQLite 3.53.4) |
| ...Python 3.15.0 `sqlite3` | works (not needed) |
| **Raw FTS returns quarantined text**: a query for an injected string returned a `QUARANTINED` row | the **query layer must join `documents` and enforce `ACCEPTED`**, exactly as the spec says; this is a mandatory test, not an assumption |
| Ollama `/api/embed` with the already-installed `nomic-embed-text` | works: batch of 4 in 641 ms cold, 34 ms warm for one; 768 dimensions; related pair cosine 0.80 vs unrelated 0.34; `keep_alive: 0` unload confirmed by `/api/ps` |
| `embeddinggemma` | **not installed**; not downloaded (listing: 622 MB, 300M parameters, **context 2K**) |
| Time zone | Suriname is UTC-3 all year (offsets sampled across 12 months: one value); the machine is also on UTC-3 now; next Sunday 09:00 = **2026-11-15T12:00:00Z** |

## 4. Network boundary audit: gaps in the existing SSRF helper

`electron/lib/net.js#isPrivateHost` was unit-probed against 24 addresses. It correctly blocks loopback, RFC 1918, link-local (including
`169.254.169.254`), `::1`, `fe80::`, `fc00::/7`, `0.0.0.0`, CGNAT and IPv4-mapped IPv6. It treats these as **public** (not blocked):

`192.0.0.1` (IETF protocol assignments), `198.18.0.1` (benchmarking), `224.0.0.1` (multicast), `255.255.255.255` (broadcast),
`64:ff9b::a00:1` (**NAT64 form of 10.0.0.1**: a real private-address bypass where NAT64 is present), `2001:db8::1` (documentation).

Not changed here: `net.js` belongs to the PR #17 security surface and is only used behind a user confirmation. SALE needs an **own, stricter
validator** (SALE-1) with tests for every row above, applied to the pinned address of every hop, and it must also cover what `net.js` does not:
robots.txt (RFC 9309), a content-type allowlist, per-source size limits, a total download budget, request-rate limits and no cookies/credentials.

## 5. Scheduler audit

* Existing: persistent, overlap-skipping, `catchUp` policy, but local-time cron.
* Needed: next-run computed in `America/Paramaribo` (verified arithmetic above), a persistent run record in the registry (no duplicate after
  restart), one catch-up run on next start, `skip_if_active`, pause, manual run, per-source retry, a separate on-demand security advisory refresh.
* The spec's "Sunday 09:00 to 11:00" slots are a budget, not a promise; CPU embedding is cheap (above) but claim analysis with a 20B model is not.

## 6. External claims

| Claim | Status |
|---|---|
| Ollama `/api/embed`: batch input, normalised vectors | **Verified** (Ollama embeddings doc page, and measured here) |
| EmbeddingGemma on Ollama ~622 MB | **Verified** (listing: 622MB, 300M, 2K context). Context 2K is smaller than the "500 to 800 tokens plus overlap" chunk plan allows only if chunks stay well under 2K: fine, but query + passage must too |
| FTS5 external-content needs insert/update/delete triggers | **Verified empirically** (probe) |
| OSV API for structured vulnerability queries | **Verified** (endpoints `/v1/query`, `/v1/querybatch`, `/v1/vulns/{id}`; no stated limit except a 32 MiB response cap over HTTP/1.1) |
| RFC 9309 robots protocol, OWASP LLM01, NIST GenAI profile, Hugging Face PEFT | **Not re-read in this audit**; cited by the spec, treated as unverified until SALE-1/2 implements against them |
| "EmbeddingGemma embeddings are generated locally without an external service" | true for the Ollama path (measured with another model); EmbeddingGemma itself not run |
| "No mandatory paid APIs" | OSV, RSS/Atom and release endpoints are free; not exercised here |

## 7. Findings that SALE-1 must act on (none blocks SALE-0)

1. **Stricter SSRF validator** (section 4): six concrete address classes; do not edit `net.js` while PR #17 is open.
2. **Licenses**: the provenance contract defaults a document to `UNKNOWN` with `index_allowed: false`. Most documentation sites expose no machine-readable
   license, so an auto-detector would reject nearly everything. The workable design is a **per-source license attestation recorded when the user approves
   the source** (with the site's terms URL), never inferred by a model.
3. **Injection markers will flag legitimate security documentation** (OWASP pages discuss exactly those phrases): quarantine must be a *review queue*, not silent deletion or silent acceptance.
4. **First network egress in this product**: Model Studio has none. The fetcher is the highest-risk component and there is **no OS sandbox**; any "isolated fetcher" statement is application-level only.
   SALE-1 tests must use a local test HTTP server; the **first live fetch of a real site needs your explicit approval**.
5. **Dependencies on Dual-Brain**: embeddings and claim analysis must run under the shared compute lease (DB-3); SALE-1 and SALE-2 (no model calls) do not depend on it.

## 8. Baseline

Full repository suite after adding this document and the probe: **6105 passed, 0 failed**, identical to the baseline (nothing else running). No IPC, command-policy or agent-permission code was touched.

## 9. Suggested order

DB-1 (queued, approved) -> SALE-1 (collector, deterministic, local test server only) -> SALE-2 -> DB-2/DB-3 (needs model downloads, your approval) -> SALE-3 (EmbeddingGemma download 622 MB needs approval)
-> SALE-4 to SALE-7. SALE-1 and DB-1 are independent and could run in either order.

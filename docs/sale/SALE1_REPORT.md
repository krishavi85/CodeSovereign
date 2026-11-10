# SALE-1: Source Registry and Collector (report)

Branch `feat/sale-1` (from `feat/sale-0` @ `7502ebb`). Local only; nothing pushed or merged; PR #17 and every other review branch untouched;
`electron/lib/net.js` (the PR #17 SSRF surface) **not modified**. **No request was made to any website** by the build, the tests or the packaged-app check.
SALE-1 only **collects**: every document is stored quarantined; nothing is indexed, embedded, summarised, ranked or shown to any agent.

## Verdict: **PASS for the SALE-1 gate** ("approved sources update successfully; unsafe or unauthorized sources cannot be fetched"), with one explicit gap

Gap: a collection from a **real** website over real TLS and public DNS was not run, because that first live fetch needs your approval and the production
fetcher refuses http/loopback. What stands in for it: a real TLS handshake against a local server with a throwaway certificate, and the packaged-app
refusal paths (section 4).

## 1. What was built (`electron/lib/learning/`, migration 5, 15 `learning:*` channels, `window.desktop.learning`)

| Part | Behaviour |
|---|---|
| `ssrf.js` | Usable only if the address is **global unicast**. Every IANA special-purpose block is refused; addresses that embed IPv4 (mapped, NAT64) are judged by the embedded address; 6to4, Teredo and documentation ranges refused. Closes all **six** gaps SALE-0 measured in the older helper. Production accepts https, a DNS name, port 443 only; IP literals, `localhost`, `.local`/`.internal`, single-label names and URL credentials refused. |
| `fetcher.js` | One kind of request: unauthenticated, cookie-less GET. DNS resolved **once per hop**, every address vetted, connection pinned to it (rebinding cannot change the destination); manual same-host redirects (max 3, each re-vetted, no downgrade); bounded stream (Content-Length pre-check, cut-off at the cap), gzip decoded under a decoded-size cap (bombs), content-type allow-list, fixed generic headers (no cookie/auth/referer/origin, nothing about the user), TLS verified by default. |
| `robots.js` | RFC 9309: user-agent groups, longest-match wins, Allow wins ties, `*` and `$`, 4xx = allow all, **5xx or unreachable = disallow all**, 500 KiB cap. A disallowed URL is **never requested**. |
| `feed.js` | Tiny RSS/Atom link extractor; refuses any DOCTYPE/ENTITY (entity-expansion class); output is plain strings; links must stay on the approved host and under the approved prefix. |
| `sources.js` | A source is one host + exact URLs + a prefix + the **license the user attests** (with terms URL; "unknown" is not accepted) + per-source permissions. `train` is always false (a database trigger enforces it even against direct writes), `execute` is not a permission at all. Approved for its **exact parameters** through the fail-closed native dialog; parameters are immutable afterwards. |
| `collector.js` | per URL: source still approved -> robots -> per-host rate limit (+ `Retry-After`) -> conditional GET (ETag / Last-Modified, same-hash detection) -> raw bytes content-addressed -> **QUARANTINED** document row (unique per source/URL/hash). Budgets (documents, bytes, runtime), cancellation, per-URL failure isolation. |
| `schedule.js` | Timezone-aware cron (Intl), default Sunday 09:00 **America/Paramaribo** (= 12:00 UTC). Pure `decide()`: first enable runs nothing; one `catch_up` for any number of missed slots; one run per slot (state in the registry **and** a unique index); `skip_if_active`; pause; look-back window. |
| `controller.js` / `ipc.js` | Flag `learningEnabled` default off, nothing written while off. **Egress is its own native approval** (default off); jobs are refused (`EGRESS_NOT_APPROVED`, `NO_APPROVED_SOURCES`) without touching the network. Manual run, per-source retry, cancel, restart recovery (a job found running is marked failed/APP_RESTART, partial results kept). Schema-validated requests and responses, no paths, sender guard. |

Database guards: documents are **born QUARANTINED and cannot become ACCEPTED** in this build (that needs the SALE-2 pipeline), are immutable and never deleted;
learning events are append-only; one job per scheduled slot.

## 2. Tests (new: 332 checks, `test/sale-*.test.js`, all against a local server)

| Suite | Checks | Covers |
|---|---|---|
| `sale-ssrf` | 118 | 40+ private/special addresses, 8 public ones, malformed IPs, URL vetting (schemes, credentials, IP literals, ports, names, host binding), resolver outcomes, robots (RFC 9309 cases), feed reader (entity bomb, broken, hostile titles) |
| `sale-fetcher` | 46 | hashing, 304, request privacy, Content-Length and streamed caps, gzip bomb, content types, redirects (cross-host, private, metadata IP, file:, loops), 404/500/429/503, timeouts, vetting before connecting, **DNS rebinding pin**, **real TLS** (trusted CA ok, untrusted refused, wrong name refused) |
| `sale-collector` | 58 | proposal rules, direct-DB attempts (training, edit, accept, delete), native-dialog fail-closed approval, egress approval, full job (feed -> documents), robots honoured, links outside the prefix ignored, unchanged runs, paused/revoked sources never requested, budgets, cancel, broken/hostile feeds, **injected instructions change nothing**, restart recovery |
| `sale-schedule` | 46 | Paramaribo and New York (DST) arithmetic, system TZ independence, cron validation, `decide()` (first enable, on-time, late, three weeks missed, same slot, overlap, pause, skip, look-back), controller: refused slot consumed, restart-safe, one catch-up, overlap skip, pause, retry |
| `sale-ipc` | 64 | guard (15 channels x 3 senders), schemas (no headers/paths/programs/`execute`/`train`/auto-fine-tune), round trip, flag off, preload equality, no process/network code outside the fetcher, no eval/innerHTML, packaging, **no agent file references the engine** |

Run 4 times in a row: 332/332 each. Full repository suite on the final tree: **6437 passed, 0 failed** (6105 before SALE-1; the Model Studio suites were adjusted only for the new registry tables).

## 3. Defects the tests found in my own code (fixed)

NAT64 judged as "unspecified" because of a mis-sized prefix (caught by the SALE-0 probe addresses); `createFetcher` dropped its resolver/TLS options when passed
`undefined` (every collection silently ended as "robots disallow all": the fail-closed rule turned a bug into a safe refusal); a finished job wrote to a closed database
during shutdown (now tolerated, recovered at next start); `maxDocsPerRun` counted the feed itself.

## 4. Packaged app (unpacked build, throwaway profile; `scripts/sale/sale1-packaged.js`; 12 of 12 PASS)

Bridge has exactly the 15 methods; default OFF and refuses; turned on = egress off, no documents; **nine unsafe proposals refused** (http, loopback IP, private IP,
NAT64 literal, port 8443, localhost, training, unknown license, `execute`); a valid https proposal is stored "proposed" with nothing fetched; the **source approval and the egress approval dialogs, left untouched,
end in a denial by timeout**; a sync is refused (`EGRESS_NOT_APPROVED`) so no network code runs; the schedule is Sunday 12:00 UTC with auto fine-tune/deploy off and cannot be switched on;
after a restart the flag, schedule, proposal and refused job persist and the audit chain verifies. Evidence: `docs/sale/evidence/sale1-packaged.json`.

## 5. Not done / limits

* **No live fetch** of a real site (needs your approval); real-world robots, redirects, compression and TLS chains are untested beyond the local server.
* **No OS isolation**: the fetcher runs in the Electron main process. Everything above is application-level; a bug there could reach whatever the signed-in user can. A separate worker process is a candidate for SALE-2 but would not be an OS boundary either.
* A positive native approval (a human pressing Approve with the checkbox) for a source and for egress was **not** exercised in the packaged app; the approval path is tested with a fake dialog and its denial paths in the packaged app.
* SALE-1 does not validate, accept, index, embed or summarise anything; no claim extraction, contradiction handling or citations (SALE-2/3). Feed-based sources do not re-check a document if the feed itself is unchanged.
* OSV/API sources, `lookback` catch-up beyond 31 days, search-engine queries, and the user-interface Learning Center are not built. The scheduler timer exists in main but nothing runs until the user enables the engine, approves egress and approves a source.
* Migration number 5 collides with the planned Dual-Brain DB-1 migration; whichever lands second renumbers.

# M3.13 focused security review notes (author's own review, not independent)

Scope: alternative approval endpoints, session authentication, presenter attestation, CSRF defenses, token exposure, replay protection. Written by the same author as the code, on `feat/mind-m3-13-integration` at `3b7da14`. It does not replace the independent review of `agents/shared/` and SovereignClaw that is still outstanding.

## What I checked and found

| Question | Finding |
|---|---|
| Is there any route other than `POST /v1/approvals/:id` that decides a file-write approval? | No. A search of `agents/` finds one decision path into the queue (`ApprovalQueue.decideDetailed`, reached from that route and from in-process test harnesses). `/v1/memory/:id/approve` and `/reject` decide memory notes, not operations. |
| Can that route approve a privileged request without the trusted presenter? | No. The queue refuses a `requireOwner` request unless the credential is the owner token; the guard then refuses the answer unless it carries a valid attestation from a registered presenter over the exact bound request, then needs the durable state transitions. Tested in `agents-m312r-remediation` and again with two live agents in `agents-m313-shared-runtime` (API token, Claw secret, owner token without attestation, wrong-key attestation, replay, an earlier request's attestation). |
| Is the displayed hash bound server-side, or only supplied by the browser? | Server-side. At decision time the panel re-reads the request from the agent, re-derives the display itself, computes the attestation itself from that, and only compares the browser's `bind` and `textHash` as a staleness check. A browser value is never put into the attestation. Tested (wrong text hash, wrong bind, tampered record, expired request). |
| CSRF / cross-site | Loopback only; Host must be the panel's own (blocks DNS rebinding); foreign `Origin` and `Sec-Fetch-Site: cross-site` refused; every API call needs a per-run token embedded in the page; no CORS headers; CSP `default-src 'none'`, nonce'd script, `frame-ancestors 'none'`. Tested. |
| Token exposure | The page and API responses contain neither the owner token nor the presenter key (tested). The panel token is printed nowhere except in the served page. The panel does not log request bodies. |
| Replay | Durable single-use state across restarts and processes (M3.12 remediation); a decision for an already-consumed request is refused; the panel's second approve on the same id returns 409. |

## Weaknesses I found and did not fix (for the independent reviewers)

1. **Any local process of the same Windows user can use the panel.** `GET /` on the panel's loopback port returns the per-run token to any caller that sends the right Host header, with no browser involved; that process could then approve a request the panel shows as valid. This is no stronger than the same process reading `owner-token` and `presenters.json` directly (same-user files), which is why the panel is disabled by default, but the panel does not add a barrier against it. A real fix needs an interactive per-approval confirmation the local process cannot script (OS secure desktop, a hardware key, or a separate user), none of which exists here.
2. **The API token can still decide non-privileged approvals and memory notes.** `POST /v1/approvals/:id` is owner-only only for requests marked `requireOwner` (privileged Mind operations). Ordinary tool approvals and `POST /v1/memory/:id/approve|reject` and `POST /v1/memory` (user-direct notes) accept the API token, which relays and gateways may hold. A relay holding that token can therefore approve a held memory note into recall. Restricting those routes to the owner credential is a small change but breaks every existing caller that uses the API token, so I did not make it unprompted.
3. **`GET /v1/approvals` returns the full arguments of every pending request to any API-token holder.** That is content the agent proposed to write, readable by a relay.
4. **The attestation proves a registered key was used on the canonical request, not that a human read it.** Unchanged from M3.12.
5. **No rate limit or lockout on the panel's token check.** The token is 192 random bits, so guessing is not realistic; a local process can simply fetch it (item 1).
6. **Panel is untested outside Chromium-based built-in browser; no accessibility review.**

## Not reviewed

Telegram live connector, scheduler with a real clock, OS-level isolation, the broker under a dedicated Windows identity (M3.9 provisioning is still blocked), and anything in `agents/shared/` beyond the M3.12 changes.

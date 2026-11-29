# M3.15 review and sign-off record

Commit reviewed: `950e1c1` (reviews ran on it); fixes after review: `7eb26ba`. No CODEOWNERS file exists in the repository, so owners are named by area.

| Area | Required sign-off | Status |
|---|---|---|
| `agents/shared/` (server.js, runtime.js, approvals.js, signed-request.js) | Human code owner | **MISSING** |
| SovereignClaw (`agents/sovereignclaw/`: gateway, auth, origins) | Human code owner | **MISSING** |
| Windows file-system behaviour of the folder pin (other OS builds, 8.3 volume, non-admin second user, ReFS/network shares) | Human with Windows FS expertise | **MISSING** |
| Claims phrase corpus including non-English | Human | **MISSING** |
| Fresh-context AI review, `agents/shared` + Claw + panel | Same model family as the author (not independent of it) | Done: no bypass; 3 LOW / 3 INFO; hardening items fixed or listed in the report. Evidence `docs/evidence/agents/m315/review-A` |
| Fresh-context AI review, file pin / recovery / claims | Same model family as the author | Done: no outside write, no unauthorised deletion; 3 MED / several LOW fixed or listed. Evidence `docs/evidence/agents/m315/review-B` |

Nobody has signed off on behalf of a human owner. Merge of this branch into any release branch should wait for the three MISSING human rows at minimum.

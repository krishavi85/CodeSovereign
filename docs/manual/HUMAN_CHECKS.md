# Human-in-the-loop checks (2026-11-11)

Run with `scripts/manual/human-checks.js` against the packaged app (unpacked build of `feat/dual-brain-db2`, throwaway profile). The script only triggers the
real native dialogs through the app's own bridge; it clicks nothing. Evidence: `human-checks-attempt1.json`, `human-checks.json`.

| Check | Round 1 | Round 2 |
|---|---|---|
| Dual-Brain run approval dialog | Approve pressed **without the checkbox**: declined (`no_checkbox`, 7.1 s, `checkbox:0`); nothing ran | checkbox ticked, Approve after 5.9 s: **granted** (`source: native_dialog`, `checkbox:1`, `outcome: approved`); the run then executed and ended **verified** by the independent verifier |
| Native folder picker (dataset source) | Cancelled by the user after 3.7 min: page received `{cancelled:true}` | A folder was chosen: the page received only `{sourceId:"src_...", displayName:"Downloads"}` |
| Did the page ever receive a filesystem path? | no | **no** (checked over the picker result and the sources listing) |

What this establishes: a person answered both real dialogs; the fail-closed rule refused a click without the checkbox and accepted one with it; approvals are recorded with
who/how/how long; the folder picker returns an opaque id. What it does not: the dialog's wording was not reviewed by me visually (the script cannot see it); the folder chosen
("Downloads") was only approved as a dataset *source* in a throwaway profile and no import was run.

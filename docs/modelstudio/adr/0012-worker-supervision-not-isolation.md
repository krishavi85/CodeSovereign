# ADR 0012: Worker supervision is application-level, not isolation

Status: accepted (PR 3).

## Decision

The worker is a separate process with an empty environment, a fixed program and a main-chosen output folder; the supervisor verifies its output independently. This is NOT claimed to be an OS boundary.

## Details

* Heartbeat, start and wall-clock timeouts, grace-then-kill cancellation, disk budget on verified outputs.
* Crash evidence and restart recovery never trust a stored process id.
* A real boundary (restricted token / job object / container) and enforced default-deny network are prerequisites for the first real worker; none is established today.

## Trade-offs

Until then a hostile worker could act as the signed-in user; the mock is trusted code shipped with the app.

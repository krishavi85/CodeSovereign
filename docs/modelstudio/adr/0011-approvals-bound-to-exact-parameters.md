# ADR 0011: Approvals: per scope, bound to exact parameters, single-use, native confirmation

Status: accepted (PR 3).

## Decision

Each privileged operation of a job needs its own approval, bound to the sha256 of the exact job parameters, granted only after a native dialog the main process builds from stored parameters, used once, and kept as evidence.

## Details

* Scopes: model_download, training_data_access, subprocess_execution, resource_budget, output_location.
* Changing any parameter (steps, budget, dataset, output label, adapter) changes the hash and invalidates the approval.
* The database refuses to edit approval parameters, decide twice, reuse a consumed approval, or delete one.
* SovereignMind and SovereignClaw have no path to the approval or job functions; nothing is inherited from their approval queues.

## Trade-offs

A user who approves without reading the dialog approves anything the dialog says; the dialog is deliberately specific (dataset, folder, budget, fixed program).

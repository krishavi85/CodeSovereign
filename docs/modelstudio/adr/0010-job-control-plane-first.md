# ADR 0010: Job control plane before any real training

Status: accepted (PR 3).

## Decision

PR 3 builds the job manager, approvals, resource checks, supervision and recovery against a deterministic mock worker. No real framework, no weights.

## Details

* The manager is framework-neutral and imports no process or network API; processes start through an injected launcher.
* The mock worker is a separate process that writes tiny valid-but-meaningless safetensors files (`__metadata__.mock = "true"`), so verification, registration, cancellation, crash and recovery paths are exercised for real.
* Real adapters are declared but unavailable and are refused with plain reasons (`BLOCKED_RESOURCE` on this host, `BLOCKED_NOT_IMPLEMENTED`).

## Trade-offs

The mock proves the control plane, not training: nothing about GPU behaviour, memory use or framework failure modes is learned from it.

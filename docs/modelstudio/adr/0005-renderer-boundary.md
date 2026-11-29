# ADR 0005: Renderer boundary: opaque ids, schema-validated IPC

Status: accepted (PR 1/2).

## Decision

The page sends plain, schema-checked requests; folders are chosen by the main process and named by opaque ids.

## Details

* Request schemas use `additionalProperties:false`; responses are validated too and refused if they contain a path-like field. Errors are scrubbed of paths.
* There is no method to start a process, set an output location or pass an executable.
* The preload exposes exactly the registered channels (tested for equality).

## Trade-offs

Consequence: a page inside the window can still call the permitted methods; the native folder dialog is the consent step for reading a folder.

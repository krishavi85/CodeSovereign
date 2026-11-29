# ADR 0002: Registry storage: node:sqlite

Status: accepted (PR 1/2).

## Decision

The registry is a SQLite database opened with Node's built-in `node:sqlite` (`DatabaseSync`).

## Details

* **Verified**: it loads in Node 24.22 and inside the Electron 43.6.0 main process (a throwaway Electron app created tables, enforced `PRAGMA foreign_keys` and read a row back; SQLite 3.53.4). It was NOT verified in a packaged asar build.
* No native module, no new dependency, nothing to unpack or rebuild (`npmRebuild:false` in the electron-builder config).
* Versioned migrations with recorded checksums; a registry from a newer build, or with an edited migration, is refused; a backup file is copied before an existing registry is upgraded.
* Metadata only: no BLOB column exists (tested). Datasets, checkpoints and adapters are files; the database stores relative path, size and sha256.
* Integrity triggers: append-only audit, immutable dataset manifests, jobs bound to their manifest/model, terminal states never change, checkpoint and artifact records fixed once written.

## Trade-offs

Rejected: `better-sqlite3` (native rebuild per Electron ABI, a supply-chain addition); JSON files (no constraints, no transactions).
Consequence: `node:sqlite` may print an experimental warning on some Node versions; an Electron major upgrade must re-run the load check.

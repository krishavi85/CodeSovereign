'use strict';
/* The SMS registry: a SQLite database (node:sqlite, built into Node 22+/Electron's Node; verified to load in the Electron 43 main
 * process, see docs/modelstudio/adr/0002) holding METADATA only. Datasets, checkpoints and adapters live as files in the artifact
 * store; the database holds their paths, sizes and sha256. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { MIGRATIONS } = require('./migrations');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function loadSqlite() {
  try { return require('node:sqlite'); }
  catch (e) { const err = new Error('node:sqlite is not available in this runtime (needs Node 22+ / Electron 35+): ' + e.message); err.code = 'SQLITE_UNAVAILABLE'; throw err; }
}

function open(file, opts) {
  const { DatabaseSync } = loadSqlite();
  const memory = file === ':memory:';
  if (!memory) fs.mkdirSync(path.dirname(file), { recursive: true });
  const existed = !memory && fs.existsSync(file) && fs.statSync(file).size > 0;
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (!memory) db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  migrate(db, { file: memory ? null : file, existed, now: (opts && opts.now) || (() => new Date().toISOString()) });
  return wrap(db, opts);
}

function migrate(db, ctx) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)');
  const done = new Map(db.prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version').all().map((r) => [r.version, r]));
  const known = new Map(MIGRATIONS.map((m) => [m.version, m]));
  const newest = Math.max(0, ...done.keys());
  if (newest > Math.max(...known.keys())) {
    const e = new Error('registry schema version ' + newest + ' is newer than this build understands (' + Math.max(...known.keys()) + '); refusing to open it'); e.code = 'REGISTRY_TOO_NEW'; throw e;
  }
  for (const [v, r] of done) {
    const m = known.get(v);
    if (!m || r.checksum !== sha256(m.sql)) { const e = new Error('registry migration ' + v + ' does not match this build (edited or unknown); refusing to open it'); e.code = 'REGISTRY_MIGRATION_MISMATCH'; throw e; }
  }
  const pending = MIGRATIONS.filter((m) => !done.has(m.version));
  if (!pending.length) return;
  if (ctx.file && ctx.existed && done.size) { try { fs.copyFileSync(ctx.file, ctx.file + '.bak-v' + newest); } catch (_) { /* best effort */ } }
  for (const m of pending) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?,?,?,?)').run(m.version, m.name, sha256(m.sql), ctx.now());
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch (_) { /* */ } e.message = 'migration ' + m.version + ' (' + m.name + ') failed: ' + e.message; throw e; }
  }
}

// a thin wrapper: parameters are always bound (no string-built SQL anywhere in SMS), transactions nest by joining the outer one
function wrap(db, opts) {
  let depth = 0;
  const api = {
    raw: db,
    run: (sql, ...p) => db.prepare(sql).run(...p),
    get: (sql, ...p) => { const r = db.prepare(sql).get(...p); return r === undefined ? null : plain(r); },
    all: (sql, ...p) => db.prepare(sql).all(...p).map(plain),
    tx(fn) {
      if (depth > 0) return fn();
      db.exec('BEGIN IMMEDIATE'); depth++;
      try { const r = fn(); db.exec('COMMIT'); return r; }
      catch (e) { try { db.exec('ROLLBACK'); } catch (_) { /* */ } throw e; }
      finally { depth--; }
    },
    version: () => db.prepare('SELECT MAX(version) v FROM schema_migrations').get().v,
    close: () => { try { db.close(); } catch (_) { /* */ } },
    now: (opts && opts.now) || (() => new Date().toISOString())
  };
  return api;
}
const plain = (r) => Object.assign({}, r);

/* The first target model from the spec. EVERY external fact on it is recorded as unverified: no pinned revision, status
 * 'unverified'. A job cannot reference a model that is not 'approved' with a pinned revision. */
const SEED_BASE_MODELS = [{
  base_model_id: 'qwen3.5-9b', display_name: 'Qwen3.5-9B (first target; unverified)', hf_repo_id: 'Qwen/Qwen3.5-9B', revision: null,
  license_id: 'Apache-2.0', license_status: 'unverified_from_spec', context_tokens: 262144, context_status: 'unverified_from_spec',
  architecture: 'hybrid attention (unverified, from the spec)', status: 'unverified', source: 'spec',
  notes: 'License, context length and architecture come from the engineering spec and were not verified by this build. No revision is pinned. Not usable until a user pins a revision, verifies the license and approves it.'
}];

function seedBaseModels(db) {
  for (const m of SEED_BASE_MODELS) {
    db.run('INSERT OR IGNORE INTO base_models(base_model_id, display_name, hf_repo_id, revision, license_id, license_status, context_tokens, context_status, architecture, status, source, notes, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      m.base_model_id, m.display_name, m.hf_repo_id, m.revision, m.license_id, m.license_status, m.context_tokens, m.context_status, m.architecture, m.status, m.source, m.notes, db.now());
  }
}

module.exports = { open, migrate, wrap, seedBaseModels, SEED_BASE_MODELS, sha256 };

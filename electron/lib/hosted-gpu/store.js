'use strict';
/* Hosted GPU's OWN database (never the Model Studio registry: a new registry migration would make older builds refuse to open it).
 * The approvals / approval_decisions / audit_events tables mirror modelstudio/migrations.js so createApprovals and createAudit run
 * unchanged. Job rows hold metadata only; prompts and results are files in the artifact store. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const registry = require('../modelstudio/model-registry');
const { createAudit } = require('../modelstudio/audit');
const { redact } = require('../builder-bridge');
const { TRANSITIONS, TERMINAL } = require('./constants');

const err = (code, msg) => { const e = new Error(msg); e.code = code; return e; };
const q = (list) => list.map((s) => "'" + s + "'").join(',');

const MIGRATIONS = [`
CREATE TABLE jobs (
  job_id TEXT PRIMARY KEY, target TEXT CHECK (target IN ('kaggle','local')), state TEXT NOT NULL CHECK (state IN (${q(Object.keys(TRANSITIONS))})),
  model TEXT NOT NULL, minutes INTEGER NOT NULL, max_output_tokens INTEGER NOT NULL, prompt_count INTEGER NOT NULL, source_name TEXT NOT NULL, input_sha256 TEXT NOT NULL,
  owner TEXT, slug TEXT, remote_status TEXT, error TEXT, partial INTEGER NOT NULL DEFAULT 0, remote_deleted INTEGER NOT NULL DEFAULT 0, test_double INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, started_at TEXT, ended_at TEXT
);
CREATE TRIGGER jobs_terminal_fixed BEFORE UPDATE OF state ON jobs WHEN OLD.state IN (${q(TERMINAL)}) AND NEW.state != OLD.state BEGIN SELECT RAISE(ABORT, 'a finished job stays finished'); END;
CREATE TABLE approvals (
  approval_id TEXT PRIMARY KEY, subject_type TEXT NOT NULL, subject_id TEXT NOT NULL, action TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('pending','granted','denied')),
  requested_by TEXT NOT NULL, decided_by TEXT, reason TEXT, requested_at TEXT NOT NULL, decided_at TEXT, params_hash TEXT, params_json TEXT, expires_at TEXT, consumed_job_id TEXT
);
CREATE INDEX idx_approvals_hash ON approvals(params_hash, action, state);
CREATE TRIGGER approvals_params_fixed BEFORE UPDATE OF params_hash, params_json, action, subject_type, subject_id, requested_at ON approvals BEGIN SELECT RAISE(ABORT, 'an approval is bound to its parameters'); END;
CREATE TRIGGER approvals_decided_once BEFORE UPDATE OF state ON approvals WHEN OLD.state != 'pending' BEGIN SELECT RAISE(ABORT, 'an approval is decided once'); END;
CREATE TRIGGER approvals_consumed_once BEFORE UPDATE OF consumed_job_id ON approvals WHEN OLD.consumed_job_id IS NOT NULL BEGIN SELECT RAISE(ABORT, 'an approval is single-use'); END;
CREATE TRIGGER approvals_no_delete BEFORE DELETE ON approvals BEGIN SELECT RAISE(ABORT, 'approvals are kept as evidence'); END;
CREATE TABLE approval_decisions (
  decision_id INTEGER PRIMARY KEY AUTOINCREMENT, params_hash TEXT NOT NULL, decision TEXT NOT NULL CHECK (decision IN ('granted','denied','declined')),
  source TEXT NOT NULL CHECK (source IN ('native_dialog','injected_confirm','user_denial','no_confirmation')), dialog_id TEXT, outcome TEXT, shown_at TEXT, answered_at TEXT,
  elapsed_ms INTEGER, response INTEGER, checkbox INTEGER, scopes TEXT NOT NULL, approval_ids TEXT NOT NULL, decided_at TEXT NOT NULL
);
CREATE TRIGGER decisions_no_update BEFORE UPDATE ON approval_decisions BEGIN SELECT RAISE(ABORT, 'approval decisions are append-only'); END;
CREATE TRIGGER decisions_no_delete BEFORE DELETE ON approval_decisions BEGIN SELECT RAISE(ABORT, 'approval decisions are append-only'); END;
CREATE TABLE audit_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, subject_type TEXT, subject_id TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}', prev_hash TEXT NOT NULL, hash TEXT NOT NULL
);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;
`];

// camelCase field -> column; only the PATCHABLE ones may be changed by a transition
const COLUMNS = { jobId: 'job_id', target: 'target', state: 'state', model: 'model', minutes: 'minutes', maxOutputTokens: 'max_output_tokens', promptCount: 'prompt_count', sourceName: 'source_name', inputSha256: 'input_sha256', owner: 'owner', slug: 'slug', remoteStatus: 'remote_status', error: 'error', partial: 'partial', remoteDeleted: 'remote_deleted', testDouble: 'test_double', createdAt: 'created_at', updatedAt: 'updated_at', startedAt: 'started_at', endedAt: 'ended_at' };
const PATCHABLE = ['target', 'owner', 'slug', 'remoteStatus', 'error', 'partial', 'remoteDeleted', 'testDouble', 'startedAt'];
const BOOLS = ['partial', 'remoteDeleted', 'testDouble'];

const toJob = (r) => {
  if (!r) return null;
  const j = {};
  for (const [k, col] of Object.entries(COLUMNS)) j[k] = BOOLS.includes(k) ? r[col] === 1 : r[col];
  return j;
};
const toDb = (k, v) => (BOOLS.includes(k) ? (v ? 1 : 0) : (v === undefined ? null : v));

const newJobId = () => 'gjob_' + crypto.randomBytes(8).toString('hex');

function openStore(file, opts) {
  const { DatabaseSync } = require('node:sqlite');
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const version = raw.prepare('PRAGMA user_version').get().user_version;
  if (version > MIGRATIONS.length) { raw.close(); throw err('STORE_TOO_NEW', 'the Hosted GPU database is newer than this build understands; refusing to open it'); }
  for (let v = version; v < MIGRATIONS.length; v++) {
    raw.exec('BEGIN IMMEDIATE');
    try { raw.exec(MIGRATIONS[v]); raw.exec('PRAGMA user_version = ' + (v + 1)); raw.exec('COMMIT'); }
    catch (e) { try { raw.exec('ROLLBACK'); } catch (_) { /* */ } raw.close(); throw e; }
  }
  const db = registry.wrap(raw, opts);
  const audit = createAudit(db, redact);
  const get = (jobId) => toJob(db.get('SELECT * FROM jobs WHERE job_id = ?', jobId));

  function createJob(rec) {
    const now = db.now();
    // the caller may choose the id first (the uploaded payload names it); the primary key keeps it unique
    const jobId = /^gjob_[0-9a-f]{16}$/.test(rec.jobId || '') ? rec.jobId : newJobId();
    const job = Object.assign({}, rec, { jobId, state: 'PREPARED', createdAt: now, updatedAt: now });
    const keys = Object.keys(COLUMNS);
    db.run('INSERT INTO jobs(' + keys.map((k) => COLUMNS[k]).join(', ') + ') VALUES (' + keys.map(() => '?').join(',') + ')', ...keys.map((k) => toDb(k, job[k])));
    return get(job.jobId);
  }

  function transition(jobId, to, patch) {
    return db.tx(() => {
      const job = get(jobId);
      if (!job) throw err('NO_SUCH_JOB', 'unknown job');
      if (!(TRANSITIONS[job.state] || []).includes(to)) throw err('ILLEGAL_TRANSITION', 'a job cannot go from ' + job.state + ' to ' + to);
      const set = { state: to, updatedAt: db.now() };
      for (const [k, v] of Object.entries(patch || {})) {
        if (!PATCHABLE.includes(k)) throw err('BAD_PATCH', 'the field ' + k + ' cannot be changed');
        set[k] = v;
      }
      if (TERMINAL.includes(to)) set.endedAt = db.now();
      const keys = Object.keys(set);
      db.run('UPDATE jobs SET ' + keys.map((k) => COLUMNS[k] + ' = ?').join(', ') + ' WHERE job_id = ?', ...keys.map((k) => toDb(k, set[k])), jobId);
      return get(jobId);
    });
  }

  // fields that change without a state change (the status Kaggle reported, a deleted notebook)
  function patch(jobId, fields) {
    const keys = Object.keys(fields);
    if (keys.some((k) => !PATCHABLE.includes(k))) throw err('BAD_PATCH', 'that field cannot be changed');
    db.run('UPDATE jobs SET ' + keys.map((k) => COLUMNS[k] + ' = ?').join(', ') + ', updated_at = ? WHERE job_id = ?', ...keys.map((k) => toDb(k, fields[k])), db.now(), jobId);
    return get(jobId);
  }

  return {
    db, audit, createJob, get, transition, patch,
    list: () => db.all('SELECT * FROM jobs ORDER BY created_at DESC, job_id LIMIT 200').map(toJob),
    close: () => db.close()
  };
}

module.exports = { openStore, newJobId, MIGRATIONS };

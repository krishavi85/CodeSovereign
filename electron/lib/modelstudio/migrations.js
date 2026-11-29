'use strict';
/* Versioned SQLite migrations for the SMS registry. Metadata only: no checkpoint, weight or dataset content is ever stored in
 * the database (a test asserts the schema has no BLOB column). Each migration is applied once, in a transaction, and its sha256
 * is recorded; an edited migration or a database from a NEWER build is refused rather than guessed at. */
const { JOB_STATES, TERMINAL_STATES, AGENTS, RUNTIMES } = require('./constants');

const q = (a) => a.map((s) => "'" + s + "'").join(', ');
const TERM = q(TERMINAL_STATES);

const M1_TABLES = `
CREATE TABLE base_models (
  base_model_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  hf_repo_id TEXT,
  revision TEXT CHECK (revision IS NULL OR length(revision) = 40),
  license_id TEXT,
  license_status TEXT NOT NULL CHECK (license_status IN ('unverified_from_spec','verified','rejected')),
  context_tokens INTEGER CHECK (context_tokens IS NULL OR context_tokens > 0),
  context_status TEXT NOT NULL DEFAULT 'unknown' CHECK (context_status IN ('unverified_from_spec','verified','unknown')),
  architecture TEXT,
  modality TEXT NOT NULL DEFAULT 'text' CHECK (modality = 'text'),
  weights_format TEXT NOT NULL DEFAULT 'safetensors' CHECK (weights_format = 'safetensors'),
  requires_remote_code INTEGER NOT NULL DEFAULT 0 CHECK (requires_remote_code = 0),
  status TEXT NOT NULL DEFAULT 'unverified' CHECK (status IN ('unverified','approved','blocked')),
  source TEXT NOT NULL CHECK (source IN ('spec','user')),
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE datasets (
  dataset_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  role TEXT NOT NULL CHECK (role IN ('train','sealed_eval')),
  status TEXT NOT NULL CHECK (status IN ('ready','blocked')),
  manifest_hash TEXT NOT NULL CHECK (length(manifest_hash) = 64),
  manifest_rel_path TEXT NOT NULL,
  example_count INTEGER NOT NULL DEFAULT 0,
  split_counts_json TEXT NOT NULL DEFAULT '{}',
  split_algorithm TEXT,
  split_seed TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT 'user'
);

CREATE TABLE dataset_sources (
  source_id TEXT PRIMARY KEY,
  dataset_id TEXT REFERENCES datasets(dataset_id),
  source_type TEXT NOT NULL CHECK (source_type IN ('local_folder','local_repository','local_jsonl')),
  display_name TEXT NOT NULL,
  approved_path TEXT NOT NULL,
  path_hash TEXT NOT NULL,
  repository_id TEXT,
  revision TEXT,
  declared_license TEXT,
  detected_license TEXT,
  license_id TEXT,
  license_verdict TEXT CHECK (license_verdict IS NULL OR license_verdict IN ('allowed','blocked')),
  license_reason TEXT,
  ownership TEXT CHECK (ownership IS NULL OR ownership IN ('owned','third_party')),
  permission_scope TEXT CHECK (permission_scope IS NULL OR permission_scope IN ('train_and_eval','eval_only')),
  provenance_hash TEXT,
  status TEXT NOT NULL CHECK (status IN ('approved','provenance_recorded','ingested','blocked')),
  file_counts_json TEXT NOT NULL DEFAULT '{}',
  approved_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE dataset_examples_index (
  dataset_id TEXT NOT NULL REFERENCES datasets(dataset_id),
  example_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  repository_id TEXT NOT NULL,
  split TEXT NOT NULL CHECK (split IN ('train','validation','test','sealed')),
  cluster_id TEXT,
  task_type TEXT NOT NULL,
  quality_score REAL NOT NULL,
  tokens_estimate INTEGER NOT NULL,
  lsh_bands TEXT,
  PRIMARY KEY (dataset_id, example_id)
);

CREATE TABLE experiments (
  experiment_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_model_id TEXT NOT NULL REFERENCES base_models(base_model_id),
  dataset_id TEXT NOT NULL REFERENCES datasets(dataset_id),
  hypothesis TEXT,
  config_json TEXT NOT NULL DEFAULT '{}',
  config_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE training_jobs (
  job_id TEXT PRIMARY KEY,
  experiment_id TEXT NOT NULL REFERENCES experiments(experiment_id),
  parent_job_id TEXT REFERENCES training_jobs(job_id),
  state TEXT NOT NULL CHECK (state IN (${q(JOB_STATES)})),
  block_code TEXT,
  block_reason TEXT,
  device_request TEXT NOT NULL CHECK (device_request IN ('auto','cpu','gpu')),
  method TEXT NOT NULL DEFAULT 'lora-bf16',
  dataset_manifest_hash TEXT NOT NULL CHECK (length(dataset_manifest_hash) = 64),
  base_model_id TEXT NOT NULL REFERENCES base_models(base_model_id),
  current_attempt_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE job_attempts (
  attempt_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES training_jobs(job_id),
  attempt_no INTEGER NOT NULL CHECK (attempt_no >= 1),
  resumes_attempt_id TEXT REFERENCES job_attempts(attempt_id),
  state TEXT NOT NULL CHECK (state IN (${q(JOB_STATES)})),
  started_at TEXT,
  ended_at TEXT,
  exit_code INTEGER,
  error_code TEXT,
  error_text TEXT,
  UNIQUE (job_id, attempt_no)
);

CREATE TABLE checkpoints (
  checkpoint_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES training_jobs(job_id),
  attempt_id TEXT REFERENCES job_attempts(attempt_id),
  step INTEGER NOT NULL CHECK (step >= 0),
  rel_path TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  format TEXT NOT NULL DEFAULT 'safetensors' CHECK (format = 'safetensors'),
  status TEXT NOT NULL DEFAULT 'valid' CHECK (status IN ('valid','corrupt','pruned')),
  created_at TEXT NOT NULL
);

CREATE TABLE metrics (
  metric_id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES training_jobs(job_id),
  attempt_id TEXT REFERENCES job_attempts(attempt_id),
  step INTEGER NOT NULL,
  name TEXT NOT NULL,
  value REAL NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE model_versions (
  model_version_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('base','adapter','merged')),
  base_model_id TEXT NOT NULL REFERENCES base_models(base_model_id),
  parent_model_version_id TEXT REFERENCES model_versions(model_version_id),
  job_id TEXT REFERENCES training_jobs(job_id),
  checkpoint_id TEXT REFERENCES checkpoints(checkpoint_id),
  agent_scope TEXT NOT NULL CHECK (agent_scope IN ('shared', ${q(AGENTS)})),
  artifact_rel_path TEXT,
  artifact_sha256 TEXT CHECK (artifact_sha256 IS NULL OR length(artifact_sha256) = 64),
  status TEXT NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate','approved','rejected','retired')),
  created_at TEXT NOT NULL,
  UNIQUE (name, version, agent_scope)
);

CREATE TABLE evaluations (
  evaluation_id TEXT PRIMARY KEY,
  model_version_id TEXT REFERENCES model_versions(model_version_id),
  base_model_id TEXT REFERENCES base_models(base_model_id),
  dataset_id TEXT REFERENCES datasets(dataset_id),
  suite TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','running','completed','failed')),
  summary_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE evaluation_cases (
  case_id TEXT PRIMARY KEY,
  evaluation_id TEXT NOT NULL REFERENCES evaluations(evaluation_id),
  example_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('pass','fail','error','skipped')),
  score REAL,
  detail_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE deployments (
  deployment_id TEXT PRIMARY KEY,
  model_version_id TEXT NOT NULL REFERENCES model_versions(model_version_id),
  agent TEXT NOT NULL CHECK (agent IN (${q(AGENTS)})),
  runtime TEXT NOT NULL CHECK (runtime IN (${q(RUNTIMES)})),
  runtime_model_name TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','active','rolled_back','failed')),
  previous_deployment_id TEXT REFERENCES deployments(deployment_id),
  created_at TEXT NOT NULL,
  activated_at TEXT
);

CREATE TABLE approvals (
  approval_id TEXT PRIMARY KEY,
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  action TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','granted','denied')),
  requested_by TEXT NOT NULL,
  decided_by TEXT,
  reason TEXT,
  requested_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE TABLE audit_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  subject_type TEXT,
  subject_id TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}',
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
);
`;

const M2_INDEXES_AND_GUARDS = `
CREATE INDEX idx_examples_hash ON dataset_examples_index(content_hash);
CREATE INDEX idx_examples_split ON dataset_examples_index(dataset_id, split);
CREATE INDEX idx_sources_dataset ON dataset_sources(dataset_id);
CREATE INDEX idx_jobs_state ON training_jobs(state);
CREATE INDEX idx_attempts_job ON job_attempts(job_id);
CREATE INDEX idx_checkpoints_job ON checkpoints(job_id, step);
CREATE INDEX idx_metrics_job ON metrics(job_id, name, step);
CREATE INDEX idx_deploy_agent ON deployments(agent, status);
CREATE INDEX idx_models_agent ON model_versions(agent_scope, status);

-- the audit trail is append-only
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;

-- a dataset manifest is immutable once recorded; a dataset is never edited or removed in place
CREATE TRIGGER datasets_immutable BEFORE UPDATE OF dataset_id, role, manifest_hash, manifest_rel_path, example_count, split_counts_json, split_algorithm, split_seed ON datasets BEGIN SELECT RAISE(ABORT, 'a dataset manifest is immutable'); END;
CREATE TRIGGER datasets_no_delete BEFORE DELETE ON datasets BEGIN SELECT RAISE(ABORT, 'a dataset manifest is immutable'); END;

-- a job is bound to one dataset manifest and one base model for life
CREATE TRIGGER jobs_bound_inputs BEFORE UPDATE OF dataset_manifest_hash, base_model_id, experiment_id ON training_jobs BEGIN SELECT RAISE(ABORT, 'a job keeps its dataset manifest and base model'); END;
-- terminal states never move again (in particular never back to RUNNING); resuming is a NEW attempt on a NEW job state path, never an edit of a finished one
CREATE TRIGGER jobs_terminal_state BEFORE UPDATE OF state ON training_jobs WHEN OLD.state IN (${TERM}) BEGIN SELECT RAISE(ABORT, 'a terminal job state never changes'); END;
CREATE TRIGGER attempts_terminal_state BEFORE UPDATE OF state ON job_attempts WHEN OLD.state IN (${TERM}) BEGIN SELECT RAISE(ABORT, 'a terminal attempt state never changes'); END;

-- an artifact reference is fixed once written (no training "in place")
CREATE TRIGGER models_artifact_fixed BEFORE UPDATE OF artifact_sha256, artifact_rel_path, base_model_id, kind ON model_versions WHEN OLD.artifact_sha256 IS NOT NULL BEGIN SELECT RAISE(ABORT, 'a model version artifact is immutable'); END;
CREATE TRIGGER checkpoints_fixed BEFORE UPDATE OF sha256, rel_path, size_bytes ON checkpoints BEGIN SELECT RAISE(ABORT, 'a checkpoint record is immutable'); END;
`;

const M3_JOB_CONTROL = `
-- approvals are bound to the EXACT parameters of one job request (params_hash) and are single-use
ALTER TABLE approvals ADD COLUMN params_hash TEXT;
ALTER TABLE approvals ADD COLUMN params_json TEXT;
ALTER TABLE approvals ADD COLUMN expires_at TEXT;
ALTER TABLE approvals ADD COLUMN consumed_job_id TEXT;
CREATE INDEX idx_approvals_hash ON approvals(params_hash, action, state);
CREATE TRIGGER approvals_params_fixed BEFORE UPDATE OF params_hash, params_json, action, subject_type, subject_id, requested_at ON approvals BEGIN SELECT RAISE(ABORT, 'an approval is bound to its parameters'); END;
CREATE TRIGGER approvals_decided_once BEFORE UPDATE OF state ON approvals WHEN OLD.state != 'pending' BEGIN SELECT RAISE(ABORT, 'an approval is decided once'); END;
CREATE TRIGGER approvals_consumed_once BEFORE UPDATE OF consumed_job_id ON approvals WHEN OLD.consumed_job_id IS NOT NULL BEGIN SELECT RAISE(ABORT, 'an approval is single-use'); END;
CREATE TRIGGER approvals_no_delete BEFORE DELETE ON approvals BEGIN SELECT RAISE(ABORT, 'approvals are kept as evidence'); END;

ALTER TABLE training_jobs ADD COLUMN adapter TEXT NOT NULL DEFAULT 'lora-bf16';
ALTER TABLE training_jobs ADD COLUMN config_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE training_jobs ADD COLUMN progress REAL NOT NULL DEFAULT 0;
ALTER TABLE training_jobs ADD COLUMN resource_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE training_jobs ADD COLUMN output_rel TEXT;
ALTER TABLE job_attempts ADD COLUMN heartbeat_at TEXT;
ALTER TABLE job_attempts ADD COLUMN pid INTEGER;
ALTER TABLE job_attempts ADD COLUMN start_step INTEGER NOT NULL DEFAULT 0;

-- structured job log + crash/recovery evidence: append-only
CREATE TABLE job_logs (
  log_id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES training_jobs(job_id),
  attempt_id TEXT,
  ts TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('info','warn','error','evidence')),
  source TEXT NOT NULL CHECK (source IN ('supervisor','worker','recovery')),
  message TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_job_logs_job ON job_logs(job_id, log_id);
CREATE TRIGGER job_logs_no_update BEFORE UPDATE ON job_logs BEGIN SELECT RAISE(ABORT, 'job logs are append-only'); END;
CREATE TRIGGER job_logs_no_delete BEFORE DELETE ON job_logs BEGIN SELECT RAISE(ABORT, 'job logs are append-only'); END;
`;

const M4_AUTHORIZATION_EVIDENCE = `
-- every approval decision, with how it was reached (dialog lifecycle evidence); append-only
CREATE TABLE approval_decisions (
  decision_id INTEGER PRIMARY KEY AUTOINCREMENT,
  params_hash TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('granted','denied','declined')),
  source TEXT NOT NULL CHECK (source IN ('native_dialog','injected_confirm','user_denial','no_confirmation')),
  dialog_id TEXT,
  outcome TEXT,
  shown_at TEXT,
  answered_at TEXT,
  elapsed_ms INTEGER,
  response INTEGER,
  checkbox INTEGER,
  scopes TEXT NOT NULL,
  approval_ids TEXT NOT NULL,
  decided_at TEXT NOT NULL
);
CREATE INDEX idx_decisions_hash ON approval_decisions(params_hash);
CREATE TRIGGER decisions_no_update BEFORE UPDATE ON approval_decisions BEGIN SELECT RAISE(ABORT, 'approval decisions are append-only'); END;
CREATE TRIGGER decisions_no_delete BEFORE DELETE ON approval_decisions BEGIN SELECT RAISE(ABORT, 'approval decisions are append-only'); END;

-- what ACTUALLY executed: the hash of the specification sent to the worker and of the worker program file
ALTER TABLE job_attempts ADD COLUMN spec_hash TEXT;
ALTER TABLE job_attempts ADD COLUMN program_sha256 TEXT;

-- the approved specification of a job can never be edited after creation
CREATE TRIGGER jobs_spec_fixed BEFORE UPDATE OF config_json, output_rel, adapter ON training_jobs BEGIN SELECT RAISE(ABORT, 'the approved specification of a job is fixed'); END;
`;

// SALE-1: source registry, collector results, quarantined documents. NOTE: numbered 5 on this branch; whichever of Dual-Brain DB-1 / SALE lands
// second renumbers its migration (migrations are applied in version order and checksummed).
const M5_SALE_COLLECTOR = `
CREATE TABLE learning_sources (
  source_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  topic TEXT NOT NULL CHECK (topic IN ('web_mobile_frameworks','backend_databases','security_updates','ai_models_coding_agents','software_engineering','ai_research')),
  kind TEXT NOT NULL CHECK (kind IN ('feed','page')),
  host TEXT NOT NULL,
  urls_json TEXT NOT NULL,
  url_prefix TEXT NOT NULL,
  license_id TEXT NOT NULL,
  license_terms_url TEXT NOT NULL,
  permissions_json TEXT NOT NULL,
  limits_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','paused','revoked')),
  params_hash TEXT NOT NULL,
  proposed_at TEXT NOT NULL,
  approved_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE learning_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE fetch_jobs (
  job_id TEXT PRIMARY KEY,
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('scheduled','catch_up','manual','retry')),
  scheduled_for TEXT,
  scope_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('queued','running','completed','partial','failed','cancelled','refused')),
  refusal_code TEXT,
  started_at TEXT,
  ended_at TEXT,
  stats_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_fetch_jobs_slot ON fetch_jobs(scheduled_for) WHERE scheduled_for IS NOT NULL AND trigger_kind IN ('scheduled','catch_up');
CREATE TABLE fetch_results (
  result_id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES fetch_jobs(job_id),
  source_id TEXT NOT NULL REFERENCES learning_sources(source_id),
  url TEXT NOT NULL,
  final_url TEXT,
  outcome TEXT NOT NULL,
  code TEXT,
  http_status INTEGER,
  etag TEXT,
  last_modified TEXT,
  content_type TEXT,
  bytes INTEGER,
  content_sha256 TEXT,
  document_id TEXT,
  fetched_at TEXT NOT NULL
);
CREATE INDEX idx_fetch_results_job ON fetch_results(job_id);
CREATE TABLE source_url_state (
  source_id TEXT NOT NULL REFERENCES learning_sources(source_id),
  url TEXT NOT NULL,
  etag TEXT,
  last_modified TEXT,
  last_sha256 TEXT,
  last_fetched_at TEXT,
  next_allowed_at TEXT,
  PRIMARY KEY (source_id, url)
);
CREATE TABLE documents (
  document_id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES learning_sources(source_id),
  topic TEXT NOT NULL,
  canonical_url TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  content_type TEXT,
  bytes INTEGER NOT NULL,
  artifact_rel TEXT NOT NULL,
  published_at TEXT,
  retrieved_at TEXT NOT NULL,
  license_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('QUARANTINED','PENDING','ACCEPTED','REJECTED','SUPERSEDED')),
  UNIQUE (source_id, canonical_url, content_sha256)
);
CREATE TABLE learning_events (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  job_id TEXT,
  source_id TEXT,
  kind TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_learning_events_job ON learning_events(job_id, event_id);
CREATE TRIGGER learning_events_no_update BEFORE UPDATE ON learning_events BEGIN SELECT RAISE(ABORT, 'learning events are append-only'); END;
CREATE TRIGGER learning_events_no_delete BEFORE DELETE ON learning_events BEGIN SELECT RAISE(ABORT, 'learning events are append-only'); END;
-- SALE-1 collects only. Nothing it downloads is trusted: every document is born QUARANTINED and cannot become ACCEPTED (that needs the SALE-2 validation pipeline).
CREATE TRIGGER documents_born_quarantined BEFORE INSERT ON documents WHEN NEW.status != 'QUARANTINED' BEGIN SELECT RAISE(ABORT, 'a fetched document starts quarantined'); END;
CREATE TRIGGER documents_not_accepted_yet BEFORE UPDATE OF status ON documents WHEN NEW.status = 'ACCEPTED' BEGIN SELECT RAISE(ABORT, 'acceptance needs the validation pipeline (not part of this build)'); END;
CREATE TRIGGER documents_content_fixed BEFORE UPDATE OF content_sha256, canonical_url, artifact_rel, source_id ON documents BEGIN SELECT RAISE(ABORT, 'a document record is immutable'); END;
CREATE TRIGGER documents_no_delete BEFORE DELETE ON documents BEGIN SELECT RAISE(ABORT, 'documents are kept for audit'); END;
-- training is never granted to an internet source in this build, whatever a caller writes
CREATE TRIGGER sources_no_training_ins BEFORE INSERT ON learning_sources WHEN json_extract(NEW.permissions_json, '$.train') IS NOT 0 AND json_extract(NEW.permissions_json, '$.train') IS NOT 'false' BEGIN SELECT RAISE(ABORT, 'train must be false'); END;
CREATE TRIGGER sources_no_execute_ins BEFORE INSERT ON learning_sources WHEN json_type(NEW.permissions_json, '$.execute') IS NOT NULL BEGIN SELECT RAISE(ABORT, 'execute is never a source permission'); END;
CREATE TRIGGER sources_params_fixed BEFORE UPDATE OF host, urls_json, url_prefix, license_id, license_terms_url, permissions_json, limits_json, params_hash, topic, kind ON learning_sources BEGIN SELECT RAISE(ABORT, 'a source is approved for exact parameters; propose a new one to change them'); END;
`;

// SALE-2: provenance and anti-poisoning. A document becomes ACCEPTED only through a recorded, deterministic (or user-authorized) validation;
// nothing a model says (a score, a label) is an input to any of these tables or triggers. NOTE: numbered 6 on this branch (see M5 note).
const M6_SALE_PROVENANCE = `
CREATE TABLE document_inspection (
  document_id TEXT PRIMARY KEY REFERENCES documents(document_id),
  content_sha256 TEXT NOT NULL,
  normalized_sha256 TEXT,
  norm_rel TEXT,
  kind TEXT NOT NULL,
  title TEXT,
  published_at TEXT,
  text_chars INTEGER NOT NULL DEFAULT 0,
  findings_json TEXT NOT NULL DEFAULT '[]',
  blocking INTEGER NOT NULL DEFAULT 0,
  review_needed INTEGER NOT NULL DEFAULT 0,
  rules_version TEXT NOT NULL,
  inspected_at TEXT NOT NULL
);
CREATE TABLE document_validations (
  validation_id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id TEXT NOT NULL REFERENCES documents(document_id),
  content_sha256 TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('accept','reject','review')),
  authority TEXT NOT NULL CHECK (authority IN ('rules','user')),
  rules_version TEXT NOT NULL,
  reasons_json TEXT NOT NULL DEFAULT '[]',
  blocking INTEGER NOT NULL DEFAULT 0,
  decided_at TEXT NOT NULL
);
CREATE INDEX idx_validations_doc ON document_validations(document_id, validation_id);
CREATE TRIGGER validations_accept_clean BEFORE INSERT ON document_validations WHEN NEW.verdict = 'accept' AND NEW.blocking != 0 BEGIN SELECT RAISE(ABORT, 'a validation with blocking findings cannot accept'); END;
CREATE TRIGGER validations_no_update BEFORE UPDATE ON document_validations BEGIN SELECT RAISE(ABORT, 'validations are append-only'); END;
CREATE TRIGGER validations_no_delete BEFORE DELETE ON document_validations BEGIN SELECT RAISE(ABORT, 'validations are append-only'); END;
CREATE TABLE document_trust (
  document_id TEXT PRIMARY KEY REFERENCES documents(document_id),
  trust_state TEXT NOT NULL CHECK (trust_state IN ('DISCOVERED','QUARANTINED','VALIDATED','ACCEPTED','INDEXED','REJECTED','CONFLICTED','STALE','SUPERSEDED')),
  reason TEXT,
  updated_at TEXT NOT NULL
);
CREATE TRIGGER trust_needs_accept BEFORE UPDATE OF trust_state ON document_trust WHEN NEW.trust_state IN ('ACCEPTED','INDEXED') AND (SELECT status FROM documents WHERE document_id = NEW.document_id) != 'ACCEPTED' BEGIN SELECT RAISE(ABORT, 'only an ACCEPTED document can be ACCEPTED or INDEXED'); END;
CREATE TRIGGER trust_needs_accept_ins BEFORE INSERT ON document_trust WHEN NEW.trust_state IN ('ACCEPTED','INDEXED') AND (SELECT status FROM documents WHERE document_id = NEW.document_id) != 'ACCEPTED' BEGIN SELECT RAISE(ABORT, 'only an ACCEPTED document can be ACCEPTED or INDEXED'); END;

DROP TRIGGER documents_not_accepted_yet;
CREATE TRIGGER documents_accept_requires_validation BEFORE UPDATE OF status ON documents WHEN NEW.status = 'ACCEPTED' AND OLD.status != 'ACCEPTED' AND (
  OLD.status NOT IN ('QUARANTINED','PENDING')
  OR NOT EXISTS (SELECT 1 FROM document_validations v WHERE v.document_id = NEW.document_id AND v.content_sha256 = NEW.content_sha256 AND v.verdict = 'accept' AND v.blocking = 0
                   AND v.validation_id = (SELECT MAX(validation_id) FROM document_validations WHERE document_id = NEW.document_id))
  OR NOT EXISTS (SELECT 1 FROM learning_sources s WHERE s.source_id = NEW.source_id AND s.status IN ('approved','paused') AND json_extract(s.permissions_json, '$.index') IN (1, 'true'))
) BEGIN SELECT RAISE(ABORT, 'acceptance needs a passing validation pipeline result for this exact content, from a source that permits indexing'); END;
CREATE TRIGGER documents_status_flow BEFORE UPDATE OF status ON documents WHEN NEW.status != OLD.status AND (
  OLD.status IN ('REJECTED','SUPERSEDED') OR (OLD.status = 'ACCEPTED' AND NEW.status NOT IN ('SUPERSEDED','REJECTED')) OR NEW.status = 'QUARANTINED'
) BEGIN SELECT RAISE(ABORT, 'illegal document status change'); END;

CREATE TABLE source_authority (source_id TEXT PRIMARY KEY REFERENCES learning_sources(source_id), rank TEXT NOT NULL CHECK (rank IN ('primary','secondary')), set_at TEXT NOT NULL);

CREATE TABLE knowledge_claims (
  claim_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL DEFAULT 'public' CHECK (scope IN ('public','private')),
  kind TEXT NOT NULL CHECK (kind IN ('release','requirement','deprecation','vulnerability_fix')),
  subject TEXT NOT NULL,
  qualifier TEXT NOT NULL DEFAULT '',
  value TEXT NOT NULL,
  as_of TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','accepted','disputed','superseded')),
  extractor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (scope, kind, subject, qualifier, value)
);
CREATE INDEX idx_claims_key ON knowledge_claims(scope, kind, subject, qualifier);
CREATE TRIGGER claims_identity_fixed BEFORE UPDATE OF scope, kind, subject, qualifier, value, extractor ON knowledge_claims BEGIN SELECT RAISE(ABORT, 'a claim is immutable; only its status changes'); END;
CREATE TRIGGER claims_no_delete BEFORE DELETE ON knowledge_claims BEGIN SELECT RAISE(ABORT, 'claims are kept for audit'); END;
CREATE TABLE claim_evidence (
  evidence_id INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id TEXT NOT NULL REFERENCES knowledge_claims(claim_id),
  document_id TEXT NOT NULL REFERENCES documents(document_id),
  source_id TEXT NOT NULL,
  evidence_class TEXT NOT NULL CHECK (evidence_class IN ('primary','secondary')),
  excerpt TEXT NOT NULL,
  excerpt_sha256 TEXT NOT NULL,
  published_at TEXT,
  retrieved_at TEXT NOT NULL,
  UNIQUE (claim_id, document_id)
);
CREATE TRIGGER evidence_no_update BEFORE UPDATE ON claim_evidence BEGIN SELECT RAISE(ABORT, 'evidence is append-only'); END;
CREATE TRIGGER evidence_no_delete BEFORE DELETE ON claim_evidence BEGIN SELECT RAISE(ABORT, 'evidence is append-only'); END;
CREATE TABLE claim_conflicts (
  conflict_id INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_a TEXT NOT NULL REFERENCES knowledge_claims(claim_id),
  claim_b TEXT NOT NULL REFERENCES knowledge_claims(claim_id),
  rule TEXT NOT NULL,
  resolution TEXT NOT NULL CHECK (resolution IN ('unresolved','a_wins','b_wins')),
  detected_at TEXT NOT NULL,
  UNIQUE (claim_a, claim_b)
);

CREATE TABLE knowledge_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('public','private')),
  version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('building','active','retired','failed')),
  parent_snapshot_id TEXT,
  manifest_rel TEXT,
  manifest_sha256 TEXT,
  document_count INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  claim_count INTEGER NOT NULL DEFAULT 0,
  failure TEXT,
  created_at TEXT NOT NULL,
  activated_at TEXT,
  UNIQUE (scope, version)
);
CREATE UNIQUE INDEX idx_one_active_snapshot ON knowledge_snapshots(scope) WHERE status = 'active';
CREATE TRIGGER snapshots_identity_fixed BEFORE UPDATE OF snapshot_id, scope, version, parent_snapshot_id ON knowledge_snapshots BEGIN SELECT RAISE(ABORT, 'a snapshot identity is immutable'); END;
CREATE TRIGGER snapshots_manifest_fixed BEFORE UPDATE OF manifest_sha256, manifest_rel ON knowledge_snapshots WHEN OLD.status IN ('active','retired') BEGIN SELECT RAISE(ABORT, 'a published snapshot is immutable'); END;
CREATE TRIGGER snapshots_flow BEFORE UPDATE OF status ON knowledge_snapshots WHEN NOT (
  (OLD.status = 'building' AND NEW.status IN ('active','failed')) OR (OLD.status = 'active' AND NEW.status = 'retired') OR (OLD.status = 'retired' AND NEW.status = 'active') OR OLD.status = NEW.status
) BEGIN SELECT RAISE(ABORT, 'illegal snapshot status change'); END;
CREATE TRIGGER snapshots_no_delete BEFORE DELETE ON knowledge_snapshots BEGIN SELECT RAISE(ABORT, 'snapshots are kept'); END;
CREATE TABLE knowledge_chunks (
  chunk_id INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_id TEXT NOT NULL REFERENCES knowledge_snapshots(snapshot_id),
  document_id TEXT NOT NULL REFERENCES documents(document_id),
  ord INTEGER NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX idx_chunks_snapshot ON knowledge_chunks(snapshot_id, document_id);
CREATE TRIGGER chunks_only_accepted BEFORE INSERT ON knowledge_chunks WHEN (SELECT status FROM documents WHERE document_id = NEW.document_id) IS NOT 'ACCEPTED' BEGIN SELECT RAISE(ABORT, 'only an ACCEPTED document can be indexed'); END;
CREATE TRIGGER chunks_no_update BEFORE UPDATE ON knowledge_chunks BEGIN SELECT RAISE(ABORT, 'indexed chunks are immutable'); END;
CREATE TRIGGER chunks_no_delete BEFORE DELETE ON knowledge_chunks BEGIN SELECT RAISE(ABORT, 'indexed chunks are immutable'); END;
CREATE VIRTUAL TABLE knowledge_fts USING fts5(text, content='knowledge_chunks', content_rowid='chunk_id');
CREATE TRIGGER chunks_fts_ai AFTER INSERT ON knowledge_chunks BEGIN INSERT INTO knowledge_fts(rowid, text) VALUES (NEW.chunk_id, NEW.text); END;
`;

const M7_DUAL_BRAIN = require('./migration-dual-brain');   // DB-1 (numbered 7 on this branch, after the SALE migrations)

const M8_DUAL_BRAIN_RUNTIME = require('./migration-dual-brain-2');   // DB-2

const M9_DUAL_BRAIN_FOOTPRINTS = require('./migration-dual-brain-3');   // DB-3

const M10_DUAL_BRAIN_HANDOFF = require('./migration-dual-brain-4');   // DB-5.9

const MIGRATIONS = [
  { version: 1, name: 'core_tables', sql: M1_TABLES },
  { version: 2, name: 'indexes_and_integrity_triggers', sql: M2_INDEXES_AND_GUARDS },
  { version: 3, name: 'job_control_plane', sql: M3_JOB_CONTROL },
  { version: 4, name: 'authorization_evidence', sql: M4_AUTHORIZATION_EVIDENCE },
  { version: 5, name: 'sale_collector', sql: M5_SALE_COLLECTOR },
  { version: 6, name: 'sale_provenance', sql: M6_SALE_PROVENANCE },
  { version: 7, name: 'dual_brain_control_plane', sql: M7_DUAL_BRAIN },
  { version: 8, name: 'dual_brain_runtime_models', sql: M8_DUAL_BRAIN_RUNTIME },
  { version: 9, name: 'dual_brain_model_footprints', sql: M9_DUAL_BRAIN_FOOTPRINTS },
  { version: 10, name: 'dual_brain_handoff', sql: M10_DUAL_BRAIN_HANDOFF }
];

module.exports = { MIGRATIONS };

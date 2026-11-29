'use strict';
/* Migration 7 (DB-1): Dual-Brain control plane in the SAME registry file as Model Studio and the learning engine.
 * Rules the database itself enforces (a bug or a hostile adapter in the application cannot bypass them):
 *   - a run reaches `verified` only if an independent verification PASSED the run's latest implementation artifact, byte for byte (sha256);
 *   - run states move only along the legal graph, terminal states are final;
 *   - the event journal is append-only with contiguous sequence numbers per run;
 *   - artifacts and verifications are immutable;
 *   - at most ONE compute lease is active at any time (inference and training share it). */
module.exports = `
CREATE TABLE runtime_models (
  model_key TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('planner','coder')),
  runtime TEXT NOT NULL CHECK (runtime IN ('mock','ollama')),
  est_memory_mb INTEGER NOT NULL CHECK (est_memory_mb >= 0),
  enabled INTEGER NOT NULL DEFAULT 1
);
INSERT INTO runtime_models(model_key, display_name, role, runtime, est_memory_mb) VALUES ('mock-planner', 'Mock Brain A (deterministic)', 'planner', 'mock', 512);
INSERT INTO runtime_models(model_key, display_name, role, runtime, est_memory_mb) VALUES ('mock-coder', 'Mock Brain B (deterministic)', 'coder', 'mock', 512);

CREATE TABLE agent_capability_policies (
  agent TEXT PRIMARY KEY CHECK (agent IN ('brain_a','brain_b','verifier')),
  capabilities_json TEXT NOT NULL
);
INSERT INTO agent_capability_policies(agent, capabilities_json) VALUES ('brain_a', '["plan.propose","review.propose"]');
INSERT INTO agent_capability_policies(agent, capabilities_json) VALUES ('brain_b', '["patch.propose"]');
INSERT INTO agent_capability_policies(agent, capabilities_json) VALUES ('verifier', '["verify.run"]');
CREATE TRIGGER policies_fixed BEFORE UPDATE ON agent_capability_policies BEGIN SELECT RAISE(ABORT, 'capability policies are fixed in this build'); END;
CREATE TRIGGER policies_no_insert BEFORE INSERT ON agent_capability_policies WHEN (SELECT COUNT(*) FROM agent_capability_policies) >= 3 BEGIN SELECT RAISE(ABORT, 'capability policies are fixed in this build'); END;
CREATE TRIGGER policies_no_delete BEFORE DELETE ON agent_capability_policies BEGIN SELECT RAISE(ABORT, 'capability policies are fixed in this build'); END;

CREATE TABLE dual_runs (
  run_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  goal_sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('created','awaiting_approval','approved','planning','executing','verifying','repairing','verified','failed','cancelled','blocked')),
  brain_a_model TEXT NOT NULL REFERENCES runtime_models(model_key),
  brain_b_model TEXT NOT NULL REFERENCES runtime_models(model_key),
  repair_limit INTEGER NOT NULL CHECK (repair_limit BETWEEN 0 AND 5),
  repairs_used INTEGER NOT NULL DEFAULT 0,
  params_hash TEXT NOT NULL,
  failure_code TEXT,
  failure_detail TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE TRIGGER dual_runs_identity_fixed BEFORE UPDATE OF run_id, goal, goal_sha256, brain_a_model, brain_b_model, repair_limit, params_hash ON dual_runs BEGIN SELECT RAISE(ABORT, 'a run''s goal, models and limits are fixed once created'); END;
CREATE TRIGGER dual_runs_flow BEFORE UPDATE OF status ON dual_runs WHEN NEW.status != OLD.status AND NOT (
  (OLD.status = 'created' AND NEW.status IN ('awaiting_approval','cancelled')) OR
  (OLD.status = 'awaiting_approval' AND NEW.status IN ('approved','cancelled')) OR
  (OLD.status = 'approved' AND NEW.status IN ('planning','blocked','cancelled')) OR
  (OLD.status = 'planning' AND NEW.status IN ('executing','failed','cancelled','blocked')) OR
  (OLD.status = 'executing' AND NEW.status IN ('verifying','failed','cancelled','blocked')) OR
  (OLD.status = 'verifying' AND NEW.status IN ('verified','repairing','failed','cancelled')) OR
  (OLD.status = 'repairing' AND NEW.status IN ('verifying','failed','cancelled','blocked')) OR
  (OLD.status = 'blocked' AND NEW.status IN ('approved','cancelled'))
) BEGIN SELECT RAISE(ABORT, 'illegal run state change'); END;
CREATE TRIGGER dual_runs_verified_only_by_verifier BEFORE UPDATE OF status ON dual_runs WHEN NEW.status = 'verified' AND NOT EXISTS (
  SELECT 1 FROM dual_verifications v JOIN dual_artifacts a ON a.artifact_id = v.artifact_id
  WHERE v.run_id = NEW.run_id AND v.verdict = 'pass' AND v.verifier = 'independent-verifier-1' AND a.kind = 'patch_proposal' AND a.sha256 = v.artifact_sha256
    AND a.artifact_id = (SELECT artifact_id FROM dual_artifacts WHERE run_id = NEW.run_id AND kind = 'patch_proposal' ORDER BY seq DESC LIMIT 1)
) BEGIN SELECT RAISE(ABORT, 'a run is verified only by an independent verification of its latest implementation'); END;
CREATE TRIGGER dual_runs_no_insert_verified BEFORE INSERT ON dual_runs WHEN NEW.status != 'created' BEGIN SELECT RAISE(ABORT, 'a run starts as created'); END;
CREATE TRIGGER dual_runs_no_delete BEFORE DELETE ON dual_runs BEGIN SELECT RAISE(ABORT, 'runs are kept for audit'); END;

CREATE TABLE dual_events (
  run_id TEXT NOT NULL REFERENCES dual_runs(run_id),
  seq INTEGER NOT NULL,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL CHECK (actor IN ('user','orchestrator','brain_a','brain_b','verifier','system')),
  detail_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (run_id, seq)
);
CREATE TRIGGER dual_events_contiguous BEFORE INSERT ON dual_events WHEN NEW.seq != COALESCE((SELECT MAX(seq) FROM dual_events WHERE run_id = NEW.run_id), 0) + 1 BEGIN SELECT RAISE(ABORT, 'event sequence must be contiguous'); END;
CREATE TRIGGER dual_events_no_update BEFORE UPDATE ON dual_events BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER dual_events_no_delete BEFORE DELETE ON dual_events BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;

CREATE TABLE dual_tasks (
  task_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES dual_runs(run_id),
  ord INTEGER NOT NULL,
  owner TEXT NOT NULL CHECK (owner IN ('brain_a','brain_b')),
  kind TEXT NOT NULL CHECK (kind IN ('plan','implement','repair')),
  status TEXT NOT NULL CHECK (status IN ('pending','running','done','failed','skipped')),
  contract_json TEXT NOT NULL,
  contract_sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE TRIGGER dual_tasks_contract_fixed BEFORE UPDATE OF contract_json, contract_sha256, owner, kind, run_id ON dual_tasks BEGIN SELECT RAISE(ABORT, 'a task contract is immutable'); END;

CREATE TABLE dual_artifacts (
  artifact_id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  run_id TEXT NOT NULL REFERENCES dual_runs(run_id),
  task_id TEXT REFERENCES dual_tasks(task_id),
  kind TEXT NOT NULL CHECK (kind IN ('plan','patch_proposal','report')),
  producer TEXT NOT NULL CHECK (producer IN ('brain_a','brain_b','verifier','orchestrator')),
  sha256 TEXT NOT NULL,
  rel TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_dual_artifacts_seq ON dual_artifacts(run_id, seq);
CREATE TRIGGER dual_artifacts_producer_matches BEFORE INSERT ON dual_artifacts WHEN NOT ((NEW.kind = 'plan' AND NEW.producer = 'brain_a') OR (NEW.kind = 'patch_proposal' AND NEW.producer = 'brain_b') OR (NEW.kind = 'report' AND NEW.producer IN ('verifier','orchestrator'))) BEGIN SELECT RAISE(ABORT, 'that producer may not create that kind of artifact'); END;
CREATE TRIGGER dual_artifacts_no_update BEFORE UPDATE ON dual_artifacts BEGIN SELECT RAISE(ABORT, 'artifacts are immutable'); END;
CREATE TRIGGER dual_artifacts_no_delete BEFORE DELETE ON dual_artifacts BEGIN SELECT RAISE(ABORT, 'artifacts are immutable'); END;

CREATE TABLE dual_verifications (
  verification_id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES dual_runs(run_id),
  artifact_id TEXT NOT NULL REFERENCES dual_artifacts(artifact_id),
  artifact_sha256 TEXT NOT NULL,
  verifier TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('pass','fail')),
  checks_json TEXT NOT NULL DEFAULT '[]',
  decided_at TEXT NOT NULL
);
CREATE TRIGGER dual_verifications_no_update BEFORE UPDATE ON dual_verifications BEGIN SELECT RAISE(ABORT, 'verifications are append-only'); END;
CREATE TRIGGER dual_verifications_no_delete BEFORE DELETE ON dual_verifications BEGIN SELECT RAISE(ABORT, 'verifications are append-only'); END;

CREATE TABLE dual_checkpoints (
  run_id TEXT NOT NULL REFERENCES dual_runs(run_id),
  seq INTEGER NOT NULL,
  status TEXT NOT NULL,
  state_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE compute_leases (
  lease_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('inference','training')),
  owner_id TEXT NOT NULL,
  model_key TEXT,
  est_memory_mb INTEGER NOT NULL,
  measured_free_mb INTEGER,
  state TEXT NOT NULL CHECK (state IN ('active','released','refused')),
  reason TEXT,
  acquired_at TEXT NOT NULL,
  released_at TEXT
);
CREATE UNIQUE INDEX idx_one_active_lease ON compute_leases((1)) WHERE state = 'active';
CREATE TRIGGER compute_leases_flow BEFORE UPDATE OF state ON compute_leases WHEN NOT (OLD.state = NEW.state OR (OLD.state = 'active' AND NEW.state = 'released')) BEGIN SELECT RAISE(ABORT, 'a lease can only be released'); END;
CREATE TRIGGER compute_leases_no_delete BEFORE DELETE ON compute_leases BEGIN SELECT RAISE(ABORT, 'leases are kept for audit'); END;
`;

'use strict';
/* Migration 10 (DB-5.9): the controlled hand-off of a structurally checked Dual-Brain proposal to the native coding agent.
 * A hand-off row is IMMUTABLE in everything that defines what was approved (the proposal's hash, the exact files and their hashes, the exact test commands, the
 * state of the target files when it was prepared, and the hash that binds them); only its lifecycle (approval, expiry, hand-over, the last assessment, the
 * reported test runs) can change, and only along a fixed flow. Rows are kept for audit and are never deleted. */
module.exports = `
CREATE TABLE dual_handoffs (
  handoff_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES dual_runs(run_id),
  artifact_id TEXT NOT NULL REFERENCES dual_artifacts(artifact_id),
  proposal_sha256 TEXT NOT NULL CHECK (length(proposal_sha256) = 64),
  handoff_hash TEXT NOT NULL CHECK (length(handoff_hash) = 64),
  files_json TEXT NOT NULL,
  commands_json TEXT NOT NULL,
  base_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('prepared','approved','handed_off','cancelled','expired')),
  take_count INTEGER NOT NULL DEFAULT 0 CHECK (take_count >= 0 AND take_count <= 3),
  created_at TEXT NOT NULL,
  approved_at TEXT,
  expires_at TEXT,
  handed_off_at TEXT,
  tests_json TEXT,
  last_assessment_json TEXT,
  assessed_at TEXT,
  CHECK (status NOT IN ('approved','handed_off') OR (approved_at IS NOT NULL AND expires_at IS NOT NULL))
);
CREATE INDEX dual_handoffs_run ON dual_handoffs(run_id, created_at);
CREATE TRIGGER dual_handoffs_identity_fixed BEFORE UPDATE OF handoff_id, run_id, artifact_id, proposal_sha256, handoff_hash, files_json, commands_json, base_json, created_at ON dual_handoffs
BEGIN SELECT RAISE(ABORT, 'what a hand-off approves is fixed once it is prepared'); END;
CREATE TRIGGER dual_handoffs_flow BEFORE UPDATE OF status ON dual_handoffs WHEN NEW.status != OLD.status AND NOT (
  (OLD.status = 'prepared' AND NEW.status IN ('approved','cancelled','expired')) OR
  (OLD.status = 'approved' AND NEW.status IN ('handed_off','cancelled','expired')) OR
  (OLD.status = 'handed_off' AND NEW.status IN ('cancelled','expired'))
) BEGIN SELECT RAISE(ABORT, 'illegal hand-off transition'); END;
CREATE TRIGGER dual_handoffs_no_insert_approved BEFORE INSERT ON dual_handoffs WHEN NEW.status != 'prepared' OR NEW.take_count != 0
BEGIN SELECT RAISE(ABORT, 'a hand-off starts prepared and untaken'); END;
CREATE TRIGGER dual_handoffs_only_checked_patch BEFORE INSERT ON dual_handoffs WHEN NOT EXISTS (
  SELECT 1 FROM dual_artifacts a WHERE a.artifact_id = NEW.artifact_id AND a.run_id = NEW.run_id AND a.kind = 'patch_proposal' AND a.sha256 = NEW.proposal_sha256
) OR NOT EXISTS (
  SELECT 1 FROM dual_verifications v WHERE v.artifact_id = NEW.artifact_id AND v.artifact_sha256 = NEW.proposal_sha256 AND v.verdict = 'pass'
) BEGIN SELECT RAISE(ABORT, 'only a patch proposal that passed the structural check, with its exact hash, can be handed off'); END;
CREATE TRIGGER dual_handoffs_no_delete BEFORE DELETE ON dual_handoffs BEGIN SELECT RAISE(ABORT, 'hand-offs are kept for audit'); END;
`;

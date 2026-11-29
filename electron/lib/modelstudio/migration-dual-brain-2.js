'use strict';
/* Migration 8 (DB-2): real runtime models (served by a local Ollama) and the record of what was observed about them.
 * The two TARGET models of the Dual-Brain design are registered, but being registered is not being installed: a run can use an Ollama model only if the
 * latest probe saw it installed. Nothing here downloads anything. The two installed stand-ins let the adapters be verified on real inference. */
module.exports = `
INSERT INTO runtime_models(model_key, display_name, role, runtime, est_memory_mb) VALUES ('gpt-oss:20b', 'gpt-oss 20B (planner, target)', 'planner', 'ollama', 14000);
INSERT INTO runtime_models(model_key, display_name, role, runtime, est_memory_mb) VALUES ('qwen3.5:9b', 'Qwen3.5 9B (coder, target)', 'coder', 'ollama', 7000);
INSERT INTO runtime_models(model_key, display_name, role, runtime, est_memory_mb) VALUES ('qwen2.5:7b-instruct', 'Qwen2.5 7B Instruct (planner, stand-in)', 'planner', 'ollama', 5500);
INSERT INTO runtime_models(model_key, display_name, role, runtime, est_memory_mb) VALUES ('qwen2.5-coder:7b', 'Qwen2.5 Coder 7B (coder, stand-in)', 'coder', 'ollama', 5500);
CREATE TABLE runtime_probes (
  probe_id INTEGER PRIMARY KEY AUTOINCREMENT,
  model_key TEXT NOT NULL REFERENCES runtime_models(model_key),
  probed_at TEXT NOT NULL,
  server_version TEXT,
  installed INTEGER NOT NULL,
  size_bytes INTEGER,
  digest TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_runtime_probes_model ON runtime_probes(model_key, probe_id);
CREATE TRIGGER runtime_probes_no_update BEFORE UPDATE ON runtime_probes BEGIN SELECT RAISE(ABORT, 'probes are append-only'); END;
CREATE TRIGGER runtime_probes_no_delete BEFORE DELETE ON runtime_probes BEGIN SELECT RAISE(ABORT, 'probes are append-only'); END;
`;

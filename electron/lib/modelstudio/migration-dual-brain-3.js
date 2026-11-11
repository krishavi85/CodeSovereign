'use strict';
/* Migration 9 (DB-3): what a model was actually seen to occupy. Admission starts from the registered estimate and, once a model has been loaded
 * and measured through the server's own report, uses the measurement (plus a margin) instead. A measurement is an observation, never a permission. */
module.exports = `
CREATE TABLE model_footprints (
  model_key TEXT PRIMARY KEY REFERENCES runtime_models(model_key),
  measured_mb INTEGER NOT NULL CHECK (measured_mb > 0),
  samples INTEGER NOT NULL DEFAULT 1,
  measured_at TEXT NOT NULL,
  source TEXT NOT NULL
);
`;

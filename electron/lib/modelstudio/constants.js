'use strict';
/* Sovereign Model Studio (SMS): shared constants. Application-level controls only; nothing here is OS isolation. */

const FLAG_KEY = 'modelStudioEnabled';           // desktop-state.json key; absent or anything but `true` means OFF
const FLAG_ENV = 'CODESOVEREIGN_MODEL_STUDIO';   // '1' also enables it (developer convenience); never the other way round
const AGENTS = ['codesovereign', 'sovereignmind', 'sovereignclaw'];
const RUNTIMES = ['ollama', 'llama.cpp', 'lmstudio', 'compatible-server'];

const JOB_STATES = ['CREATED', 'PREFLIGHT', 'QUEUED', 'STARTING', 'RUNNING', 'VALIDATING', 'COMPLETED', 'PAUSE_REQUESTED', 'PAUSED', 'CANCEL_REQUESTED', 'CANCELLED', 'FAILED', 'BLOCKED', 'RECOVERABLE'];
const TERMINAL_STATES = ['COMPLETED', 'CANCELLED', 'FAILED', 'BLOCKED'];

const BLOCK = {
  RESOURCE: 'BLOCKED_RESOURCE',               // the host cannot do the requested training
  NOT_IMPLEMENTED: 'BLOCKED_NOT_IMPLEMENTED', // this build has no training worker (PR 3)
  DATASET: 'BLOCKED_DATASET',                 // dataset missing, not ready, not a training dataset, or failed integrity check
  MODEL: 'BLOCKED_MODEL',                     // base model not approved / not pinned
  POLICY: 'BLOCKED_POLICY',                   // a forbidden option was requested
  PERMISSION: 'BLOCKED_PERMISSION'            // a required approval is missing, expired, used, or bound to other parameters
};

// what a job may be authorised for: each scope is a separate, single-use approval bound to the exact job parameters
const APPROVAL_SCOPES = ['model_download', 'training_data_access', 'subprocess_execution', 'resource_budget', 'output_location'];

const REDACTION_VERSION = 'sms-redact-1';
const DATASET_FACTORY_VERSION = '1';
const SPLIT_ALGORITHM = 'repo-group-hash-v1';
const DEFAULT_SPLIT = { train: 0.85, validation: 0.10, test: 0.05 };

module.exports = { FLAG_KEY, FLAG_ENV, AGENTS, RUNTIMES, JOB_STATES, TERMINAL_STATES, BLOCK, APPROVAL_SCOPES, REDACTION_VERSION, DATASET_FACTORY_VERSION, SPLIT_ALGORITHM, DEFAULT_SPLIT };

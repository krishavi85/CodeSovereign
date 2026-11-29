'use strict';
/* Hosted GPU (Kaggle batch jobs): shared constants. Application-level controls only; nothing here is OS isolation. */

const LIMITS = Object.freeze({
  maxPrompts: 200, maxPromptChars: 8000, maxTotalBytes: 200 * 1024,
  minMinutes: 15, maxMinutes: 120, defaultMinutes: 30,
  maxOutputTokens: 1024, maxResultBytes: 5 * 1024 * 1024, maxAnswerChars: 20000,
  pollMs: 60000
});

// digests are the first 12 characters of the Ollama model digest; only an enabled model can be used
const MODELS = Object.freeze({
  'qwen3.5:9b': Object.freeze({ digest: '56671c2ab938', enabled: true, think: false, estMb: 7000 }),
  'qwen2.5-coder:7b': Object.freeze({ digest: 'dae161e27b0e', enabled: false, think: undefined, estMb: 5500 }),
  'gpt-oss:20b': Object.freeze({ digest: 'f38aa0c53da5', enabled: false, think: 'low', estMb: 14000 })
});

const OPTIONS = Object.freeze({ temperature: 0, seed: 7, num_ctx: 8192 });
const OLLAMA_VERSION = '0.40.18';
const MIN_CLI = '2.2.5';

const TERMINAL = Object.freeze(['COMPLETED', 'FAILED', 'DISCARDED']);
const ACTIVE_KAGGLE = Object.freeze(['SUBMITTING', 'QUEUED', 'RUNNING', 'DOWNLOADING', 'SUBMIT_UNKNOWN']);
const TRANSITIONS = Object.freeze({
  PREPARED: ['SUBMITTING', 'RUNNING', 'DISCARDED'],            // RUNNING directly is a local run
  SUBMITTING: ['QUEUED', 'SUBMIT_UNKNOWN', 'FAILED'],
  SUBMIT_UNKNOWN: ['QUEUED', 'RUNNING', 'DOWNLOADING', 'FAILED'],
  QUEUED: ['RUNNING', 'DOWNLOADING', 'FAILED'],
  RUNNING: ['DOWNLOADING', 'COMPLETED', 'FAILED', 'DISCARDED'],   // COMPLETED/DISCARDED directly: local run / local cancel
  DOWNLOADING: ['COMPLETED', 'FAILED'],
  COMPLETED: [], FAILED: [], DISCARDED: []
});

module.exports = { LIMITS, MODELS, OPTIONS, OLLAMA_VERSION, MIN_CLI, TERMINAL, ACTIVE_KAGGLE, TRANSITIONS };

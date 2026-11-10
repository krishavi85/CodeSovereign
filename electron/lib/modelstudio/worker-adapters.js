'use strict';
/* Training-framework adapters: the boundary between the job manager (framework-neutral: states, approvals, resources, logs, outputs)
 * and whatever actually runs a fine-tune. An adapter DESCRIBES itself; the manager decides whether to run it.
 *
 *   { id, label, available, real, script, requires:[approval scopes], needs:{accelerator}, estimate(params) -> {ramGB, diskGB, vramGB, minutes} }
 *
 * `script` is a fixed file inside the application: the page can name an adapter id, never a program. Only the deterministic `mock`
 * adapter is available. The real adapters are declared so the job manager, approvals and UI can already treat them correctly, but they
 * are unavailable: no framework code, no weights download and no real training exists in this build. */
const path = require('path');

const MOCK_STEP_MB = 0.001;     // the mock writes a few hundred bytes per checkpoint

const ADAPTERS = {
  mock: {
    id: 'mock', label: 'Mock worker (deterministic test workload; NOT training)', available: true, real: false,
    script: path.join(__dirname, 'worker-mock.js'),
    requires: ['training_data_access', 'subprocess_execution', 'resource_budget', 'output_location'],
    needs: { accelerator: 'none' },
    estimate: (p) => ({ ramGB: 0.1, diskGB: Math.max(0.0001, Math.ceil(p.workload.steps / 4) * MOCK_STEP_MB / 1024), vramGB: 0, minutes: Math.max(1, Math.ceil(p.workload.steps * 0.1 / 60)) })
  },
  'lora-bf16': {
    id: 'lora-bf16', label: 'LoRA bf16 fine-tune (Python framework; not implemented)', available: false, real: true, script: null,
    requires: ['model_download', 'training_data_access', 'subprocess_execution', 'resource_budget', 'output_location'],
    needs: { accelerator: 'cuda-24gb' },
    // planning figures consistent with capability.js (weights alone ~16.8 GiB in bf16): NOT measurements
    estimate: () => ({ ramGB: 32, diskGB: 40, vramGB: 24, minutes: 600 })
  }
};

const get = (id) => ADAPTERS[id] || null;
const list = () => Object.values(ADAPTERS).map((a) => ({ id: a.id, label: a.label, available: a.available, real: a.real, requires: a.requires.slice() }));

module.exports = { ADAPTERS, get, list };

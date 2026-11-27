'use strict';
/* Test doubles shared by the Hosted GPU controller tests: no network, no Kaggle CLI, no model. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHostedGpu } = require('../electron/lib/hosted-gpu/controller');

const fail = (code) => { const e = new Error(code); e.code = code; return e; };

function fakeCli(over) {
  const state = Object.assign({ owner: 'someone', hours: 27.78, push: 'submitted', status: [], files: null, logs: 'kaggle log', throws: {} }, over || {});
  const calls = [];
  const note = (name, args) => { calls.push([name].concat(args || [])); if (state.throws[name]) { const t = state.throws[name]; const code = Array.isArray(t) ? t.shift() : t; if (code) throw fail(code); } };
  return {
    isTestDouble: true, calls, state,
    count: (name) => calls.filter((c) => c[0] === name).length,
    version: async () => { note('version'); return '2.2.5'; },
    account: async () => { note('account'); return { owner: state.owner }; },
    quota: async () => { note('quota'); return { remainingHours: state.hours, refreshAt: '2026-11-28T00:00:00+00:00' }; },
    push: async (dir, minutes) => { note('push', [dir, minutes]); return { outcome: state.push, message: 'push ' + state.push }; },
    status: async (ref) => { note('status', [ref]); const s = state.status.length > 1 ? state.status.shift() : state.status[0]; return { status: s === undefined ? 'QUEUED' : s, raw: 'raw ' + s }; },
    output: async (ref, dir) => { note('output', [ref, dir]); if (state.files) state.files(dir); },
    logs: async (ref) => { note('logs', [ref]); return state.logs; },
    remove: async (ref) => { note('remove', [ref]); }
  };
}

function setup(over) {
  const o = over || {};
  const root = o.root || fs.mkdtempSync(path.join(os.tmpdir(), 'cs hgpu ctl '));
  const prompts = o.prompts || ['first made-up prompt', 'second made-up prompt'];
  const file = path.join(root, 'my prompts.json');
  fs.writeFileSync(file, JSON.stringify(prompts));
  const flag = o.flag || { on: o.off !== true, get() { return this.on; }, set(v) { this.on = v; } };
  const cli = o.cli || fakeCli();
  const dialogs = [];
  const answers = { value: true, during: null };
  const confirm = async (d) => { dialogs.push(d); if (answers.during) await answers.during(); return answers.value; };
  const dataDir = path.join(root, 'hostedgpu');
  const gpu = createHostedGpu(Object.assign({ dataDir, flag, confirm, pickFile: async () => file, cli, retryDelayMs: 0 }, o.deps || {}));
  const prepare = async (extra) => {
    const src = await gpu.pickPrompts();
    return (await gpu.prepare(Object.assign({ sourceId: src.sourceId, model: 'qwen3.5:9b', minutes: 30, maxOutputTokens: 64 }, extra || {}))).jobId;
  };
  const done = () => { try { gpu.internal.close(); } catch (_) { /* */ } if (!o.keep) fs.rmSync(root, { recursive: true, force: true }); };
  return { root, dataDir, file, flag, cli, dialogs, answers, gpu, prepare, done, prompts };
}

const code = async (fn) => { try { await fn(); return 'NONE'; } catch (e) { return e.code || e.message; } };

module.exports = { setup, fakeCli, code, fail };

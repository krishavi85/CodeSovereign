'use strict';
/* The only Hosted GPU code that runs the Kaggle CLI: no shell, fixed argument lists, a timeout, bounded output and a minimal environment.
 * It never reads a Kaggle credential file; the CLI does that itself. Everything the CLI prints is redacted before it leaves this file. */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { redact } = require('../builder-bridge');
const { MIN_CLI } = require('./constants');

const REF = /^[A-Za-z0-9_-]{1,60}\/codesovereign-job-[0-9a-f]{8}$/;
const ENV_ALLOW = ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOME'];
const MAX_OUTPUT = 2 * 1024 * 1024;
const err = (code, msg) => { const e = new Error(msg); e.code = code; return e; };
// answers that definitely mean "nothing was accepted": the CLI's own push error line, its checks before sending, and HTTP 4xx
const REFUSED = /Kernel push error:|Invalid folder|Metadata file not found|Source file not found|A valid [^\n]{1,80} must be specified|\b4\d\d Client Error/i;
const NOT_FOUND = /Permission 'kernels\.get' was denied|\b404 Client Error/;

function minimalEnv(source) {
  const env = { PYTHONIOENCODING: 'utf-8' };
  for (const key of ENV_ALLOW) {
    const found = Object.keys(source).find((k) => k.toLowerCase() === key.toLowerCase());
    if (found && source[found] !== undefined) env[key] = source[found];
  }
  return env;
}

function findKaggle(deps) {
  const platform = (deps && deps.platform) || process.platform;
  const env = (deps && deps.env) || process.env;
  const exists = (deps && deps.exists) || fs.existsSync;
  const readdir = (deps && deps.readdir) || fs.readdirSync;
  const win = platform === 'win32';
  const name = win ? 'kaggle.exe' : 'kaggle';
  const pathVar = env.PATH || env.Path || '';
  for (const dir of pathVar.split(win ? ';' : ':')) {
    if (dir && (win ? path.win32 : path.posix).isAbsolute(dir) && exists(path.join(dir, name))) return path.join(dir, name);
  }
  if (!win || !env.APPDATA) return null;
  const root = path.join(env.APPDATA, 'Python');
  let versions = [];
  try { versions = readdir(root).filter((d) => /^Python3\d*$/.test(d)).sort((a, b) => b.length - a.length || b.localeCompare(a)); } catch (_) { return null; }
  for (const v of versions) { const f = path.join(root, v, 'Scripts', name); if (exists(f)) return f; }
  return null;
}

function defaultRun(exe, args, opts) {
  return new Promise((resolve) => {
    execFile(exe, args, { shell: false, windowsHide: true, timeout: opts.timeoutMs, maxBuffer: MAX_OUTPUT, env: minimalEnv(process.env), encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), timedOut: !!(error && error.killed) });
    });
  });
}

const older = (a, b) => {
  const x = a.split('.').map(Number); const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return false;
};

function createKaggleCli(deps) {
  const exePath = deps.exePath;
  const run = deps.run || defaultRun;

  // returns { out, code, timedOut }; throws only when the CLI is missing or says we are signed out
  async function invoke(args, timeoutMs) {
    const exe = exePath();
    if (!exe) throw err('CLI_MISSING', 'the Kaggle command line tool was not found');
    const r = await run(exe, args, { timeoutMs });
    const out = redact((r.stdout + (r.stderr ? '\n' + r.stderr : '')).trim());
    if (/^\s*Authentication required/m.test(out)) throw err('SIGNED_OUT', 'Kaggle sign-in is needed');
    return { out, stdout: r.stdout, code: r.code, timedOut: r.timedOut };
  }
  async function read(args, timeoutMs) {
    const r = await invoke(args, timeoutMs || 60000);
    if (r.code !== 0 || r.timedOut) {
      const e = err('CLI_FAILED', r.timedOut ? 'Kaggle did not answer in time' : 'the Kaggle command failed: ' + r.out.slice(-200));
      e.notFound = !r.timedOut && NOT_FOUND.test(r.out);
      throw e;
    }
    return r;
  }
  const checkRef = (ref) => { if (!REF.test(String(ref))) throw err('BAD_REF', 'not one of this application\'s jobs'); return ref; };

  return {
    isTestDouble: !!deps.run,
    async version() {
      const m = /Kaggle (?:CLI|API) (\d+\.\d+\.\d+)/.exec((await read(['--version'], 30000)).out);
      if (!m || older(m[1], MIN_CLI)) throw err('CLI_TOO_OLD', 'Kaggle CLI ' + MIN_CLI + ' or newer is needed');
      return m[1];
    },
    async account() {
      const m = /^- username:\s*([A-Za-z0-9_-]{1,60})\s*$/m.exec((await read(['config', 'view'])).out);
      if (!m) throw err('SIGNED_OUT', 'Kaggle did not report an account name');
      return { owner: m[1] };
    },
    async quota() {
      const r = await read(['quota', '--format', 'json']);
      try {
        const gpu = JSON.parse(r.stdout.slice(r.stdout.indexOf('['))).find((x) => x.resource === 'GPU');
        const hours = /^(\d+(?:\.\d+)?)h$/.exec(gpu.remaining)[1];
        return { remainingHours: Number(hours), refreshAt: String(gpu.refreshAt).slice(0, 40) };
      } catch (_) { throw err('QUOTA_UNREADABLE', 'the GPU quota could not be read'); }
    },
    async push(dir, minutes) {
      const r = await invoke(['kernels', 'push', '-p', dir, '--accelerator', 'NvidiaTeslaT4', '-t', String(minutes * 60)], 180000);
      const message = r.out.slice(-300);
      if (!r.timedOut && /successfully pushed/i.test(r.out)) return { outcome: 'submitted', message };
      // a server error or a dropped connection can arrive after Kaggle accepted the push, so only a definite refusal counts as one
      if (!r.timedOut && REFUSED.test(r.out)) return { outcome: 'rejected', message };
      return { outcome: 'unknown', message };
    },
    async status(ref) {
      const r = await read(['kernels', 'status', checkRef(ref)]);
      const m = /KernelWorkerStatus\.([A-Z_]{1,40})/.exec(r.out);
      return { status: m ? m[1] : null, raw: r.out.slice(0, 200) };
    },
    async output(ref, dir) { await read(['kernels', 'output', checkRef(ref), '-p', dir, '-o', '--file-pattern', '^results\\.json$'], 300000); },
    async logs(ref) { return (await read(['kernels', 'logs', checkRef(ref)], 120000)).out.slice(-20000); },
    async remove(ref) { await read(['kernels', 'delete', checkRef(ref), '-y']); }
  };
}

module.exports = { createKaggleCli, findKaggle, minimalEnv };

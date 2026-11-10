'use strict';
/* Resource management for training jobs: measure the host, estimate what an adapter needs for a request, and refuse requests that
 * exceed what the host (or the user's own budget) allows. Pure functions + one filesystem read (free disk space).
 * A Ryzen 7 laptop with 32 GB RAM and an integrated GPU is NOT treated as suitable for full 9B training: the real adapter's estimate
 * needs an NVIDIA GPU with >= 24 GB (see capability.js) and this module refuses accordingly. */
const fs = require('fs');
const os = require('os');
const capability = require('./capability');

const DISK_RESERVE_GB = 2;            // never fill the disk completely
const RAM_FRACTION = 0.8;             // a job may use at most this share of FREE memory
const LIMITS = { maxSteps: 100000, maxMinutes: 1440, maxDiskMB: 512000, maxRamGB: 1024 };

async function measure({ hardwareProbe, dir }) {
  let hw = null; try { hw = hardwareProbe ? await hardwareProbe() : null; } catch (_) { /* unknown host */ }
  let diskFreeGB = null;
  try { fs.mkdirSync(dir, { recursive: true }); const s = fs.statfsSync(dir); diskFreeGB = Math.round((Number(s.bavail) * Number(s.bsize)) / 1073741824 * 10) / 10; } catch (_) { /* unknown */ }
  const ramTotalGB = hw && hw.ram ? hw.ram.totalGB : Math.round(os.totalmem() / 1073741824 * 10) / 10;
  const ramFreeGB = hw && hw.ram && hw.ram.freeGB != null ? hw.ram.freeGB : Math.round(os.freemem() / 1073741824 * 10) / 10;
  const cls = capability.classify(hw);
  return { cpuThreads: (hw && hw.cpu && hw.cpu.cores) || (os.cpus() || []).length, ramTotalGB, ramFreeGB, diskFreeGB, accelerator: { kind: cls.gpuKind, vramGB: cls.vramGB, name: hw && hw.gpu ? hw.gpu.name : null }, trainsNineB: cls.trainsNineB, platform: process.platform };
}

/* -> { ok, reasons:[...], estimate, host, budget } ; `estimate` comes from the adapter, `budget` from the (validated) request */
function check(host, estimate, budget, adapter) {
  const reasons = [];
  if (adapter.needs && adapter.needs.accelerator === 'cuda-24gb' && !host.trainsNineB) reasons.push('this computer has no CUDA GPU with at least 24 GB of memory (' + host.accelerator.kind + ', ' + host.accelerator.vramGB + ' GB); full fine-tuning of a 9B-class model is not practical here, and a Ryzen 7 CPU with 32 GB RAM is not a substitute');
  if (estimate.ramGB > host.ramFreeGB * RAM_FRACTION) reasons.push('needs about ' + estimate.ramGB + ' GB RAM but only ' + host.ramFreeGB + ' GB is free (limit ' + Math.round(host.ramFreeGB * RAM_FRACTION * 10) / 10 + ' GB)');
  if (host.diskFreeGB != null && estimate.diskGB + DISK_RESERVE_GB > host.diskFreeGB) reasons.push('needs about ' + estimate.diskGB + ' GB of disk (plus ' + DISK_RESERVE_GB + ' GB kept free) but only ' + host.diskFreeGB + ' GB is free');
  if (host.diskFreeGB == null) reasons.push('free disk space could not be measured');
  if (estimate.vramGB > 0 && estimate.vramGB > host.accelerator.vramGB) reasons.push('needs ' + estimate.vramGB + ' GB of GPU memory but this computer has ' + host.accelerator.vramGB + ' GB');
  if (budget.maxRamGB > host.ramTotalGB * 0.9) reasons.push('the RAM budget (' + budget.maxRamGB + ' GB) exceeds 90% of this computer\'s memory (' + host.ramTotalGB + ' GB)');
  if (host.diskFreeGB != null && budget.maxDiskMB / 1024 > host.diskFreeGB - DISK_RESERVE_GB) reasons.push('the disk budget (' + budget.maxDiskMB + ' MB) exceeds the free disk space');
  if (estimate.ramGB > budget.maxRamGB) reasons.push('the RAM budget (' + budget.maxRamGB + ' GB) is below what the job needs (' + estimate.ramGB + ' GB)');
  if (estimate.diskGB * 1024 > budget.maxDiskMB) reasons.push('the disk budget (' + budget.maxDiskMB + ' MB) is below what the job needs (' + Math.round(estimate.diskGB * 1024) + ' MB)');
  if (budget.maxSteps > LIMITS.maxSteps || budget.maxMinutes > LIMITS.maxMinutes) reasons.push('the step or time budget exceeds the supported maximum');
  return { ok: reasons.length === 0, reasons };
}

module.exports = { measure, check, LIMITS, DISK_RESERVE_GB, RAM_FRACTION };

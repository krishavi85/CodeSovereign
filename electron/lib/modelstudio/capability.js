'use strict';
/* Hardware capability classification for fine-tuning. Input is the shape hardware.probe() already returns
 * ({ gpu:{vendor,name,vramGB}, effectiveVramGB, ram:{totalGB}, platform, cpu }). Pure function; no probing here.
 *
 * Arithmetic that is checkable: 9e9 parameters x 2 bytes (bf16) = 18e9 B = 16.8 GiB for the weights ALONE, before activations,
 * LoRA optimizer state, gradients and the CUDA context. The thresholds below are conservative planning figures, NOT measured
 * on any machine by this build. The spec's "~22 GB VRAM" figure and its advice against 4-bit QLoRA are unverified. */

const { BLOCK } = require('./constants');

const GB = 1;                                   // all figures in GB as hardware.probe reports them
const MATRIX = [
  { id: 'lora-bf16-9b', label: 'bf16 LoRA, 9B-class model', needs: { gpuKind: 'cuda', vramGB: 24, ramGB: 32 * GB }, basis: 'weights alone are ~16.8 GiB in bf16; 24 GB is a conservative floor, not a measured minimum (spec figure ~22 GB is unverified)' },
  { id: 'lora-bf16-3b', label: 'bf16 LoRA, up to ~3B-class model', needs: { gpuKind: 'cuda', vramGB: 12, ramGB: 16 * GB }, basis: 'planning figure, not measured' },
  { id: 'inference-only', label: 'local inference only (Ollama / llama.cpp)', needs: { gpuKind: 'any', vramGB: 0, ramGB: 8 * GB }, basis: 'CPU or integrated GPU can serve small quantized models; it cannot train this model class' }
];

function gpuKind(hw) {
  const g = (hw && hw.gpu) || {};
  const v = String(g.vendor || '').toLowerCase();
  if (v === 'nvidia') return 'cuda';
  if (v === 'apple') return 'metal';
  if (v === 'amd') return /radeon\s*(rx|pro|vii)\s*\d|instinct/i.test(String(g.name || '')) && Number(g.vramGB) >= 16 ? 'rocm-unsupported' : 'integrated-or-unsupported';
  if (v === 'intel') return 'integrated-or-unsupported';
  return 'none';
}

function classify(hw) {
  const kind = gpuKind(hw);
  const vram = Number((hw && hw.effectiveVramGB) != null ? hw.effectiveVramGB : (hw && hw.gpu && hw.gpu.vramGB) || 0) || 0;
  const ram = Number(hw && hw.ram && hw.ram.totalGB) || 0;
  const out = [];
  for (const m of MATRIX) {
    const n = m.needs;
    const gpuOk = n.gpuKind === 'any' || kind === n.gpuKind;
    out.push({ id: m.id, label: m.label, capable: gpuOk && vram >= n.vramGB && ram >= n.ramGB, basis: m.basis });
  }
  const best = (out.find((o) => o.capable) || {}).id || 'none';
  return { gpuKind: kind, vramGB: vram, ramGB: ram, tiers: out, best, trainsNineB: out[0].capable };
}

// What a training request gets on this host. Never starts anything.
function preflight(hw, req) {
  const device = (req && req.device) || 'auto';
  const c = classify(hw);
  const remediation = [];
  if (!c.trainsNineB) {
    remediation.push('Fine-tuning a 9B-class model with bf16 LoRA needs an NVIDIA CUDA GPU with at least 24 GB of VRAM (planning figure) and 32 GB of system RAM.');
    if (c.gpuKind === 'integrated-or-unsupported' || c.gpuKind === 'none') remediation.push('This computer has no CUDA GPU (' + (c.gpuKind === 'none' ? 'no GPU detected' : 'integrated or unsupported GPU') + '). It can still prepare datasets and run local inference.');
    if (c.gpuKind === 'cuda') remediation.push('The detected NVIDIA GPU has ' + c.vramGB + ' GB; at least 24 GB is required for this model.');
    remediation.push('Prepare and verify the dataset here, then train on a machine that meets the requirement (remote training is not implemented in this build).');
    if (device === 'cpu') remediation.unshift('A CPU-only run of a 9B model is refused: it would not finish in any practical time and may exhaust memory.');
    return { allowed: false, code: BLOCK.RESOURCE, device, host: c, remediation };
  }
  return { allowed: true, code: null, device, host: c, remediation: [] };
}

module.exports = { MATRIX, classify, preflight, gpuKind };

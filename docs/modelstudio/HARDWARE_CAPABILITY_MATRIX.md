# Hardware capability matrix

`electron/lib/modelstudio/capability.js` classifies the result of the existing `hardware.probe()` (CPU, RAM, GPU vendor/name/VRAM).
It is a pure function: it probes nothing and starts nothing.

## Checkable arithmetic

9 x 10^9 parameters x 2 bytes (bf16) = 18 x 10^9 bytes = **16.8 GiB for the weights alone**, before activations, LoRA optimizer
state, gradients and the CUDA context. So any "9B bf16 LoRA on a 16 GB card" claim is impossible; the exact floor above that is a
planning figure. The spec's "~22 GB" is **unverified**; this build uses a conservative **24 GB** floor and does not claim it was
measured on any machine.

## Tiers (planning figures, not measurements)

| Tier | Needs | Basis |
|---|---|---|
| `lora-bf16-9b` | NVIDIA CUDA GPU, >= 24 GB VRAM, >= 32 GB RAM | weights ~16.8 GiB + working memory |
| `lora-bf16-3b` | NVIDIA CUDA GPU, >= 12 GB VRAM, >= 16 GB RAM | planning figure |
| `inference-only` | any GPU or none, >= 8 GB RAM | CPU / integrated GPU can serve small quantized models |

AMD and Intel GPUs, Apple silicon and CPU-only hosts are **not** classified as able to train in this build (no ROCm / Metal /
CPU training path exists or was verified).

## Result for the dev host

Windows 11 laptop, Ryzen 7, 32 GB RAM, integrated Radeon (test fixture; the GPU name is visible only through Electron's GPU report):

* `trainsNineB: false`; best tier `inference-only`.
* Request `device: 'cpu'` -> **`BLOCKED_RESOURCE`**, remediation: a CPU-only 9B run is refused; needs an NVIDIA GPU with >= 24 GB and
  32 GB RAM; this computer can still prepare datasets and run local inference; train on a machine that meets the requirement
  (remote training is not implemented).
* `device: 'auto'` and `'gpu'` give the same verdict. Dataset preparation (PR 2) works on this host.

## Block codes

`BLOCKED_RESOURCE` (hardware) > `BLOCKED_POLICY` (forbidden option; listed first when present) > `BLOCKED_MODEL` (model not approved /
unpinned / license unverified) > `BLOCKED_NOT_IMPLEMENTED` (no training worker in this build). A job records the primary code and all
codes; a created job is parked at `BLOCKED` and nothing is started.

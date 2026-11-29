# ADR 0009: First target model and unverified claims

Status: accepted (PR 1/2).

## Decision

First target: Qwen/Qwen3.5-9B -> "SovereignCoder-9B-v1", bf16 LoRA, text/code only.

## Details

* Seeded in the registry as `unverified`: no pinned revision, license/context/architecture marked `unverified_from_spec`. A job requires an approved, revision-pinned, license-verified model.
* The public model card was read once (see BASELINE_VERIFICATION.md): it shows a 262,144 context and a hybrid layout, and describes a model with a vision encoder; the license was not seen. None of it is pinned to a revision.
* No weights were downloaded and nothing was trained.

## Trade-offs

PR 3 must decide how a text-only fine-tune of a vision-language checkpoint is done and tested.

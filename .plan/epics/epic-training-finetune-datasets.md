<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# EPIC: Training / Finetune + Dataset Curation

**Effort:** Large
**Type:** epic
**Tags:** training, finetune, datasets, lora, registry, licensing
**Overview:** (see sections below)


**Status:** In Progress
**Status Note:** In Progress — D1 chat-derived SFT builder and redacted export route landed on dev in `b1cb30d18` + `52c79db9c` (`src/datasets/`, `src/routes/datasets/export.ts`); DPO/image/audio export forms, gallery multi-select export and external trainer seams remain open.
**Priority:** High

## Summary

Training data loop for loop-lore: where training sets come from (asset/caption export), where training runs (external trainers via job seam vs local), and how trained models link back into the model registry. Closes the discovery→training gap owned by `epic-lora-discovery-application.md` and feeds the RSI dataset loop in `epic-recursive-self-improvement.md`.

## Scope

- Training-ready export fields: image + caption + prompt + model + LoRA + license; gap analysis of which fields exist in asset metadata today vs missing.
- Captioning pass: what `caption-route.ts` produces today and whether it is consistent enough for dataset captions or a prerequisite pass is needed.
- External trainer job seam: Kohya / OneTrainer API shape; minimal submission interface (API/workflow) and model-registry tracking (dataset hash → model link).
- License-safe filtering/dedup: content-hash + quality score + lineage gates before any export leaves the system.
- Smallest shippable slice: gallery multi-select → export ZIP/JSONL.

## Related Epics

- `epic-lora-discovery-application.md` — discovery→training gap (bridge owner)
- `epic-asset-lineage-provenance.md` — license-safe curation + provenance
- `epic-rag-assets-unified-storage-and-assistant-flows.md` — decomposition as dataset source
- `epic-recursive-self-improvement.md` — RSI dataset feed consumer
- `epic-finetune-eval-promotion-gate.md` — eval + promotion gate for trained artifacts (consumes this epic's exports)

## Tickets

- `TASK-generation-fact-capture-at-queue-time` (`31df5ce`, High, pre-existing) — capture rendered prompt + sampler params + seed at generation-queue time; fixes the B2 gap (emotion-avatar job records lack the rendered prompt).
- `TASK-character-identity-lora-flywheel-avatar-dataset-assembly-and` (`cce0386`, High) — per-character ai-toolkit dataset assembly from `character_avatars` + `asset_links`; depends on `31df5ce`.
- Eval/promotion-gate ticket owned by `epic-finetune-eval-promotion-gate.md`: `TASK-val-split-and-blake3-dataset-fingerprint-at-export` (`b03de66`, High).
- `TASK-in-comfyui-trainer-evaluation` (Low, deferred 2026-11-19) — revisit in-ComfyUI trainers only if train-outside/infer-inside is overturned; gated on stable core nodes and versioned datasets.


git issue: 3efca64

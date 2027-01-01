<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Config JSON schemas omit autoStart llamaSwap, honkbox and comfyui

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

packages/core/src/config/sections/generation/meta.ts:107-114 composes generation.autoStart properties from exactly two metas (llamaCppMeta + sdCppMeta), so the generated schemas (schemas/config.generation.schema.json, schemas/loop-lore-config.schema.json, schemas/loop-lore-config.toml.schema.json, schemas/env.schema.json — all derived from jsonSchema() in schema-class) contain NO autoStart.llamaSwap, autoStart.honkbox or autoStart.comfyui key, even though all three config interfaces exist and parse (packages/core/src/config/schema/auto-start.ts). Verified 2026-11-29 during the nc-comfyui-autostart lane: grep finds only llamaCpp and sdCpp under autoStart in every generated file, and regeneration reproduces the omission byte-for-byte. Fix: add llamaSwap/honkbox/comfyui metas to the meta composition (or widen the generator) so the JSON/TOML/env schemas document the full autoStart set, then regenerate via bun run config:generate-schema + config:generate-toml-schema + config:generate-env-schema and let the schemas - check gate hold freshness. Editors and external tooling that consume the published schema currently believe those keys are invalid.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete — `llamaSwapMeta`/`honkboxMeta`/`comfyuiMeta` added (`packages/core/src/config/sections/generation/{llama-swap,honkbox,comfy}.ts`) and composed in `meta.ts:107-118`; schemas regenerated with the repo generators (see Status Notes).
- [x] Tests passing — jsonSchema presence test (`schema-class.test.ts`: autoStart keys == comfyui/honkbox/llamaCpp/llamaSwap/sdCpp + required arrays) and loader round-trip tests (`load.test.ts`: honkbox all knobs; llamaSwap + comfyui already covered); 151 pass / 0 fail across the 9 touched-module test files (2 runs).
- [x] Documentation updated — CHANGELOG `### Fixed` bullet; schemas themselves are the documentation.

## Status Notes

- Landed in `tree/nc-comfyui-autostart` (worktree-only, NOT finalized). Generator commands run: `bun run config:generate-schema`, `bun run config:generate-toml-schema`, `bun run config:generate-env-schema`, `bun run config:generate-domain-schemas` — the last one owns `schemas/config.generation.schema.json` (a domain subset of the full schema); the other three own `loop-lore-config.schema.json`, `loop-lore-config.toml.schema.json` and `env.schema.json`. No generated file hand-edited; no migrations touched.
- Gates: `schemas - check`, `size - strict`, `dead - code (src files)` all PASS; `typecheck:core` + `typecheck:backend` exit 0.

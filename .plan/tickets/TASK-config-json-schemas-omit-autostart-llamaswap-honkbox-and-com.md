<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Config JSON schemas omit autoStart llamaSwap, honkbox and comfyui

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

packages/core/src/config/sections/generation/meta.ts:107-114 composes generation.autoStart properties from exactly two metas (llamaCppMeta + sdCppMeta), so the generated schemas (schemas/config.generation.schema.json, schemas/loop-lore-config.schema.json, schemas/loop-lore-config.toml.schema.json, schemas/env.schema.json — all derived from jsonSchema() in schema-class) contain NO autoStart.llamaSwap, autoStart.honkbox or autoStart.comfyui key, even though all three config interfaces exist and parse (packages/core/src/config/schema/auto-start.ts). Verified 2026-11-29 during the nc-comfyui-autostart lane: grep finds only llamaCpp and sdCpp under autoStart in every generated file, and regeneration reproduces the omission byte-for-byte. Fix: add llamaSwap/honkbox/comfyui metas to the meta composition (or widen the generator) so the JSON/TOML/env schemas document the full autoStart set, then regenerate via bun run config:generate-schema + config:generate-toml-schema + config:generate-env-schema and let the schemas - check gate hold freshness. Editors and external tooling that consume the published schema currently believe those keys are invalid.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

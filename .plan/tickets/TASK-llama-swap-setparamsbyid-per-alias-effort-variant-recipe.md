<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: llama-swap setParamsByID per-alias effort variant recipe

**Status:** Done
**Status Notes:** branch `llama-params-followons` (worktree tree/llama-params-followons; commit carrying this update lives on that branch). Sample `configs/config.llama-swap-effort-variants.example.yaml` (`${MODEL_ID}`, `${MODEL_ID}:high`, `${MODEL_ID}:low` via `filters.setParamsByID` mapping `chat_template_kwargs.reasoning_effort`) — machine-validated against the upstream llama-swap `config-schema.json` (ajv draft-07, result VALID) in a scratch probe; no src/ changes; doc section in `docs/guide/local-models.md` (deliberately NOT `docs/spec/integrations/llm-serving.md`, owned by in-flight `llama-effort-passthrough`).
**Priority:** low
**Effort:** Small
**Epic:** epic-llama-swap
**Tags:** llm, llama-swap, reasoning, config
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Document per-alias effort variants as config, not code.

**Context:**

Research .tmp/research/llama-cpp-custom-params-2026-11-27.md sections 3.4 and 4 rec 3. The reference config example normalizes effort per alias with setParamsByID (model, model:high, model:low mapping chat_template_kwargs.reasoning_effort) with no reload and no second weights copy.

**Acceptance Criteria:**

- [x] A sample config under configs/ shows the model plus :low/:high alias pattern via setParamsByID.
- [x] A short doc section explains when aliases beat per-request params (static variants) and when they lose (dynamic per-call levels).
- [x] No src/ changes; sample validates against the Part-1 config contract owned by epic-llama-swap.

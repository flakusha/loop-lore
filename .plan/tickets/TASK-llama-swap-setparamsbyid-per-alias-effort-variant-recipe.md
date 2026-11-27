<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: llama-swap setParamsByID per-alias effort variant recipe

**Status:** Not Started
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

- [ ] A sample config under configs/ shows the model plus :low/:high alias pattern via setParamsByID.
- [ ] A short doc section explains when aliases beat per-request params (static variants) and when they lose (dynamic per-call levels).
- [ ] No src/ changes; sample validates against the Part-1 config contract owned by epic-llama-swap.

<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: reasoning_format deepseek split for measurable reasoning

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-llama-swap
**Tags:** llm, llama-swap, reasoning
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Split thinking out of message content so effort levels become measurable.

**Context:**

Research .tmp/research/llama-cpp-custom-params-2026-11-27.md sections 1.2 and 4 rec 2. llama-server returns reasoning in message.reasoning_content only with reasoning_format deepseek; without it the scratchpad stays inline as <think> soup and timings.predicted_n cannot be attributed.

**Acceptance Criteria:**

- [ ] A provider option (or documented default) sends reasoning_format deepseek on the openai-compatible path.
- [ ] Tests assert the field is sent when enabled and omitted when not.
- [ ] Docs note the interaction: reasoning_content split plus timings gives per-level token counts for the measurement recipe.

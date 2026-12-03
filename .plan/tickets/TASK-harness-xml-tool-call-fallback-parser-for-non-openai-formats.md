<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Harness: XML tool-call fallback parser for non-OpenAI formats

**Status:** Not Started
**Priority:** Medium
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Add provider-agnostic fallback parser in generation loop that extracts tool calls from XML (function_calls/tool_call) when provider returns none. In-house regex, ~40 lines, no new dependency. Highest-value gap from harness-toolcall-improvement-review-2026-12-03.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

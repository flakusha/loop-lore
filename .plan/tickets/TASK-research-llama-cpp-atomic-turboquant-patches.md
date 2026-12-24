<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Research: llama.cpp.atomic (turboquant + patches)

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Epic:** epic-first-run-auto-setup
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Research the ../llama.cpp.atomic fork: patch set (turboquant + others), capabilities vs upstream llama.cpp, detection/integration as an optional backend variant behind llama.cpp, OS-level detection + custom binary path via configs. Output: .tmp/research/Research-llama-cpp-atomic.md. No code.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

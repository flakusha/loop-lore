<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Harness: promote web_search and sandbox_run as opt-in harness tools

**Status:** Not Started
**Priority:** Medium
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Expose web_search (delegate to MCP rivalsearchmcp/context7) and sandbox_run (delegate to context-mode ctx_execute) as harness tools behind LOOP_LORE_EXTERNAL_TOOLS=1, with role gating. No new dependencies.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

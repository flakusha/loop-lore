<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Fail in-flight rows left by retired or renamed instances

**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

The owner-scoped boot sweeps (migration `019_restart_sweep_owner_slug`) fail only rows owned by the booting instance or by no one. An instance whose slug changes (for example a port-derived slug after a port change) or that never boots again leaves its `generation_attempts`, `request_results`, `scenario_fragments`, emotion-avatar `generation_jobs`, `harness_queue_turns` and `background_jobs` rows in flight for good: attempts answer idempotent retries with 409, requests never reach a terminal state, fragments can never be claimed again. No instance liveness registry exists, and before owner scoping the global sweep covered these rows.

Acceptance Criteria:

- an operator-sanctioned way to fail or reassign the in-flight rows of one owner slug (admin endpoint or CLI command), dry-run by default, with an audit log entry
- a regression test
- the procedure documented in docs/guide/state-and-instances.md beside the restart-recovery rule

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Fail in-flight rows left by retired or renamed instances

**Status:** In Progress
**Priority:** low
**Effort:** Medium
**Epic:** epic-restart-recovery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

The owner-scoped boot sweeps (migration `019_restart_sweep_owner_slug`) fail only rows owned by the booting instance or by no one. An instance whose slug changes (for example a port-derived slug after a port change) or that never boots again leaves its `generation_attempts`, `request_results`, `scenario_fragments`, emotion-avatar `generation_jobs`, `harness_queue_turns` and `background_jobs` rows in flight for good: attempts answer idempotent retries with 409, requests never reach a terminal state, fragments can never be claimed again. No instance liveness registry exists, and before owner scoping the global sweep covered these rows.

Acceptance Criteria:

- an operator-sanctioned way to fail or reassign the in-flight rows of one owner slug (admin endpoint or CLI command), dry-run by default, with an audit log entry
- a regression test
- the procedure documented in docs/guide/state-and-instances.md beside the restart-recovery rule

**Context:** Owner scoping (migration `019_restart_sweep_owner_slug`) fixed the sibling-collision bug but introduced this gap: the former global sweep covered the rows of an instance that never boots again, and the owner-scoped sweep deliberately leaves them. Constraints: no instance liveness registry exists; the runtime is SQLite-only and sharing a database path across processes is warn-only, so the configuration is reachable but rare; the operator must stay in control — nothing is failed automatically. Alternatives considered: a per-instance heartbeat or lease column (needs a migration and a writer on every request path); falling back to a global sweep when an instance has been absent for a while (risks failing a slow sibling's live work); manual SQL (error-prone and unaudited). Chosen: an explicit operator command, dry-run by default.

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

**Status Notes:** Branch `restart-sweep-operator`, stacked on `restart-recovery` @ `55016ef738` (land `restart-recovery` first). Shipped as `POST /api/v1/admin/instances/sweep-owner` (dry-run by default, `dryRun: false` applies and audits). The harness queue stays in scope through `recoverInterruptedTurns` with the target slug; journaled `background_jobs` rows are failed, never resumed into the sweeping instance; IVSS fragments are failed, never adopted. Regressions: `src/server/operator-sweep.test.ts`, `src/server/operator-sweep-scopes.test.ts`, `src/routes/admin/owner-sweep.test.ts`, `src/db/owner-slug-scope.test.ts`.

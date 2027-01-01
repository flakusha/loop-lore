<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Async request results interrupted by restart fail at boot

**Status:** In Progress
**Status Note (2026-11-27):** Implemented on branch `restart-recovery` — `e8f1f8863` (sweeps); worktree-only, not landed; targeted suites and the narrow gates (md lint, changelog, size strict, coverage gaps) green.
**Priority:** medium
**Effort:** Small
**Epic:** epic-restart-recovery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** `reconcileInterruptedRequests` in `src/async/restart-reconcile.ts` fails `request_results` rows left `pending`/`in_progress` by a restart, writing the same columns the store's `fail` write uses.

**Context:** The `request_results` store (built by `TASK-async-request-response-result-store-separate-table-offload.md`, complete/fail hooks in `TASK-async-store-complete-fail-lifecycle-hooks.md`) has no boot hook; interrupted rows stay pending forever and the in-progress status endpoint keeps reporting them. The store only records status — there is no durable re-entry point, so the missing piece is a terminal sweep, not a pump. Registered in the boot registry (ticket TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md).

**Acceptance Criteria:**

- [x] `pending`/`in_progress` rows move to `failed` writing the same three columns as the store's `fail` write (`status`, `error = restart_interrupted`, `completed_at`)
- [x] progress and response columns are untouched; terminal rows are untouched; idempotent
- [x] the request status endpoint reports `failed` with the reason
- [x] the idempotency table backend never turns a swept row into a replay entry or an in-flight marker
- [x] storage failures propagate
- [x] registered in the boot registry

**Related:** `TASK-async-request-response-result-store-separate-table-offload.md`, `TASK-async-store-complete-fail-lifecycle-hooks.md`, `TASK-middleware-in-progress-status-endpoint-for-long-running-requ.md`, `TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md`

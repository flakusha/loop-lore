<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Generation attempts interrupted by restart fail at boot

**Status:** In Progress
**Status Note (2026-11-27):** Implemented on branch `restart-recovery` — `e8f1f8863` (sweeps); worktree-only, not landed; targeted suites and the narrow gates (md lint, changelog, size strict, coverage gaps) green.
**Priority:** high
**Effort:** Small
**Epic:** epic-restart-recovery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** `reconcileInterruptedAttempts` in `src/generation/cancellation-tracker/restart-reconcile.ts` fails attempts left in-flight by a restart so an idempotent retry is no longer answered with a permanent 409.

**Context:** `generation_attempts` carries `pending`/`processing`/`streaming` rows that survive a crash with no owning process; `hasInFlightGeneration` keeps reporting them in flight, so every retry of the same idempotent request gets a permanent 409. This was missed by the review (`.tmp/restart-review.md`). Terminal rows are untouched; the sweep is idempotent; registered in the boot registry (ticket TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md).

**Acceptance Criteria:**

- [x] `pending`/`processing`/`streaming` attempts move to `failed` with `error_message = restart_interrupted` and `completed_at` set
- [x] terminal rows are untouched; the sweep is idempotent
- [x] `hasInFlightGeneration` no longer reports a restarted attempt as in flight, so an idempotent retry is no longer answered with 409
- [x] storage failures propagate
- [x] the sweep is registered in the boot registry

**Related:** `epic-generation-flow-control.md`, `TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md`

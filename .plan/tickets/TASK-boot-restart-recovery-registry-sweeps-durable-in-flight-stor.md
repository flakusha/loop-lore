<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Boot restart-recovery registry sweeps durable in-flight stores

**Status:** In Progress
**Status Note (2026-11-27):** Implemented on branch `restart-recovery` — `20f98822b` (registry); worktree-only, not landed; targeted suites and the narrow gates (md lint, changelog, size strict, coverage gaps) green.
**Priority:** high
**Effort:** Medium
**Epic:** epic-restart-recovery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Add `src/server/restart-recovery.ts`: a boot registry that runs every registered restart reconciler sequentially before traffic, and `createBootReconcilers()` composing the real boot list.

**Context:** After a crash a durable row can stay in an in-flight state no live process owns. Today only emotion-avatar jobs (`reconcileInterruptedJobs` wired directly in `src/server/start.ts`) and the harness turn queue (`recoverAndPump` inside `initHarnessTurnQueue`) reconcile at boot; the `generation_attempts`, `request_results` and `scenario_fragments` stores get no sweep (audit `.tmp/restart-review.md`, ground truth `.tmp/research/restart-recovery-ground-truth-2026-11-27.md`). Contract: `RestartReconciler { id, run(context) -> Promise<ReconcileCounts> }`; reconcilers run in list order, every one is awaited, a rejection propagates (boot must not continue on a dead store); the registry runs in `start.ts` after migrations and before seeding/serve; one structured summary log line carries every reconciler id and counts plus a warn when any reconciler interrupted rows. Sweeps are terminal, never resumed, and global (one writer per database).

**Acceptance Criteria:**

- [x] `src/server/restart-recovery.ts` exports `RestartReconciler`, `runRestartRecovery(context, reconcilers)` and `createBootReconcilers()`
- [x] every reconciler is awaited in list order and a rejection propagates — nothing is fire-and-forget
- [x] one structured summary log line carries every reconciler id and its counts, plus a warn when any reconciler interrupted rows
- [x] `src/server/start.ts` runs the registry exactly once after migrations and before seeding/serve, replacing the direct `reconcileInterruptedJobs` call, with the emotion-avatar sweep registered unchanged
- [x] the harness turn queue keeps its own instance-scoped recovery in `initHarnessTurnQueue` and the module header documents why it is not registered
- [x] unit tests cover ordering, error propagation, summary reporting and the real boot list against a migrated test DB; `start.test.ts` stays green

**Related:** `TASK-emotion-avatar-job-restart-reconciliation.md`, `BUG-harness-queue-boot-recovery-fails-other-instances-inflight-t.md`, `TASK-generation-attempts-interrupted-by-restart-fail-at-boot.md`, `TASK-async-request-results-interrupted-by-restart-fail-at-boot.md`, `TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md`, `TASK-harness-queue-boot-recovery-reports-failure-instead-of-unobs.md`, `TASK-fail-in-flight-rows-left-by-retired-or-renamed-instances.md`

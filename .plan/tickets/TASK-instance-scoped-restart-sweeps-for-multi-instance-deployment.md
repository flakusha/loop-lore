<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Instance-scoped restart sweeps for multi-instance deployments

**Status:** Done
**Status Note (2026-11-27):** Implemented on branch `restart-recovery` — `34df85c13` (`019_restart_sweep_owner_slug`, `resolveInstanceSlugOrNull()`, owner-scoped sweeps, sibling regression test, documented rule); worktree-only, not landed; targeted suites and the narrow gates (md lint, changelog, size strict, coverage gaps) green.
**Status Note (2026-11-29):** landed on dev in the 2026-11-29 finalize wave — verified `src/db/migrations/019_restart_sweep_owner_slug.ts`:instance ownership migration, `src/server/restart-recovery.ts`:resolveInstanceSlugOrNull, `src/async/restart-reconcile.test.ts`:"leaves a sibling instance's rows untouched".
**Priority:** low
**Effort:** Medium
**Epic:** epic-restart-recovery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Give each swept store a durable owner or lease column and restrict boot sweeps to the booting instance's rows, as the harness queue already does with `owner_slug`.

**Context:** `request_results`, `generation_attempts`, `scenario_fragments` and emotion-avatar jobs have no owner column; their boot sweeps are global and assume one writer per database. Multi-instance deployments need sibling in-flight rows untouched — regression modelled on `BUG-harness-queue-boot-recovery-fails-other-instances-inflight-t.md`.


Reachability (2026-11-27): the runtime database is always SQLite (`src/config/load/safety.ts` ignores an unsupported `db.type`; `src/db/index.ts` opens only bun:sqlite), so the Postgres topologies D/E are not operational yet. A shared database is reachable today only by pinning `LOOP_LORE_DB_PATH` for several processes, which boot flags with the `shared-database-path` warning but does not reject. In that configuration a booting instance fails its siblings' in-flight rows in `generation_attempts`, `request_results` and `scenario_fragments` (and emotion-avatar jobs, pre-existing). This ticket is therefore a precondition for supporting any shared-database deployment.

**Acceptance Criteria:**

- [x] a durable owner or lease column for each swept store
- [x] sweeps restricted to the booting instance's rows
- [x] sibling instances' in-flight rows untouched (regression test modelled on the harness-queue bug)
- [x] the deployment rule is documented

**Related:** `epic-multi-instance-reconciliation.md`, `epic-deployment-topologies.md`, `BUG-harness-queue-boot-recovery-fails-other-instances-inflight-t.md`, `TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md`, `TASK-generation-attempts-interrupted-by-restart-fail-at-boot.md`, `TASK-async-request-results-interrupted-by-restart-fail-at-boot.md`, `TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md`, `TASK-fail-in-flight-rows-left-by-retired-or-renamed-instances.md`

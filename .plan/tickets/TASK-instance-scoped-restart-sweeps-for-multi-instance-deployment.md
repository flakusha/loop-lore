<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Instance-scoped restart sweeps for multi-instance deployments

**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Epic:** epic-restart-recovery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Give each swept store a durable owner or lease column and restrict boot sweeps to the booting instance's rows, as the harness queue already does with `owner_slug`.

**Context:** `request_results`, `generation_attempts`, `scenario_fragments` and emotion-avatar jobs have no owner column; their boot sweeps are global and assume one writer per database. Multi-instance deployments need sibling in-flight rows untouched — regression modelled on `BUG-harness-queue-boot-recovery-fails-other-instances-inflight-t.md`.

**Acceptance Criteria:**

- [ ] a durable owner or lease column for each swept store
- [ ] sweeps restricted to the booting instance's rows
- [ ] sibling instances' in-flight rows untouched (regression test modelled on the harness-queue bug)
- [ ] the deployment rule is documented

**Related:** `epic-multi-instance-reconciliation.md`, `epic-deployment-topologies.md`, `BUG-harness-queue-boot-recovery-fails-other-instances-inflight-t.md`, `TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md`, `TASK-generation-attempts-interrupted-by-restart-fail-at-boot.md`, `TASK-async-request-results-interrupted-by-restart-fail-at-boot.md`, `TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md`

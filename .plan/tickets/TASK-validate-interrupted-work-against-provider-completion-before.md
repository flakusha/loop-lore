<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Validate interrupted work against provider completion before failing

**Status:** Not Started
**Priority:** medium
**Effort:** Large
**Epic:** epic-restart-recovery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Per subsystem, establish whether provider completion is observable after a restart; where it is, adopt the finished result instead of failing the row.

**Context:** Emotion-avatar, harness queue and IVSS mark running work failed without asking the provider; honkbox result ingest (`reconcileJobResult`) is the only path that polls. IVSS cannot poll because no provider job id is stored — a durable provider job id is a schema change and must land first. Explicit, fake-provider-testable behaviour required.

**Acceptance Criteria:**

- [ ] per subsystem a recorded verdict: provider completion observable or not
- [ ] where observable, the finished result is adopted instead of failing the row
- [ ] IVSS gets a durable provider job id first (schema change)
- [ ] the behaviour is explicit and testable with a fake provider

**Related:** `TASK-emotion-avatar-job-restart-reconciliation.md`, `BUG-harness-queue-boot-recovery-fails-other-instances-inflight-t.md`, `TASK-acp-session-persistence-load-resume-list.md`, `TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md`, `TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md`

<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Harness queue boot recovery reports failure instead of unobserved rejection

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-restart-recovery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Catch and log a rejection from the harness queue's boot recovery so the outcome reaches a boot summary instead of vanishing as an unobserved rejection.

**Context:** `initHarnessTurnQueue` (`src/integrations/harness/queue.ts`) calls `void queue.recoverAndPump()`; a rejection is unobserved. The queue's recovery is instance-scoped (`owner_slug`) and deliberately not registered in the restart-recovery registry.

**Acceptance Criteria:**

- [ ] a recovery rejection is caught and logged with the queue logger without blocking boot
- [ ] decided and documented whether harness recovery registers with the restart-recovery registry as an instance-scoped reconciler
- [ ] queue tests cover the rejection path

**Related:** `epic-harness-integration.md`, `BUG-harness-queue-boot-recovery-fails-other-instances-inflight-t.md`, `TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md`

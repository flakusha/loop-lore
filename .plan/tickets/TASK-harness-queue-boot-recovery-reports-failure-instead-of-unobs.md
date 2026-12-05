<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Harness queue boot recovery reports failure instead of unobserved rejection

**Status:** Done
**Status Note (2026-11-27):** Implemented on branch `restart-recovery` — `4ca4b3320`/`b485abf0b` (caught and logged rejection, harness recovery stays out of the registry, rejection-path tests); worktree-only, not landed; targeted suites and the narrow gates (md lint, changelog, size strict, coverage gaps) green.
**Status Note (2026-11-29):** landed on dev in the 2026-11-29 finalize wave — verified `src/integrations/harness/queue.ts`:initHarnessTurnQueue catch + log of `recoverAndPump` (non-blocking boot, registry documented out) and `src/integrations/harness/queue-boot-recovery.test.ts`:rejection-path tests.
**Priority:** medium
**Effort:** Small
**Epic:** epic-restart-recovery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Catch and log a rejection from the harness queue's boot recovery so the outcome reaches a boot summary instead of vanishing as an unobserved rejection.

**Context:** `initHarnessTurnQueue` (`src/integrations/harness/queue.ts`) calls `void queue.recoverAndPump()`; a rejection is unobserved. The queue's recovery is instance-scoped (`owner_slug`) and deliberately not registered in the restart-recovery registry.

**Acceptance Criteria:**

- [x] a recovery rejection is caught and logged with the queue logger without blocking boot
- [x] decided and documented whether harness recovery registers with the restart-recovery registry as an instance-scoped reconciler
- [x] queue tests cover the rejection path

**Related:** `epic-harness-integration.md`, `BUG-harness-queue-boot-recovery-fails-other-instances-inflight-t.md`, `TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md`

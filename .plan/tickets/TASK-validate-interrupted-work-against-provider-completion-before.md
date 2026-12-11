<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Validate interrupted work against provider completion before failing

**Status:** Done
**Status Note (2026-11-27):** Implemented on branch `restart-recovery` — `81e971653` (per-subsystem verdicts in the IVSS settle extraction) and `21ed3f513` (`021_scenario_fragments_provider_job_id`; a render the provider finished is adopted at boot through a fake-provider-tested seam); worktree-only, not landed; targeted suites and the narrow gates (md lint, changelog, size strict, coverage gaps) green.
**Status Note (2026-11-29):** landed on dev in the 2026-11-29 finalize wave — verified `src/generation/ivss/restart-reconcile.ts`:per-subsystem verdict header + provider.poll adoption seam, `src/db/migrations/021_scenario_fragments_provider_job_id.ts`:durable provider render handle.
**Priority:** medium
**Effort:** Large
**Epic:** epic-restart-recovery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Per subsystem, establish whether provider completion is observable after a restart; where it is, adopt the finished result instead of failing the row.

**Context:** Emotion-avatar, harness queue and IVSS mark running work failed without asking the provider; honkbox result ingest (`reconcileJobResult`) is the only path that polls. IVSS cannot poll because no provider job id is stored — a durable provider job id is a schema change and must land first. Explicit, fake-provider-testable behaviour required.

**Acceptance Criteria:**

- [x] per subsystem a recorded verdict: provider completion observable or not
- [x] where observable, the finished result is adopted instead of failing the row
- [x] IVSS gets a durable provider job id first (schema change)
- [x] the behaviour is explicit and testable with a fake provider

**Related:** `TASK-emotion-avatar-job-restart-reconciliation.md`, `BUG-harness-queue-boot-recovery-fails-other-instances-inflight-t.md`, `TASK-acp-session-persistence-load-resume-list.md`, `TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md`, `TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md`

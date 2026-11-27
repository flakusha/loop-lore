<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Durable video, matting, builder and export job stores survive restart

**Status:** Not Started
**Priority:** medium
**Effort:** Large
**Epic:** epic-restart-recovery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Decide per in-memory job store — video (`src/generation/video-jobs.ts`), matting, builder-run, export-SSE — between durable rows with a boot reconciler and documented-ephemeral with client 404 handling.

**Context:** These stores are in-memory Maps; a restart loses them — status polls return 404, deferred video jobs (`listDueVideoJobs`/`pumpDueVideoJobs`) never resume, clients never learn the outcome. `TASK-video-gen-route.md` documents "cleared on restart". Any store made durable registers a boot reconciler in the registry (ticket TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md).

**Acceptance Criteria:**

- [ ] per store, a recorded decision: durable rows or documented-ephemeral with client 404 handling
- [ ] a store made durable gets a boot reconciler in the registry
- [ ] deferred video jobs resume from durable rows at boot
- [ ] any new migration takes the next free number on dev at the time of writing
- [ ] polling clients get a terminal state after a restart

**Related:** `epic-video-generation.md`, `TASK-video-gen-route.md`, `TASK-ivss-video-run-pipeline.md`, `TASK-cover-export-sse-start-ts-poll-loop-branches.md`, `TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md`, `TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md`

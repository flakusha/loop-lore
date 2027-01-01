<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Durable video, matting, builder and export job stores survive restart

**Status:** Done
**Status Note (2026-11-27):** Implemented on branch `restart-recovery` — `d37a721fb` (`020_background_jobs` journal, `interrupted-jobs` reconciler, deferred video jobs resumed from durable rows), `9ff2292f1` (matting, builder-run and export-SSE stores journaled and restored as `failed`, matting heals the asset's alpha status), `d359681ea` (route-level proofs that polls return a terminal state); per-store decision table in the header of `src/services/job-journal.ts`; worktree-only, not landed; targeted suites and the narrow gates (md lint, changelog, size strict, coverage gaps) green.
**Status Note (2026-11-29):** landed on dev in the 2026-11-29 finalize wave — verified `src/services/job-journal.ts`:per-store decision table + `INTERRUPTED_BY_RESTART`, `src/db/migrations/020_background_jobs.ts`:BACKGROUND_JOB_KINDS, `src/async/restart-reconcile.ts`:interrupted-jobs sweep; `git log dev -- src/services/job-journal.ts` shows `868d21f0b` + `38383448e`.
**Priority:** medium
**Effort:** Large
**Epic:** epic-restart-recovery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Decide per in-memory job store — video (`src/generation/video-jobs.ts`), matting, builder-run, export-SSE — between durable rows with a boot reconciler and documented-ephemeral with client 404 handling.

**Context:** These stores are in-memory Maps; a restart loses them — status polls return 404, deferred video jobs (`listDueVideoJobs`/`pumpDueVideoJobs`) never resume, clients never learn the outcome. `TASK-video-gen-route.md` documents "cleared on restart". Any store made durable registers a boot reconciler in the registry (ticket TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md).

**Acceptance Criteria:**

- [x] per store, a recorded decision: durable rows or documented-ephemeral with client 404 handling
- [x] a store made durable gets a boot reconciler in the registry
- [x] deferred video jobs resume from durable rows at boot
- [x] any new migration takes the next free number on dev at the time of writing
- [x] polling clients get a terminal state after a restart

**Related:** `epic-video-generation.md`, `TASK-video-gen-route.md`, `TASK-ivss-video-run-pipeline.md`, `TASK-cover-export-sse-start-ts-poll-loop-branches.md`, `TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md`, `TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md`

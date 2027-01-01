<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Boot pump for deferred video jobs

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-runtime-integrity-fail-safes
**Tags:** restart-recovery, video-jobs, boot, reliability

**Summary:** Call `pumpDueVideoJobs()` at boot and settle the fate of deferred rows, so deferred video work is not silently lost on restart.

**Context:** `listDueVideoJobs` / `pumpDueVideoJobs` (`src/generation/video-jobs.ts:205,234`) iterate the in-memory `Map` (`:68`, cap `VIDEO_JOB_STORE_MAX = 500`) — deferred jobs re-enter the video gate only via request-path pumps (`src/generation/video-gen-route.ts:450`, `src/generation/video-gen-status.ts:32`). There is no boot pump, and nothing survives a restart: the deferral also exists as `request_results` progress JSON (`video-gen-route.ts:427,436`), but the pump reads the Map only, so a dead process's deferred rows never resume from the DB.

**Acceptance Criteria:**

- [ ] `pumpDueVideoJobs()` is called once during boot (after the video job store is initialized, before ready). Today this is a no-op seam (Map starts empty); it becomes load-bearing if deferred jobs ever go durable.
- [ ] Deferred-row fate decided and implemented: either the `request_results` boot sweep (sibling ticket `TASK-restart-sweep-async-request-results.md`) also fails deferred rows so clients see `failed` instead of eternal `pending`, or deferred jobs are persisted — no silent third state. Record the choice in the ticket on implementation.
- [ ] Test: boot with a seeded deferred entry (or a unit test pinning the boot call order) plus a status-route assertion showing the post-restart state is terminal, not `pending`.

**Related:**

- `src/generation/video-jobs.ts`
- `src/generation/video-gen-route.ts`
- `src/generation/video-gen-status.ts`
- `src/server/start.ts`
- `TASK-restart-sweep-async-request-results.md`
- `TASK-video-gen-route.md`
- `epic-runtime-integrity-fail-safes.md`

git issue: 4e2bd5f


**Caveats:** Do NOT build a durable video-job store in this ticket — that decision lives in `TASK-restart-inmemory-job-store-durability.md`. This ticket is the pump seam plus a terminal state for deferred rows. The 500-entry Map cap stays; a boot pump must not resurrect more work than the gate can hold.

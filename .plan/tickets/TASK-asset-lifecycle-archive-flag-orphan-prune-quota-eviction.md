<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Asset lifecycle: archive flag, orphan prune, quota eviction

**Status:** In Progress
**Status Note:** [2026-12-19] Lifecycle pass shipped in gap-closure-1219 (`src/assets/lifecycle.ts`, migration 056 `assets.archived_at`, daily `assets.lifecycle` cron job). Residuals: quota is enforced by bounded oldest-first eviction in the lifecycle pass, not synchronously on upload; spill byte cap landed in `1eaa713d9` (`src/async/spill-retention.ts`, default 1 GiB); full `bun run check` remains non-green on pre-existing repo debt.
**Priority:** medium
**Effort:** Medium
**Epic:** epic-db-growth-tiered-storage
**Tags:** database, assets

**Summary:** assets archived_at flag + archived timestamp; orphaned storage_path file prune job; per-user/world size quota with oldest-first eviction enforced on upload.

**Context:** Asset metadata grows unbounded while files live on disk outside the backup chain; orphaned storage_path files accumulate with no prune path and no quota backpressure.

**Acceptance Criteria:**

- [x] Assets can be archived and hard-deleted; orphaned files detected and removed (`runAssetLifecycle` archive/delete/orphan-prune; `src/assets/lifecycle.test.ts` covers referenced assets kept, old orphans removed, dry-run non-mutating).
- [ ] Storage quota configurable and enforced on upload (test) - partial: configured `instance_storage_budgets` limits are enforced by bounded oldest-first eviction in the daily lifecycle pass (tested in `src/assets/lifecycle.test.ts`), not at upload time.
- [ ] `bun run check` green - lane-scoped tests/typechecks pass, but the full check in this worktree remains non-green on pre-existing repository debt.

## Resolution (2026-12-19)

Archive flag, hard-delete of expired archived assets, orphan raw-file prune, and bounded quota eviction are implemented and tested in `src/assets/lifecycle.ts` / `src/assets/lifecycle.test.ts`, registered as the daily `assets.lifecycle` cron job, with migration 056 adding `assets.archived_at` and `cron_job_state`. Remaining AC are recorded above rather than claimed: upload-time quota enforcement was not implemented (eviction runs in the maintenance pass), the spill byte cap landed separately in `1eaa713d9`, and the full check is still red on pre-existing debt.

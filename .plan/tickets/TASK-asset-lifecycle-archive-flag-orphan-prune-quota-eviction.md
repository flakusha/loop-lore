<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Asset lifecycle: archive flag, orphan prune, quota eviction

**Status:** In Progress
**Status Note:** [2026-12-19] Lifecycle pass shipped in gap-closure-1219 (`src/assets/lifecycle.ts`, migration 056 `assets.archived_at`, daily `assets.lifecycle` cron job). Upload-time quota enforcement landed in the same lane: `createAsset` gates before any file or row is written and `handleUpload` maps the typed refusal to 429/507 (evidence in `packages/assets/src/assets/upload-quota.test.ts`). Spill byte cap landed in `1eaa713d9` (`src/async/spill-retention.ts`, default 1 GiB). Full `bun run check` remains non-green on pre-existing repo debt.
**Priority:** medium
**Effort:** Medium
**Epic:** epic-db-growth-tiered-storage
**Tags:** database, assets

**Summary:** assets archived_at flag + archived timestamp; orphaned storage_path file prune job; per-user/world size quota with oldest-first eviction enforced on upload.

**Context:** Asset metadata grows unbounded while files live on disk outside the backup chain; orphaned storage_path files accumulate with no prune path and no quota backpressure.

**Acceptance Criteria:**

- [x] Assets can be archived and hard-deleted; orphaned files detected and removed (`runAssetLifecycle` archive/delete/orphan-prune; `src/assets/lifecycle.test.ts` covers referenced assets kept, old orphans removed, dry-run non-mutating).
- [x] Storage quota configurable and enforced on upload (test) - `instance_storage_budgets` limits are enforced inside `createAsset` before the store, so a refused upload leaves no asset row and no file; `handleUpload` returns 429 `federation.quota_exceeded` (or 507 when the asset root is unreachable). `packages/assets/src/assets/upload-quota.test.ts` covers per-scope limits (image/audio/total), under-limit acceptance, over-limit atomicity, oldest-first eviction that never touches live-linked assets, no archive/prune side effects, and concurrent uploads. Eviction stays opt-in per budget row (`eviction_policy=oldest-first`); otherwise the upload is refused.
- [ ] `bun run check` green - lane-scoped tests/typechecks pass, but the full check in this worktree remains non-green on pre-existing repository debt.

## Resolution (2026-12-19)

Archive flag, hard-delete of expired archived assets, orphan raw-file prune, and bounded quota eviction are implemented and tested in `src/assets/lifecycle.ts` / `src/assets/lifecycle.test.ts`, registered as the daily `assets.lifecycle` cron job, with migration 056 adding `assets.archived_at` and `cron_job_state`. Upload-time enforcement was added at the asset trust boundary (`createAsset` gate + `handleUpload` error mapping, tests in `packages/assets/src/assets/upload-quota.test.ts`); eviction remains opt-in per budget row and the daily pass still re-enforces configured budgets. The spill byte cap landed separately in `1eaa713d9`. The full check remains red on pre-existing repository debt, so that AC stays open.

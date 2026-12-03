<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: State-folder VACUUM / online-backup schedule

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-state-folder-db-maintenance
**Tags:** database, vacuum, backup, wal, maintenance

**Summary:** Schedule `VACUUM` and online backups for the state-folder databases so maintenance never contends with the single writer and honors `busy_timeout`.

**Context:** `scripts/backup-sqlite.ts` already snapshots via `VACUUM INTO` (consistent single-file snapshot, no WAL sidecars) and unlinks partial output on failure. What is missing is the schedule and the contention contract: maintenance must run when the writer is idle or back off via `busy_timeout`, must checkpoint WAL before copy paths that need it, and must prefer the online-backup API (page-by-page under lock, sqlite.org/backup.html) or `VACUUM INTO` (sqlite.org/lang_vacuum.html) over raw file copies — the raw-copy path already produced one live-durability bug (`BUG-backup-sqlite-copies-live-db-without-checkpoint`). WAL semantics (sqlite.org/wal.html): one writer plus concurrent readers.

**Acceptance Criteria:**

- [ ] VACUUM and snapshot backups run on a documented schedule (cron-registered, off-peak default).
- [ ] Maintenance honors the single-writer contract: `busy_timeout` backoff, skip-or-defer on contention, never a raw file copy of a live WAL database.
- [ ] Failed maintenance leaves no partial snapshot (unlink-on-failure, as the current backup script does).
- [ ] Tests cover backup-during-writes and contention backoff; `bun run check` green.

**Caveats:** No `wal_checkpoint(TRUNCATE)` before copies (known failure mode per the checkpoint BUG ticket). Archive DBs, if introduced by tiered storage, join the same snapshot chain rather than growing a second scheduler.


git issue: 6b98efe

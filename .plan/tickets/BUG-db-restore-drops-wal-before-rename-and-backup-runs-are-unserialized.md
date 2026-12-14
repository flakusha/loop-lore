<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: DB restore drops the WAL before the rename, and overlapping backup triggers are unserialized

**Status:** Not Started
**Priority:** High
**Effort:** Medium
**Acceptance Criteria:** see `## Acceptance Criteria` below.
**Type:** Bug
**Tags:** database, backup, durability, restore
**Epic:** epic-database-backup-recovery
**Related:** BUG-admin-db-restore-validates-only-sqlite-header.md (Done — validation only), BUG-backup-sqlite-copies-live-db-without-checkpoint.md (Done — snapshot method), TASK-1-0-0-gap-backup-restore-before-1-0-0-required-unstarted.md (describes the same restore sequence at `:31`)
**Summary:** Two related durability defects in the same backup path: restore deletes the live `-wal` / `-shm` sidecars before the replacement database is renamed into place and never fsyncs the temp file, and the backup triggers are unserialized so overlapping runs race the snapshot name and can prune a file another run is still writing.
**Context:** Both defects sit in the snapshot/restore pair the admin DB-backup routes and the in-process backup scheduler share. Neither is covered by the two closed backup tickets: those fixed snapshot consistency (`VACUUM INTO`) and snapshot validation, not the restore ordering or trigger concurrency.

## Evidence (verified on dev `1479f3324`)

### 1. Restore removes the sidecars before the replacement lands

`src/db/backup-restore.ts:300-323`:

- `:313-314` copies the snapshot to `${livePath}.restore-tmp` with `copyFileSync` and never fsyncs it.
- `:316` closes the live handles, then `:317-319` unlinks `${livePath}-wal` and `${livePath}-shm`.
- `:321` only then runs `fs.renameSync(tmp, livePath)`.

A crash, kill or power loss between `:319` and `:321` leaves the live database without its WAL (committed rows that were never checkpointed are gone) and without the replacement file; a rename that lands before the copy is durable can expose a partial live DB. There is no rollback of the sidecar unlink.

### 2. Backup triggers are unserialized

- `src/resource/backup-scheduler.ts:55-61` — `persistDbSnapshotHook` runs `createDbBackup` and then `pruneDbSnapshots(dir, config.keepSnapshots)` with nothing serializing the pair.
- `src/resource/backup-scheduler.ts:64-78` wires that hook into every seam (chat end, asset upload, world save, DB snapshot) and `:332-341` (`scheduleDbSnapshotBackup`) goes through the same scheduler, so two triggers can overlap inside one process.
- `src/db/backup-restore.ts:158-181` — `createDbBackup` picks a file name with an `existsSync` loop (`:167-170`) before `VACUUM INTO` (`:173`); two concurrent runs can pick the same name, so one snapshot overwrites or fails against the other's in-flight file.
- `src/db/backup-restore.ts:223-237` — `pruneDbSnapshots` lists by mtime and unlinks, so a prune can delete a snapshot another run is still writing. `configureBackupScheduling` clamps `keepSnapshots` to a minimum of 1 (`src/resource/backup-scheduler.ts:70`), so with `keep = 1` a truncated in-flight file can become the only backup.

## Impact

Restore is a documented operator recovery path: a crash in the rename window loses committed WAL rows and can leave a partial live database, which is the failure the pre-restore snapshot exists to prevent. Concurrent triggers can silently produce an unusable or truncated snapshot and prune away the good one, so the recovery path may be exercised on a corrupt file.

## Acceptance Criteria

- [ ] The live `-wal` / `-shm` sidecars are removed only after the replacement database is in place (or the sequence is made crash-safe: temp file fsynced before the rename, unlink ordered after it).
- [ ] A crash between the copy and the rename leaves either the pre-restore database with its WAL intact or the fully restored database — never a live file without its committed WAL frames — and a test simulates that interruption.
- [ ] Overlapping backup triggers are serialized (at most one in-flight snapshot per process) so two runs cannot pick the same snapshot name.
- [ ] Retention pruning never deletes a snapshot another run is still writing.
- [ ] With `keepSnapshots = 1` a truncated or in-flight file can never become the only remaining backup.
- [ ] Tests plus `bun run typecheck:backend` green.

**Caveats:** Restore already returns `restartRequired: true` and keeps a pre-restore snapshot as the rollback path — the fix must not remove either. The restore path is process-local and closes the live handles, so any fsync/ordering change must stay inside that window; the serialization fix must not introduce a second timer or an HTTP trigger (the scheduler's trust boundary is process-local by design).
<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# EPIC: State Folder + DB Maintenance

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Type:** Maintenance Epic
**Tags:** state-dir, database, retention, vacuum, backup, xdg, maintenance
**Overview:** (see sections below)

## Summary

Own the on-disk state folder (`LOOP_LORE_STATE_DIR`, default under `XDG_STATE_HOME`) as a maintained lifecycle, not an append-only pile: per-scope retention/TTL (window / session / sprint / project), scheduled `VACUUM` / online-backup that honors the single-writer + `busy_timeout` contract, and a growth budget with git-clean safety so scratch, spill, and snapshot artifacts never leak into version control.

## Background

- The runtime already resolves an instance-scoped state dir (`resolveInstanceSlug`, `packages/core/src/config/state-dir.ts`) and names `LOOP_LORE_DB_PATH`, `LOOP_LORE_STATE_DIR`, `XDG_STATE_HOME` as the knobs that move the DB.
- Backups already snapshot via `VACUUM INTO` with no WAL sidecars (`TASK-backup-consistency-vacuum-into-snapshots-plus-archive-dbs.md`, `scripts/backup-sqlite.ts:56`); a failed `VACUUM INTO` unlinks its partial output.
- The orphan-spill sweeper (`pruneOrphanSpills`, 24h default TTL) was once silently deleted by a worktree fold (`BUG-async-orphan-spill-retention-sweep-silently-deleted-by-workt`) — retention phases need ownership so they survive refactors.
- Reference mechanics: `VACUUM INTO` (sqlite.org/lang_vacuum.html) produces a consistent single-file snapshot from a live WAL database; the online-backup API (sqlite.org/backup.html) copies page-by-page under lock without blocking readers long; WAL mode (sqlite.org/wal.html) allows one writer plus concurrent readers with `busy_timeout` backoff. The XDG base-dir spec scopes writable state to `$XDG_STATE_HOME` (default `~/.local/state`).

## Tasks

- [ ] `TASK-state-folder-retention-ttl-policy-per-scope` — retention/TTL policy per scope (window / session / sprint / project)
- [ ] `TASK-state-folder-vacuum-online-backup-schedule` — VACUUM / online-backup schedule honoring single-writer + busy_timeout
- [ ] `TASK-state-folder-growth-budget-git-clean-safety` — state-folder growth budget + git-clean safety

## Acceptance Criteria

git issue: f800667


- [ ] Each state-folder scope (window, session, sprint, project) has a documented retention/TTL with a config knob and a sweep that enforces it.
- [ ] VACUUM and online backups run on a schedule that never contends with the single writer (busy_timeout-respecting, failure leaves no partial snapshot).
- [ ] The state folder has a growth budget (size/file-count ceiling plus alert) and scratch/spill/snapshot artifacts stay untracked by git.

## Related Epics

- `epic-archival-workflow.md` — chat-level retention/GC precedent (archive_retention_days, daily sweep)
- `epic-database-backup-restore.md` — backup/restore chain this maintenance schedule plugs into
- `epic-database-growth-tiered-storage.md` — tiered/archival storage direction

**Caveats:** Single-writer SQLite only; no Postgres/cluster scope. Retention sweeps must never delete in-flight spill/backups (age floor plus liveness check). No new tracked scratch files — tickets and evidence live in `.plan/` / `.tmp/` per repo convention.

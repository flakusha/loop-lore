<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# FEAT: imported character update check

**Status:** In Progress
**Priority:** low
**Effort:** Large
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Update-check for imported remote characters (research §8 P2): promote provenance from `settings` extensions to columns (`source_host`, `source_path`, `source_url`) via new migration 047 (+ backfill from `settings.source`); NO `source_version` column — `actors.character_version` already exists, compare it against the remote card `character_version` (both empty = unknown); field-level diff (SillyTavern-CharacterLibrary pattern) with manual apply that preserves local edits. Needs its own schema decision before implementation.

## Acceptance Criteria

- [ ] Migration + generated schema artifacts regenerated via package scripts
- [ ] "Update available" badge; apply merges, never blind-overwrites local edits
- [ ] Rate-limiter budget respected (manual trigger only in v1)

**Context:** See research doc character-hosting-platforms-download-integration-plan-2026-12-17 in .tmp/research.

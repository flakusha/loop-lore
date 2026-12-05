<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2032 Loop Lore Contributors-->

# TASK: Track race-hardening migrations 031 and 032

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-rpg-mechanics

**Summary:**

Round-3 review of wave `codegen-wave-1205` found two read-then-insert split-brains that code alone cannot fix; both now have authored (UNLANDED, unverified) migrations in the worktree: `031_character_stats_actor_unique` (UNIQUE on `character_stats.actor_id` plus backfill dedupe) and `032_character_intimacy_global_unique` (partial unique index for NULL-`world_id` global pairs plus backfill). This ticket tracks verification and landing. Do NOT mark Done until landed.

**Context:**

- Reviewer note: `tree/codegen-wave-1205/.tmp/intercom/LANE-codegen-wave-1205.md` NOTE (round-3): `ensureCharacterStats` (src/rpg/level/award.ts) read-then-insert with no unique key on `actor_id` (migration 004 creates only a non-unique index); NULL `world_id` values are DISTINCT under `uq_intimacy_actor_target_world`, so concurrent first-touch intimacy actions double-insert.
- Authored in worktree (uncommitted, no finalize): `tree/codegen-wave-1205/src/db/migrations/031_character_stats_actor_unique.ts` (backfill keeps MIN(rowid) per actor; replaces `idx_character_stats_actor` with `uq_character_stats_actor`; down restores the non-unique index) and `032_character_intimacy_global_unique.ts` (partial `uq_intimacy_actor_target_global` on (actor_id, target_actor_id) WHERE world_id IS NULL; global scope stays NULL per repo write-safety contract, NOT a NOT NULL rewrite).
- Related in-flight concurrency work: `TASK-rpg-xp-intimacy-read-modify-write-lost-updates-under-concurr.md` (score-CAS try/catch-re-select in getPair covers non-null worlds only; the NULL half needs 032).

**Acceptance Criteria:**

- [ ] Migration-level regression tests: concurrent first-ever `ensureCharacterStats` yields one row; concurrent first-touch NULL-world intimacy pair yields one row.
- [ ] Duplicate-index gate green (031 replaces, not duplicates, the actor index).
- [ ] Generated schema artifacts regenerated (`db:sync-*`, golden schema) with no unrelated diff.
- [ ] Landed via the wave finalize path; ticket marked Done only after landing.
- [ ] No NOT NULL rewrite of `world_id`; global-NULL contract preserved.

**Caveats:** TOCTOU: migrations serialize DDL per migration runner; security n/a; authorization n/a; parallelism: backfill DELETE plus CREATE INDEX on live tables; lock/unlock: sqlite migrator lock; partial failure: down() restores prior indexes; rollback: down migration; stale state: pre-existing duplicate rows deduped by backfill (MIN(rowid) survivor); data races: the race being closed; idempotency: re-run is a no-op once indexes exist; observability: migrations 031/032 visible in migration chain.

**Source / Related:**

- `.plan/tickets/TASK-rpg-xp-intimacy-read-modify-write-lost-updates-under-concurr.md`
- `.plan/tickets/BUG-concurrent-migrations-race-on-a-shared-sqlite-file.md` (prior migration-race fix, Done)

<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Fix DB Migration Test Failures

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Priority:** High
**Effort:** Med
**Epic:** epic-testing-qa

## Summary

3 DB/migration tests fail in isolation: missing `down()` for migrations 024 and 025, and schema sync manifest vs DB mismatch.

## Current State

Tests in `src/db/` (3 failures):

| Failure                           | Cause                                                          |
| --------------------------------- | -------------------------------------------------------------- |
| Migration 024 (encryption_level)  | Missing `down()` — cannot rollback                             |
| Migration 025 (character_systems) | Missing `down()` — cannot rollback                             |
| Schema sync                       | Manifest lists tables/columns that don't match actual DB state |

## Tasks

- [ ] Add `down()` rollback functions to migration 024 (`024_encryption_level.ts`)
- [ ] Add `down()` rollback functions to migration 025 (`025_character_systems.ts`)
- [ ] Fix schema sync test — either update manifest to match DB or fix test expectations
- [ ] Run `bun test src/db/` — verify 0 failures
- [ ] Ensure down migrations are correct (test round-trip: up → down → verify clean state)

## Acceptance Criteria

- [ ] All DB migration tests pass
- [ ] Every migration has both `up()` and `down()` functions
- [ ] Schema sync test passes (manifest matches DB state)

## Files

- `src/db/migrations/024_encryption_level.ts` — needs `down()`
- `src/db/migrations/025_character_systems.ts` — needs `down()`
- `src/db/schema.ts` — schema sync manifest

## Resolution (2026-12-31, beyond-0101b lane B) — STALE, no code change

Premises superseded by renumbering: `024_encryption_level.ts` / `025_character_systems.ts` no longer exist. Current `024_account_email_verification.ts:45` and `025_harness_queue_turn_deadline.ts:22` both export `down()`; spot-check of `src/db/migrations/` shows `down()` present across the series (001–020 verified individually). Prior lane probe: DB/migration suites 187 pass / 0 fail, so the schema-sync claim also no longer reproduces. No migration files touched (lane-exclusive ownership respected regardless).

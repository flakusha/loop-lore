<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: harness usage flavor discriminator

**Type:** TASK
**Status:** Not Started
**Priority:** P0
**Effort:** Medium
**Tags:** harness, usage, db, migration
**Caveats:** migration ordering, nullable legacy rows, generated schema regeneration, read-time fallback for existing rows

**Summary:** Persist a harness/flavor discriminator on usage rows so historical attribution survives profile renames and removals.

**Context:** `harness_runs`/`harness_calls` carry `profile` but no flavor (`src/db/migrations/018_harness_runs_calls.ts:26-55`, `src/db/migrations/040_harness_run_join_keys.ts:14-22`); flavor exists only as profile config and is mapped at read time (`src/integrations/harness/usage-view.ts:73-75`, `src/routes/harness/metrics.ts:111-115`), so history is unattributable after a profile rename/removal (a removed profile reports `"none"`).

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Add a nullable `flavor` column to `harness_runs` and `harness_calls`, written at dispatch and exec-log time.
- [ ] Add an append-only forward migration at the next free number (`059`; `src/db/migrations/` tops out at `058_maintenance_state` as of 2026-12-19).
- [ ] Regenerate generated schema artifacts via the package script; never hand-edit them.
- [ ] Existing rows keep NULL and readers fall back to config mapping.
- [ ] Targeted tests cover write path, NULL-row fallback, and attribution after profile rename/removal.

## Evidence


git issue: 632253a

- `src/db/migrations/018_harness_runs_calls.ts:26-55`
- `src/db/migrations/040_harness_run_join_keys.ts:14-22`
- `src/integrations/harness/usage-view.ts:73-75`
- `src/routes/harness/metrics.ts:111-115`
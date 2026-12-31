<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: harness usage flavor discriminator

**Type:** TASK
**Status:** Done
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

## Resolution (2027-01-01)

- Nullable `flavor` column added to `harness_runs` and `harness_calls` in migration `057_harness_usage_flavor` (`src/db/migrations/057_harness_usage_flavor.ts:12-15`, registered at `src/db/migrations/registry.ts:61,138`).
- Written on the dispatch/exec-recorder path: `src/integrations/harness/dispatch.ts:742-752` carries the configured profile flavor into ok records (fail record `:412-422`); `src/harness/exec-recorder.ts:53-54,162` reads it; `src/integrations/harness/run-log-db.ts:70,109` persists it to `harness_runs`/`harness_calls`. Wire types keep legacy rows nullable (`src/harness/types-wire.ts:140-141,181,236`, `src/harness/types.ts:59-60`).
- Generated schema artifacts regenerated: `src/db/schema-manifest.ts:801,877` and `src/db/migrations/fixtures/consolidated-schema-golden.json:5491,5509,20256,20873`.
- Readers fall back to config mapping for NULL legacy rows: `src/routes/harness/usage-aggregate.ts:95-101`.
- Tests: write path `src/integrations/harness/dispatch.test.ts:707-710`; NULL-row fallback, mixed NULL/persisted merge and default flavor `src/routes/harness/usage-aggregate.test.ts:93-160,244-331`; exec-log flavor `src/harness/exec-log.test.ts:52,63,76`.
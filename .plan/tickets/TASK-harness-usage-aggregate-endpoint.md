<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: harness usage aggregate endpoint

**Type:** TASK
**Status:** Not Started
**Priority:** P0
**Effort:** Medium
**Tags:** harness, usage, admin, analytics
**Caveats:** depends on flavor column for per-flavor rows, local-instance-only scoping, volatile ledger must not back reads

**Summary:** Add one admin-only SQL-backed endpoint aggregating per-harness usage.

**Context:** No single admin endpoint aggregates per-harness usage. The durable source is `harness_runs` (plus `harness_queue_turns` for waits); the in-memory usage ledger is volatile (`src/integrations/harness/usage-ledger.ts`), `/harness/usage` 503s when the runtime is absent (`src/routes/harness/usage.ts:51,56-58`), and `/harness/stats` rolls up only model/taskType/pattern (`src/routes/harness/stats.ts:89-153`).

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Add an admin-only (`requirePermission("admin.system")`) endpoint returning per-harness rows: flavor, sessions/turns, tokens in/out, cost, wall time, queue wait, error count, last-used.
- [ ] Back the endpoint with SQL over durable tables, not the in-memory usage ledger.
- [ ] Aggregate queue wait from `harness_queue_turns` timestamps.
- [ ] LOCAL-INSTANCE ONLY: filter on `instance_id`/`owner_slug` and never read federation peer data (follow `src/routes/admin/federation-usage.ts`).
- [ ] No user-facing surface; users remain lolo-scoped.
- [ ] Targeted tests cover aggregation, queue wait, and peer-data exclusion.

## Evidence

git issue: 495e7be


- `src/integrations/harness/usage-ledger.ts`
- `src/routes/harness/usage.ts:51,56-58`
- `src/routes/harness/stats.ts:89-153`
- `src/routes/admin/federation-usage.ts`

## Caveats

A1 (`TASK-harness-usage-flavor-discriminator`) is a prerequisite for per-flavor rows; until it lands, aggregate per profile and map flavor from config.
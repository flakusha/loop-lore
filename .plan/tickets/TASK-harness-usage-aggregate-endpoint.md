<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: harness usage aggregate endpoint

**Type:** TASK
**Status:** Done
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

## Resolution (2027-01-01)

All AC are met on the current tree.

- Endpoint `GET /api/v1/harness/usage/aggregate` is admin-gated with `requirePermission("admin.system")` (`src/routes/harness/usage-aggregate.ts:199-217`, guard at :203) and mounted on the admin surface (`src/routes/v1/admin-surface.ts:102`). Response rows carry `profile`, `flavor`, `runs`, `turns`, `sessions`, `tokensIn`, `tokensOut`, `costUsd`, `wallTimeMs`, `queueWaitMs`, `errors`, `lastUsedAt` (`usage-aggregate.ts:23-36`); CLI caller `src/cli/harness-telemetry.ts:20`.
- SQL-backed over durable `harness_runs` (`usage-aggregate.ts:129-146`) and `harness_queue_turns` (`:161-172`); no in-memory ledger read.
- Queue wait is aggregated from `harness_queue_turns` timestamps (`:165`); local-instance scoping filters `harness_runs.instance_id` (`:144`) and `harness_queue_turns.owner_slug` (`:169`); no federation peer read.
- Targeted tests cover aggregation, mixed NULL/persisted flavor, queue wait, and peer-instance exclusion (`src/routes/harness/usage-aggregate.test.ts:244-331`, plus admin/auth cases in `:228-243`).
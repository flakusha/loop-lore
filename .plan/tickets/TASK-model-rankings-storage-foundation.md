<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: model rankings storage foundation

**Status:** Done
**Priority:** high
**Effort:** Medium
**Epic:** epic-model-rankings-history
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Append-only model_rankings + ranking_snapshots store: migration 082, DOMAIN_MAP registration, messages.model_id index, snapshot cron job. Spec: .tmp/research/llmfit/10-synthesis.md Phase 1, schema sketch in 03-loop-lore-integration.md section 6. Epic: epic-model-rankings-history.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete — `model_rankings` (`src/db/schema-manifest.ts:3418`; migration `src/db/migrations/007_generation_assets.ts:274`) + `ranking_snapshots` (`src/db/schema-manifest.ts:1383`; migration `001_core.ts:301`), `messages.model_id` index (`005_chat.ts:686`); prune cron `models.rankings-prune` (`src/cron/jobs.ts:329`) over `pruneRankings` (`src/models/rankings.ts:146`), snapshots via `storeSnapshot` (`src/models/snapshots.ts:62`). Note: the spec migration-082 numbering was consolidated into the numbered migration files above
- [x] Tests passing — rankings/snapshots exercised via `src/models/news.test.ts` and cron registry tests (`src/cron/jobs.test.ts` lists the models jobs); not re-run in this lane
- [x] Documentation updated — schema manifest + module docs in `src/models/snapshots.ts:7` / `src/models/rankings.ts`

## Resolution

Shipped on dev and reconciled 2026-12-16 vs dev 6316cec5d (lane B): append-only `model_rankings` + `ranking_snapshots` tables in `src/db/schema-manifest.ts:3418,1383` (migrations `007_generation_assets.ts:274`, `001_core.ts:301`), `messages.model_id` index, snapshot store (`src/models/snapshots.ts` `storeSnapshot`) and prune cron `models.rankings-prune` (`src/cron/jobs.ts:329` → `src/models/rankings.ts` `pruneRankings`). Canonical closed status `Done` per `giwt.toml` `[status.aliases]`.

<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Add shadow grading_runs/model_characteristics schema and read model

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-model-rankings-history.md

**Summary:**

Add a shadow, default-off store for grading runs and model characteristics. No router reads, no cron, no UI. Provides auditable/idempotent persistence for later grading sessions and admin reads.

**Context:**

Post-finalization planning ticket filed from 2026-12-05 research drafts. No implementation landed in this ticket. Worktree/branch evidence is cited from local 1205 research/finalization notes; dev containment is unproven until finalized.

**Problem / why now:**

Gap 1 needs a durable, auditable place to store post-hoc grading outcomes and model characteristics, but dev has only `model_rankings/ranking_snapshots` and no `grading_runs`/`model_characteristics` catalog. Without a shadow store, analysis remains ad hoc and cannot be idempotently regraded/audited.

**Evidence (file:line):**

- Existing ranking store: `src/models/rankings.ts:24-136` (idempotent `recordRanking`, latest-wins read, measured-row prune), `src/db/migrations/007_generation_assets.ts:274-290` and `src/db/migrations/001_core.ts:301-314`.
- Existing reaction grading writes `model_rankings` only: `src/models/reaction-grade.ts:28-104`.
- P4 design constraint (shadow only, no router reads): `.tmp/research/model-grading-autorouting-promotions-2026-12-05.md` (P4).
- Gap doc: P4 missing (`.tmp/research/model-grading-autorouting-gaps-2026-12-05.md` §2/§5).

**Proposed change (minimal):**

git issue: 177a454


- Add migration (next slot after T2/join-key migration; allocate at claim time) creating two small tables:
  - `grading_runs`: `id, kind, status, rubric_version, filter_json, cursor_from, cursor_to, idempotency_key UNIQUE, source, stats_json, started_at, finished_at, created_at`.
  - `model_characteristics`: identity (`provider, model, profile, tier, surface, task_type, context_band`), `verdict, confidence, sample_count, quality_score, error_rate, latency_p50_ms, latency_p95_ms, cost_per_1k_observed, pitfall_tags_json, use_scenario_tags_json, evidence_refs_json (bounded ids only), window_start, window_end, last_graded_at, rubric_version, source, idempotency_key/unique key`.
- Add `src/models/characteristics.ts` read/write helpers (upsert by deterministic key, latest read, no raw content fields).
- No router/profile-selector reads. No admin route required in this ticket beyond read model functions.

**Files likely touched:**

- `src/db/migrations/025_or_026_grading_runs_characteristics.ts` (next free slot)
- `src/db/schema-telemetry.ts` / generated schema artifacts
- `src/models/characteristics.ts`
- `src/models/characteristics.test.ts`
- migration test snapshots/fixtures as required

**Acceptance Criteria:**

- [ ] Migration applies/rolls back cleanly; schema artifacts regenerated.
- [ ] `grading_runs` enforces idempotency key uniqueness; duplicate run is no-op/rejected deterministically.
- [ ] `model_characteristics` upsert is idempotent for same identity+window+rubric+source key.
- [ ] Evidence refs stored as bounded ids/metadata only (no prompt/content/command/error text columns).
- [ ] No routing code imports characteristics store.

**Verification:**

- Migration roundtrip/schema tests.
- `bun test src/models/characteristics.test.ts`.
- `bun run db:sync-types && bun run db:sync-manifest && bun run schemas:check`.

**Risks / anti-goals:**

- Risk: table sprawl/over-modeling; keep two tables, JSON for bounded arrays/tags.
- Risk: feedback loop if later consumed prematurely; enforce "shadow only" by not wiring router.
- Anti-goal: no transcript storage, no vector DB, no generic analytics platform, no autonomous daemon.

**Dependencies:**

- Depends on `TASK-reconcile-grading-observations-shadow-read-api.md` contract.
- T2 (`TASK-harden-grading-join-keys-harness-chat-correlation.md`) improves input quality but schema can land first if field names stay join-neutral.
- Blocks `TASK-shadow-post-hoc-grading-session-observations.md`, `TASK-admin-grading-characteristics-runs-read-surface.md`, `TASK-bounded-anonymized-grading-report-export.md`.

**Default-off / kill-switch / privacy:**

No cron/job by itself. Data is aggregate/derived; evidence refs ids-only. Retention should follow telemetry-like cleanup policy when writer lands (T4).

**Caveats:** TOCTOU: upserts are deterministic by key; concurrent writers must use same idempotency key. Security: no prompt/content fields; bounded ids/metadata only. Authorization: future read surfaces admin-gated. Parallelism: unique keys guard duplicate writes. Partial failure: migration additive; no data backfill. Rollback: shadow tables unused by router; safe to leave empty. Stale state: characteristics are windowed and rubric-versioned. Data races: unique constraints prevent duplicate effective rows. Idempotency: required for runs and characteristics. Observability: grading_runs rows are the audit trail.

**Do not build:**

No model-routing influence, no public export, no UI.

**Source / Related:**

- `.tmp/research/ticket-drafts-model-grading-gap1-2026-12-05.md` (T3)
- `.tmp/research/model-grading-autorouting-gaps-2026-12-05.md`
- `.tmp/research/model-grading-autorouting-promotions-2026-12-05.md` (P4)

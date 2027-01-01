<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Add shadow post-hoc grading session over normalized observations

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-model-rankings-history.md

**Summary:**

Add a default-off, idempotent post-hoc grading session that reads normalized observations and writes shadow grading runs/characteristics. No provider calls, no LLM judge, no autoroute influence.

**Context:**

Post-finalization planning ticket filed from 2026-12-05 research drafts. No implementation landed in this ticket. Worktree/branch evidence is cited from local 1205 research/finalization notes; dev containment is unproven until finalized.

**Problem / why now:**

After T1/T3, the system still has no periodic/idempotent producer of characteristics from real observations. Manual one-offs are not enough for Gap 1's "use ledger/logs/anonymized analysis to improve grading process"; but any automation must be default-off, bounded, and no-provider-call.

**Evidence (file:line):**

- Current grading jobs are all enabled by default and only rankings prune/news/reaction/global import exist: `src/cron/jobs.ts:308-356`. Scheduler enforces unknown overrides (`src/cron/registry.ts:83-85`) and applies per-job enable/override (`:115-118`).
- Reaction grader is the only behavior-grade writer: `src/models/reaction-grade.ts:28-104`, writes `model_rankings` (`recordRanking` idempotent by observed_at key `src/models/rankings.ts:56-90`).
- T1 projection provides normalized observations; T3 provides shadow store.
- Gaps doc requires no always-on daemon, no provider calls, idempotent cursor/window (`.tmp/research/model-grading-autorouting-gaps-2026-12-05.md` §6).

**Proposed change (minimal):**

git issue: 07d183e


- Add a cron job `models.characteristics-grade` (name exact at implementation time) registered with `enabled: false` and guarded by P1 grading master switch once P1 lands.
- Job reads observations over a bounded window/cursor, computes aggregate characteristics (success/error/latency/cost/quality/pitfall tags) by safe identity keys, and upserts `grading_runs` + `model_characteristics`; optionally writes compatible `model_rankings` rows only for clearly defined metrics.
- No provider calls, no LLM judge, no transcript reads. Cursor/idempotency key = hash(kind, cursor_from, cursor_to, filter, rubric_version).
- On rerun same window+rubric: no duplicate effective rows (idempotent upsert/no-op). New rubric version => new run row + recomputed characteristics.

**Files likely touched:**

- `src/cron/jobs.ts`
- `src/cron/jobs.test.ts`
- `src/models/characteristics.ts` (writer)
- `src/models/grading-observations.ts` (consumer)
- `src/models/characteristics-grade.ts` (new)
- `src/models/characteristics-grade.test.ts` (new)

**Acceptance Criteria:**

- [ ] Job exists in catalog but is disabled by default; grading master kill switch disables it.
- [ ] Run produces `grading_runs` row with cursor/window/rubric and deterministic idempotency key.
- [ ] Same inputs+rubric rerun does not duplicate characteristics/ranking rows.
- [ ] Different rubric version creates a new auditable run and recomputed outputs.
- [ ] Aggregates preserve unknown/null for missing metrics and exclude weak/unknown joins from strong verdict promotion.
- [ ] No network/provider calls in job path (test via injected deps / spy).

**Verification:**

- `bun test src/cron/jobs.test.ts src/models/characteristics-grade.test.ts src/models/characteristics.test.ts`
- Typecheck for touched files.

**Risks / anti-goals:**

- Risk: biased/low-sample verdicts. Mitigation: sample floor (`MIN_SAMPLE_FLOOR` mindset), confidence field, `unknown` verdict.
- Risk: cost/latency/token averages become misleading when missing. Mitigation: count-based denominators, missing!=zero.
- Anti-goal: no autoroute influence, no full-analysis probe, no LLM scoring, no always-on daemon.

**Dependencies:**

- Depends on `TASK-reconcile-grading-observations-shadow-read-api.md` and `TASK-shadow-grading-runs-model-characteristics-schema.md`.
- Strongly recommended after `TASK-harden-grading-join-keys-harness-chat-correlation.md`.
- Requires P1 grading master kill switch landed/reconciled before any enablement discussion (keep default off).

**Default-off / kill-switch / privacy:**

`enabled:false` in job def; also behind grading master switch. Reads only allowlisted structural/metric fields. Audit trail in `grading_runs`.

**Caveats:** TOCTOU: windowed reads are point-in-time; idempotency key prevents duplicate effective rows. Security: no provider calls, no prompt/content reads. Authorization: operator/admin controls job enablement. Parallelism: idempotent upsert by key. Partial failure: run row records status; rerun safe. Rollback: disable job / leave shadow tables unused. Stale state: bounded cursor/window; recompute by new rubric version. Data races: unique idempotency keys. Idempotency: required. Observability: grading_runs status/stats.

**Do not build:**

No real-time event consumer, no user-facing dashboard yet, no external upload.

**Source / Related:**

- `.tmp/research/ticket-drafts-model-grading-gap1-2026-12-05.md` (T4)
- `.tmp/research/model-grading-autorouting-gaps-2026-12-05.md`
- `.tmp/research/model-grading-autorouting-promotions-2026-12-05.md` (P1/P4)

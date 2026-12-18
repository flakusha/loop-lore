<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Define grading characteristic catalog and anti-signal policy

**Status:** Not Started
**Priority:** high
**Epic:** epic-model-rankings-history
**Effort:** Medium
**Summary:** Define a versioned, test-locked catalog for grading characteristics and anti-signals so future graders/autoroute do not promote noise.
**Context:** Define versioned grading characteristic catalog and anti-signal policy (unknown!=zero, weak-join no-promote).
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Context

Gap 1/2 analysis identified that grading can become misleading without a stable rubric: missing values can be misread as zeros, weak joins can be treated as evidence, and policy/admission blocks can be miscounted as model-quality failures. The repo already has partial semantics (`MIN_SAMPLE_FLOOR` in `src/models/reaction-score.ts`, idempotent rankings in `src/models/rankings.ts`, missing!=zero in `src/routes/telemetry-llm-usage.ts`) but no single characteristic catalog.

Evidence:
- `src/models/reaction-score.ts:20-53` — `MIN_SAMPLE_FLOOR`, Beta prior, floor; confidence is sample-driven.
- `src/models/rankings.ts:55-90,115-136` — idempotent ingest key; latest-wins read.
- `src/routes/telemetry-llm-usage.ts:12-18,101-124,139-208` — aggregate-only, missing!=zero, no raw ids/payload.
- `tree/model-dispatch-overrides-1205/src/models/grading-observations.ts:21-56,78-81` — join confidence + evidence refs contract (reference shape).
- `.tmp/research/model-grading-gaps-1-2-6-2026-12-05.md` — Gap 1 requires unknown!=zero and weak-join no-promote.
- `.tmp/research/model-grading-gaps-4-3-5-2026-12-05.md` — defect-signal extraction needs confidence/exclusions.

## Proposed change

- Add a versioned rubric contract (code constant + doc/test) defining for each characteristic: dimension, unit, window, min sample, anti-signal, unknown!=zero rule, and join-confidence requirement.
- Define anti-signals/exclusions: `role_denied`/policy blocks, weak/unknown joins, missing metrics, cancellations classified as non-model faults, and small-sample buckets.
- Lock rules with tests (floor/cancel exclusions/weak-join-no-promote).

git issue: 32711cf


## Files likely touched

- `src/models/characteristics-catalog.ts` (new, pure constants/types)
- `src/models/characteristics-catalog.test.ts` (new)
- `src/models/reaction-score.ts` (only if shared floor constant is extracted; prefer no behavior change)
- `.plan/release/` or doc note only if needed (avoid new doc sprawl)

## Acceptance Criteria

- [ ] Versioned rubric contract exists with dimension, unit, window, min sample, anti-signal, unknown!=zero, join-confidence requirement.
- [ ] Tests lock floor behavior, cancel/policy exclusions, and weak/unknown-join-no-promote.
- [ ] Contract states missing!=zero for all numeric characteristics.
- [ ] Contract is pure data/types (no runtime side effects).

## Verification

- `bun test src/models/characteristics-catalog.test.ts`
- `bun run typecheck:backend` (if TS files touched)

## Risks / anti-goals

- Risk: overfitting rubric to sparse data. Mitigation: unknown/no-op and min-sample floors.
- Anti-goal: no ML scoring, no autonomous tuning, no routing influence.

## Dependencies

- Depends on T1 evidence contract; blocks/feeds T3/T4/T7.

## Default-off / kill-switch / privacy

- No runtime behavior change by itself; policy/catalog only.
- No PII/content; aggregate/metric definitions only.

## Caveats

- [INFERENCE] Initial window/min-sample values may need calibration after shadow soak.

## Do not build

- No auto-tuning, no LLM judge, no daemon.

## Source

- `.tmp/research/model-grading-gaps-1-2-6-2026-12-05.md`
- `.tmp/research/model-grading-gaps-4-3-5-2026-12-05.md`
- `.tmp/research/model-grading-autorouting-external-landscape-2026-12-05.md`

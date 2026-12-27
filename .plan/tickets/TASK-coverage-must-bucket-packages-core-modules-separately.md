<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Coverage must bucket `packages/core` modules separately

**Status:** Done
**Priority:** High
**Effort:** Medium
**Epic:** epic-cicd-pipeline
**Caveats:** partial failure, stale state, observability

**Context:**

Collapsing `packages/core` hides module-level regressions; bucket its modules separately.

**Summary:**

Coverage aggregation collapses all `packages/core` modules into one bucket, hiding module-level regressions.

**Evidence:**

- Research-cited coverage aggregation behavior under `scripts/check/coverage/`.
- Fresh lcov evidence cited in `.tmp/research/tomorrow-followups-2026-11-21.md`.

**Scope:**

- Bucket `packages/core/src/<module>` separately.
- Preserve existing project-wide reporting behavior.
- Add or update a regression test proving that core modules are not collapsed.

**Acceptance Criteria:**

- [x] Core modules have separate coverage buckets.
- [x] A regression test fails if the buckets collapse again.

git issue: 153d530

- [x] Coverage/check gates pass for the affected scope.

**Resolution:**
Closed as fixed under PLAN-package-split S2 (stale `Not Started`). Per-package coverage bucketing landed in `96299fda2`: `<pkg>:<dir>` buckets in `scripts/check/coverage/lcov.mjs:40-51`, regression tests in `scripts/check/coverage-lcov.test.ts:25-61` (exact per-package bucket assertions; a collapse fails). Targeted re-run 2026-12-27: `coverage-lcov.test.ts` + `test-gaps.test.mjs` 22 pass / 0 fail.

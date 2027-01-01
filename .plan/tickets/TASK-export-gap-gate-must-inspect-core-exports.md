<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Export-gap gate must inspect core exports

**Status:** Done
**Priority:** High
**Effort:** Medium
**Epic:** epic-cicd-pipeline
**Caveats:** partial failure, stale state, observability

**Context:**

Core exports sit outside the gap walk, so missing core coverage can pass silently.

**Summary:**

The export-gap check does not inspect core exports, so missing core coverage can pass unnoticed.

**Scope:**

- Extend the export-gap walk to core exports.
- Resolve `@loop-lore/core/*` specifiers correctly.
- Regenerate the baseline only after the implementation change.
- Do not delete genuine debt entries in order to make the gate pass.

**Acceptance Criteria:**

- [x] Core exports are included in export-gap analysis.
- [x] Core specifier resolution is tested.
- [x] The regenerated baseline reflects the corrected walk.
- [x] Relevant gates pass.

**Resolution:**
Closed as fixed under PLAN-package-split S2 (stale `Not Started`). Core-walk landed in `af4922be5`: `scripts/check/test-gaps.mjs:73,439-441,450` walks `packages/core/src` (assets extension `4e545f736`); `@loop-lore/core/*` re-export resolution tested at `scripts/check/test-gaps.test.mjs:391-400`; baseline regenerated in the same commit (`test-gaps-baseline.json` +173 lines). Targeted re-run 2026-12-27: 22 pass / 0 fail.


git issue: ab1f62e

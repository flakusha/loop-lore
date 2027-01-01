<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Slice 2 gates remainder: package coverage for size, wiring, knip and ESLint

**Status:** Not Started
**Epic:** epic-monorepo-package-separation.md
**Priority:** medium
**Effort:** Medium
**Caveats:** the size-gate offender policy is an open operator decision (recommend `size-allow` pins now, split opportunistically); gates must cover `packages/` without new exemptions.

**Summary:**

**Context:**

Finish Slice 2 of the package split: the check gates still measure only `src/` while three real package offenders exist (from `.tmp/research/package-split-history-2026-12-26.md`, PSH:61,92):

- `packages/core/src/config/load/first-boot.ts` — 484 lines
- `packages/core/src/config/sections/harness.ts` — 344 lines
- `packages/core/src/utils/url-validation.ts` — 281 lines

Coverage mapping debt (`.tmp/research/next-research-wave2/gate-core.md`): core coverage unbucketed at `scripts/check/parallel/lcov.mjs:37`; scoped coverage maps `packages/core/src` to a nonexistent `src/packages` path; the export-gap gate walks only `src/` with 389 core shims.

Also: wiring check hardcodes `src/` globs (`scripts/check-wiring.ts:52-64`); knip excludes `packages/**` (`knip.json:155-157`); ESLint emits "file ignored" warnings for `packages/core/**`.

**Acceptance Criteria:**

- [ ] Size gate covers `packages/` with a decision-backed policy for the three offenders
- [ ] Wiring-check globs include package factories
- [ ] knip and ESLint cover `packages/**` without ignored-file warnings
- [ ] Coverage buckets map `packages/*` correctly (lcov.mjs)

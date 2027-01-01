<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: World location image select and generate

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-entity-image-select-generate
**Tags:** locations, frontend, gallery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Select/generate lane (S). Epic: epic-entity-image-select-generate.

## Scope

Location rows inside the world edit Locations tab: thumbnail plus choose/generate actions,
saved through the locations mixin and the S-mig column.

## Dependencies

S5.

## Acceptance Criteria

- [ ] Each location row shows its image (or placeholder) with Choose and Generate actions.
- [ ] Choose/Generate reuse the S5 field partial and S1/S3 primitives.
- [ ] Saving persists `locations.image_asset_id`; clearing removes it.
- [ ] Tests for row render, set, clear.

## Migration ownership

Consumes S lane migration **056**.

## Cross-links

- Epic: epic-entity-image-select-generate
- Depends on: S5
- Related: S8, V12 (video location pictures later)

## Caveats

- **Authorization**: location edits stay world-owner scoped.
- **Stale state**: the row re-renders after save without losing scroll position.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.

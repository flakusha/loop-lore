<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Variant manager world scope UI

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-avatar-media-and-scoped-variants
**Tags:** avatar, frontend, ui
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Variant/animated lane (V). Epic: epic-avatar-media-and-scoped-variants.

## Scope

Variant manager UI: scope selector and badges in the wardrobe avatar grid, scope fields in
the create form, and a world-scope tab in world config. Asset choice goes through S1's
`openAssetPicker` (never a second picker).

## Dependencies

V9; S1.

## Acceptance Criteria

- [ ] Grid rows show scope badges (world/location/persona) and an animation badge.
- [ ] Create form sets scope; the world selector is populated from worlds the caller can use.
- [ ] World config tab lists/edits world-scoped defaults.
- [ ] Choosing an asset opens `openAssetPicker` instead of a new upload-only flow.
- [ ] Tests for the scope selector, badge, and create payload.

## Migration ownership

None.

## Cross-links

- Epic: epic-avatar-media-and-scoped-variants
- Depends on: V9, S1
- Related: FEAT-avatar-expression-system, TASK-character-multi-avatar
- Sibling lane: epic-entity-image-select-generate

## Caveats

- **Consistency**: page and modal world surfaces must share one field partial.
- **Stale state**: switching world refreshes the variant list.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.

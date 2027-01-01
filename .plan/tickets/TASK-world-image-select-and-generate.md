<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: World image select and generate

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-entity-image-select-generate
**Tags:** worlds, frontend, gallery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Select/generate lane (S). Epic: epic-entity-image-select-generate.

## Scope

World image field on both world edit surfaces (full page and modal), using S1's picker and
S3's prompt builder, persisted through the S-mig columns. One shared field partial.

## Dependencies

S1, S3, S-mig.

## Acceptance Criteria

- [ ] The same image field partial appears in `src/frontend/alpine/world-edit.ts` (page) and `src/partials/worlds/edit-modal.html` (modal).
- [ ] Choose opens `openAssetPicker` filtered to images; Generate opens `openImageGenerator` with the world spec.
- [ ] Selecting/generating updates the preview and the hidden field; clearing removes it.
- [ ] Save persists `image_asset_id`; both surfaces show the same value after reload.
- [ ] Tests for page and modal save/clear.

## Migration ownership

Consumes S lane migration **056**.

## Cross-links

- Epic: epic-entity-image-select-generate
- Depends on: S1, S3, S-mig
- Consumed by: S6, S8
- Related: V7 (avatar scope uses worlds)

## Caveats

- **Consistency**: no split-brain between the two world edit surfaces.
- **Authorization**: only the world owner may change its image.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.

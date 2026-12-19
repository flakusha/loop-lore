<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Character avatar select from gallery

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Epic:** epic-entity-image-select-generate
**Tags:** avatars, frontend, gallery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Select/generate lane (S). Epic: epic-entity-image-select-generate.

## Scope

Character edit avatar block: a "Choose from gallery" action that fills the existing hidden
input, plus a larger detail-sized avatar preview. No new save path.

## Dependencies

S1 (shared picker; being implemented in `tree/avatar-picker-slice1`).

## Acceptance Criteria

- [ ] The avatar block at `src/routes/views/character-edit-form.ts:152-161` renders a detail-sized, responsive avatar preview (not the fixed 128px box) with the same `#avatar-preview` id, alt text derived from the character name, and `/api/v1/assets/<id>/thumb` as the default source.
- [ ] The hidden `#char-avatar-id` input and the existing `saveCharacterEdit` -> `PUT /api/v1/actors/:id` path are unchanged.
- [ ] A "Choose from gallery" button calls `openAssetPicker({ accept: "image", onSelect })`; on select it writes the hidden input, refreshes the preview, and toasts "Save to apply".
- [ ] No-avatar state keeps a labelled placeholder and the remove button still clears both input and preview.
- [ ] Tests in `src/routes/views/character-edit-form.test.ts` and `src/frontend/pages/characters-edit-form.test.ts` cover the new button and the preview refresh.
- [ ] **Operator note (2026-12-19):** "on the character edit page, a bigger avatar is expected in the HTML code to represent the character in more detail."

## Migration ownership

None.

## Cross-links

- Epic: epic-entity-image-select-generate
- Depends on: S1
- Related: S4, V3 (media render helper), TASK-character-avatar-gallery-binding (Done)

## Caveats

- **Backward compatibility**: keep the element ids the save path reads.
- **Accessibility**: alt text must update when the avatar changes.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.

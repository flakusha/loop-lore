<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Epic: Entity Image Select & Generate

**Overview:** (see sections below)

**Status:** Not Started
**Status Note:** Not Started
**Priority:** Medium
**Effort:** Large
**Type:** Feature Epic
**Tags:** frontend, gallery, assets, picker, generation, avatars, worlds, locations
**Parent Epic:** Multimodal Asset Reuse (`epic-multimodal-asset-reuse.md`)

## Overview

Join three already-working pieces that were never connected: gallery search/preview,
image generation with actor-avatar binding, and the character/world edit forms. Deliver a
shared asset picker and image generator, then wire them into character avatars, emotion
avatars, world images and location images.

Planning source:
`.tmp/intercom/PLAN-avatar-select-generate-2026-12-19.md` and the cross-lane
reconciliation `.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`.

## Sub-Epic of

Part of **Multimodal Asset Reuse**. Cross-links: `epic-character-core-system.md`,
`epic-frontend-gallery.md`, `epic-wardrobe-avatar-variants.md`,
`epic-vector-graphics-generation.md`.

## Scope

- Shared `openAssetPicker` with a select mode in the gallery card renderer.
- Shared `openImageGenerator` dialog and a pure entity-image prompt builder.
- Character avatar select-from-gallery and generate-from-description.
- World and location image columns, fields (page + modal) and picker/generator wiring.
- Emotion avatars generated from the character description, forwarding avatar scope when
  the sibling lane lands.
- `asset_links` provenance for picked/generated entity images, with unlink on clear.

## Key Integrations

- Gallery: `src/routes/views/search.ts`, `gallery-cards.ts`,
  `src/frontend/components/asset-preview-modal.ts`.
- Generation: `src/generation/image-gen-route.ts` (`bindActorAvatar`,
  `persistGeneratedImages`, `bindGeneratedVariants`).
- Character edit: `src/routes/views/character-edit-form.ts`,
  `src/frontend/pages/characters-edit-form.ts`, `src/routes/characters/update.ts`.
- Worlds/locations: `src/frontend/alpine/world-edit.ts`,
  `src/partials/worlds/edit-modal.html`, `src/locations/`.
- Sibling lane `epic-avatar-media-and-scoped-variants.md` owns avatar scope/animation.

## Tasks

Filed as tickets S-mig and S1-S8; see the ticket index.

## Dependencies

- Parent: `epic-multimodal-asset-reuse.md` (stays Not Started; this is its UX sub-epic).
- Sibling: `epic-avatar-media-and-scoped-variants.md`.
- Existing picker ticket: `TASK-gallery-asset-reuse-picker-for-world-location-item-creation.md`
  owns S1 (amend, do not duplicate).
- Existing emotion ownership ticket:
  `BUG-emotion-avatar-baseavatarid-is-unchecked-cross-user-asset-me.md` (Wontfix; S7
  references its resolution, does not reopen it).

## Linked Tasks

- TASK-gallery-asset-reuse-picker-for-world-location-item-creation (S1, amended)
- TASK-world-and-location-image-columns
- TASK-character-avatar-select-from-gallery
- TASK-entity-image-prompt-builder
- TASK-character-avatar-generate-from-description
- TASK-world-image-select-and-generate
- TASK-world-location-image-select-and-generate
- TASK-emotion-avatars-generate-from-description
- TASK-entity-image-provenance-links
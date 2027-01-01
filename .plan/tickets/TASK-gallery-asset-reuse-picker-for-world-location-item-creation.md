<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Gallery asset reuse picker for world/location/item creation

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Epic:** epic-entity-image-select-generate
**Caveats:** authorization (select mode returns only assets the viewer can already see); stale state (grid reload after pick); partial failure (closing the modal restores focus and leaves the field unchanged); data races (one picker instance at a time).

## Summary

No creation flow for worlds, locations, or items supports reusing an existing gallery asset: routes/worlds/worlds.ts touches asset_links only on delete; entity-routes/location-explorer/actor-items/story-items have zero asset integration. Character create accepts a fresh upload only (no pick-existing). Build a shared asset-picker component (browse own/shared/public assets, select, link with entityType/entityId/label) and wire it into world/location/item create+edit forms and character setup flows. Reuse the existing linkAsset service API.

## Acceptance Criteria

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


## S1 filing (2026-12-19)

Lane: Select/generate lane (S), slice S1 in `.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md` §6.
Dispatch: dispatched in parallel on 2026-12-19.
**Parallel implementation:** worktree `tree/avatar-picker-slice1`, branch `avatar-picker-slice1`.
Epic: epic-entity-image-select-generate (child of epic-multimodal-asset-reuse).

### Scope (from the reconciled plan)

- `renderGalleryCards(vm, { action: "pick" })` option, defaulting to preview.
- `select=1` mode in `serveGallerySearch` and `data-asset-id/-filename/-type/-thumb` on cards.
- `assetPicker()` state factory + `src/components/asset-picker.html`, mounted once in layout.
- Global `openAssetPicker(options)` with `onSelect(PickedAsset)`.
- Reuse the filter bar, NSFW blur and empty/error states.

### Acceptance Criteria

- [ ] The gallery card renderer keeps its default preview behaviour and adds a select mode.
- [ ] Select mode returns `{ id, filename, assetType, thumbUrl, tags }` through `onSelect`.
- [ ] The picker opens from any page (including htmx fragments) and restores focus on close.
- [ ] NSFW blur/reveal and empty/error states match the gallery page.
- [ ] Unit tests for select-mode rendering and the picker callback.

### Cross-links

- Epic: epic-entity-image-select-generate
- Consumed by: TASK-character-avatar-select-from-gallery (S2), TASK-gallery-animation-badge-and-poster (V6), TASK-variant-manager-world-scope-ui (V10)
- Related: TASK-multimodal-asset-reuse, epic-frontend-gallery


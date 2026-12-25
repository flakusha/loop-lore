<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Gallery set and 3D surface

**Status:** Blocked
**Status Note:** 2026-12-11 — folded into the 1.0.0 release scope (was ruled OUT of 1.0.0 in `TASK-decide-1-0-0-epic-scope-exclusions.md`), but the work is blocked on two epics that are not started and are not in the 1.0.0 cut: `epic-view-set-generation.md` and `epic-3d-generation.md` (both Status Not Started). The gallery-side half of the contract is specified here so it can land with the generation epics.
**Priority:** Medium
**Effort:** Medium
**Type:** Feature Task
**Tags:** gallery, views, 3d
**Epic:** epic-gallery-batch-operations
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability
**Summary:** Set cards plus 3D/splat preview cards integration (viewer component from the 3D epic), camera/format chips, and facet-filter readiness once generation facts land. AC: gallery renders view-set grouped cards and 3D preview cards without loading full-size blobs; chips derive from generation facts; facet filter composes with existing tag filters.
**Context:** The gallery side of this surface does not exist yet: the gallery view model carries no `previewRef` / `posterRef` / set grouping (`src/routes/views/view-models/gallery-grid.ts:27-38` holds id, filename, assetType, sizeBytes, createdAt, thumbUrl, tags, nsfw, previewIcon, previewLabel), and the card renderer has no 3D branch (`src/routes/views/gallery-cards.ts`). The non-image preview cell itself already shipped, so a `model` asset renders a type-derived icon rather than a broken thumbnail (`src/routes/views/view-models/gallery-grid.ts:68` `previewForAssetType`). What is missing is the typed preview reference the 3D viewer consumes and the grouped set cards, and both need generation facts that no epic has produced yet.
**Acceptance Criteria:**
- [ ] `GalleryAssetItem` carries typed `previewRef` / `posterRef` fields for model and set assets; the grid never loads full-size model bytes (only the referenced preview).
- [ ] The card renderer has a `model` / set branch that renders the poster and the typed reference, alongside the existing type-icon fallback.
- [ ] Camera and format chips are derived from the generation facts, not from user-supplied filenames.
- [ ] The facet filter composes with the existing tag filter through the one shared filter evaluator, without forking filter logic per frontend.
- [ ] The web modal has a `model` branch; the egui modal is explicitly out of scope for this ticket because egui has no binary fetch path today.
**Caveats:** Security (the preview reference must be resolved through the same authorization path as the asset itself, never from a raw client path); performance (the grid renders references only, never full-size model blobs); stale state (a poster reference that no longer resolves must fall back to the type icon, not a broken card); blocked dependency (the typed preview reference and set grouping require `epic-view-set-generation.md` and `epic-3d-generation.md`, both Status Not Started and outside the 1.0.0 cut — the gallery-side contract lands with them); egui parity (the egui modal is not covered here).

<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Gallery-Generation Linkage Wiring

**Status:** Done
**Status Note:** 2026-12-11 — closed against dev: the premise is wrong and the capability already shipped. Generated assets are persisted and linked at generation time, and the gallery lists every visible asset, so no gallery registration endpoint exists or is needed. The family was folded into the 1.0.0 release scope in the same pass; nothing is left to ship from this ticket.
**Priority:** Medium
**Effort:** Medium
**Type:** Feature Task
**Tags:** gallery, generation, linkage, assets
**Epic:** epic-frontend-gallery
**Summary:** Generation results become visible in the gallery without a separate gallery registration step.
**Context:** The old premise ("gallery items are currently orphans from the generation process", "add workflow steps in generation-engine to call the gallery-service-link logic") does not hold on dev. Image generation persists each result as an asset and links it (`src/generation/image-gen-route.ts:550` calls `persistGeneratedImages`), audio generation does the same (`src/generation/audio-gen-route.ts:148` and `:166`), and the shared generation service performs the same persist-and-link step (`src/generation/service.ts:196` and `:213`); the honkbox blender dispatch links its output the same way (`src/generation/honkbox-blender-dispatch.ts:266`). The gallery grid is a view over visible assets (`src/routes/views/gallery.ts`, visibility via `visibleGalleryAssetFilter`), so a generated and linked asset appears in the gallery grid with no extra registration call. There is no "gallery registration endpoint" in the codebase to call.
**Acceptance Criteria:**
- [x] A generated image is persisted as an asset and linked to its entity at generation time (`src/generation/image-gen-route.ts:550`).
- [x] A generated audio asset is persisted and linked the same way (`src/generation/audio-gen-route.ts:148`, `:166`).
- [x] The gallery grid lists every visible asset, so generated assets appear without a separate registration step (`src/routes/views/gallery.ts`).
**Caveats:** Visibility is the only gate — a generated asset is shown if the viewer can see it, and a chat-encrypted asset inherits the chat's visibility rather than any gallery-specific rule; there is deliberately no gallery "registration" write path, so a future feature that needs one must be designed rather than wired into the existing flow.
- [ ] Tests passing
- [ ] Documentation updated

<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Gallery non-image asset preview

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-frontend-gallery

**Summary:** Give non-image gallery assets a usable icon/type-label preview cell instead of a broken image thumbnail.

**Context:** The gallery view-model only produced an image `thumbUrl`, so audio/video/model/memory/other rows had nothing renderable in the JSON branch and the Htmx card renderer. Implemented in the `promotion-1204` worktree: `src/routes/views/view-models/gallery-grid.ts` derives `previewIcon`/`previewLabel` from the persisted `AssetType` only (image 🖼️, audio 🎵, video 🎬, model/memory/other 📄), and `src/routes/views/gallery-cards.ts` renders the icon with an accessible `aria-label` while escaping the attacker-controlled filename. Below-cut item from the promotion packet, implemented anyway.

**Acceptance Criteria:**

- [ ] Every asset type gets a fixed icon and type label derived only from the persisted type.
- [ ] `thumbUrl` stays image-only.
- [ ] A hostile filename or id cannot influence the preview cell.

**Caveats:** Security (filename escaped with `escapeHtml`, id escaped in the fallback URL); stale state (`src/frontend/egui-gallery.ts` still feeds `thumbUrl` to `requestThumbnail` and does not render the new fields — Htmx cards do); no change to `packages/assets/**`.

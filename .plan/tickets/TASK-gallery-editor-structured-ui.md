<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Gallery editor 1.0.0 slice (upload, metadata, link manager)

**Status:** Not Started
**Status Note:** 2026-12-11 — folded into the 1.0.0 release scope (was ruled OUT of 1.0.0 in `TASK-decide-1-0-0-epic-scope-exclusions.md`). Re-scoped to what dev does not have yet; the already-shipped parts of the old scope are dropped.
**Priority:** High
**Effort:** Medium
**Type:** Feature Task
**Tags:** frontend, gallery-editor, upload, metadata, assets
**Epic:** epic-frontend-gallery
**Summary:** The 1.0.0 slice of gallery management: multi-file upload, editable asset metadata (alt text, license, attribution), and a link/usage manager panel. Folders and collections are deferred.
**Context:** Most of the old ticket's scope already shipped: the upload modal exists but takes only one file (`src/frontend/gallery-upload.ts:40` reads `files[0]`), tag routes exist, asset link create/delete exist (`packages/assets/src/assets/controller.ts:395-444`), share and delete exist, batch download/delete exist (`src/routes/assets.ts:292`, `:350`), upload de-duplicates by content hash (`packages/assets/src/assets/service/create.ts:288-321`), and the grid renders with search and filter. What is missing: multi-file upload; metadata editing — `PATCH /assets/:id` currently only accepts visibility (`packages/assets/src/assets/controller.ts:203-227`), so alt text, license and attribution cannot be edited; and a link/usage manager UI, even though the link routes and the link listing already exist.
**Acceptance Criteria:**
- [ ] The upload modal accepts multiple files in one drop or selection and creates one asset per file (`src/frontend/gallery-upload.ts:40` currently takes only `files[0]`).
- [ ] `PATCH /assets/:id` accepts `alt_text`, `license` and `attribution` alongside visibility, and the gallery detail panel edits them inline (`packages/assets/src/assets/controller.ts:203-227`).
- [ ] A link manager panel lists the chats, characters and worlds an asset is linked to, and can add and remove links through the existing link routes.
- [ ] The per-asset usage count (number of links) is shown next to delete, sourced from that link list.
- [ ] Folders and collections are explicitly NOT part of 1.0.0 and are not started here.
**Caveats:** Authorization (metadata edits are limited to the asset owner or an admin); validation (license and attribution length caps, and an empty license must clear the field rather than store "undefined"); optimistic UI must be reconciled against the server response; de-duplication means re-uploading identical bytes returns the existing row instead of creating a second asset.

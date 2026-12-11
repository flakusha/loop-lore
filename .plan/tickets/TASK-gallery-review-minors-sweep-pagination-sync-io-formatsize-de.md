<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: gallery-review minors sweep (formatSize dedupe, any-typing)

**Status:** Not Started
**Status Note:** 2026-12-11 — folded into the 1.0.0 release scope (was ruled OUT of 1.0.0 in `TASK-decide-1-0-0-epic-scope-exclusions.md`). Two of the original four sub-items were closed against dev: the grid pager moved to `TASK-gallery-fuzzy-search-pagination.md`, and the blocking-IO premise no longer holds on the read path.
**Priority:** Medium
**Effort:** Small
**Type:** Feature Task
**Tags:** gallery, dedupe, typing, frontend
**Epic:** epic-io-formats
**Summary:** Two ride-along cleanups that are still open on dev: consolidate the duplicated byte-formatting helpers into the shared one, and replace the `any`-typed gallery media helpers with real types.
**Context:** Item 1 of the old list (grid pager UI) is now owned by `TASK-gallery-fuzzy-search-pagination.md`, which also carries the load-more control. Item 2 (blocking IO on the serve path) is stale: the asset read path already streams via `Bun.file` (`packages/assets/src/assets/service/read.ts:69`, `packages/assets/src/assets/serve-file.ts:27`); the remaining `fs.writeFileSync` / `fs.mkdirSync` calls in `packages/assets/src/assets/service/file-system.ts:134` and `:151` are on the write path, not the per-request serve path. Item 3 is still open: a shared `formatSize` exists (`src/utils/format-size.ts:9`) and is used by the gallery cards, asset preview and tui views, but duplicates remain at `src/frontend/pages/shared.ts:37`, `src/frontend/components/asset-preview-modal.ts:51`, `src/frontend/alpine/model-manager.ts:227` and `src/frontend/alpine/admin-harness-files.ts:47` (`formatBytes`). Item 4 is still open: `src/frontend/alpine/chat-utils/gallery.ts:15` (`getMediaStyle(asset: any, ...)`) and `:45` (`openMediaPreview(asset: any)`) still use `any`, and `openMediaPreview` silently no-ops for audio and video (only the image branch is handled).
**Acceptance Criteria:**
- [ ] `src/frontend/pages/shared.ts`, `src/frontend/components/asset-preview-modal.ts`, `src/frontend/alpine/model-manager.ts` and `src/frontend/alpine/admin-harness-files.ts` import the shared formatter (`src/utils/format-size.ts`) instead of carrying their own copy.
- [ ] `src/frontend/alpine/chat-utils/gallery.ts` no longer takes `any` for the asset argument in `getMediaStyle` and `openMediaPreview`; the gallery asset DTO type is used.
- [ ] `openMediaPreview` handles the audio and video branches or states plainly that they are unsupported, instead of silently doing nothing.
- [ ] The grid pager is not implemented here — it belongs to `TASK-gallery-fuzzy-search-pagination.md`.
**Caveats:** The shared helper returns slightly different strings than the old local copies (unit scaling), so any consumer asserting on the exact label must be updated in the same change; the `any` removal touches a public helper signature used by the chat sidebar, so its call sites need the same commit.

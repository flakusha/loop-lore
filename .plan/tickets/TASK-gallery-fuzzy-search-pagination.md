<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Gallery relevance-ranked search + pager (no new endpoint)

**Status:** Not Started
**Status Note:** 2026-12-11 — folded into the 1.0.0 release scope (was ruled OUT of 1.0.0 in `TASK-decide-1-0-0-epic-scope-exclusions.md`). Re-scoped: the original "new `GET /api/assets/search` endpoint" design is dropped — the unified search service already exists, so the work is wiring plus a pager, not a second search API.
**Priority:** High
**Effort:** Medium
**Type:** Feature Task
**Tags:** gallery, search, pagination, relevance, facets
**Epic:** epic-frontend-gallery
**Summary:** Make the gallery grid and gallery search rank by the shipped unified search service instead of plain filename `LIKE`, give the grid a pager, and return facet counts — without adding a new search endpoint.
**Context:** The premise of the old ticket ("client-side `globalThis.filterAssets` LIKE-substring filter, no backend authority, no pagination") no longer holds. What dev actually has: a server-side gallery search (`src/routes/views/search.ts:29-73`, `serveGallerySearch` — `LIKE` on name and description, `page` param, `offset` paging at `GRID_PAGE_SIZE` 200 in `src/routes/views/gallery.ts:17` and `:58`), a unified search service with an asset fuzzy tier (`src/search/providers/assets.ts:98-124`, `fuzzyScore` ranking) reachable through the single `/api/v1/search` omni route, and an htmx filter bar that already posts to `/dynamic/gallery/search` (`src/components/filter-bar.html`, wired at `src/views/gallery.html:26`). The legacy client helper `globalThis.filterAssets` (`src/frontend/pages/gallery.ts:11`, declared `src/frontend/loaders.d.ts:80`) has no callers left. The genuine residue: gallery results are not relevance-ranked, the grid has no pager UI (`src/components/load-more.html` exists but the gallery page never includes it), and no facet counts are returned.
**Acceptance Criteria:**
- [ ] Gallery grid and gallery search results are ranked by the unified search service's asset fuzzy tier (`src/search/providers/assets.ts`), not by plain filename ordering.
- [ ] No second search endpoint is introduced: `/api/v1/search` and `/dynamic/gallery/search` remain the only search entry points.
- [ ] The gallery grid renders the existing load-more control (`src/components/load-more.html`), appending the next page of rows; the control appears only when a next page exists.
- [ ] Search responses expose type and tag facet counts, and the filter bar renders them.
- [ ] The dead `globalThis.filterAssets` helper and its `loaders.d.ts` declaration are removed.
- [ ] Existing sort options (name / newest / oldest) keep working on the grid.
**Caveats:** Authorization (search results must apply the same visibility filter as the grid, or the pager leaks other users' assets); encrypted assets fall back to no fuzzy hit (no plaintext to match); pagination is offset-based at 200 rows per page, so deep pages stay linear; the load-more control is shared markup and its htmx target must stay `#asset-grid`.

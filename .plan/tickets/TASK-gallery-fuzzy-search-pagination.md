<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Gallery relevance-ranked search + pager (no new endpoint)

**Status:** Done
**Status Note:** 2026-12-11 — folded into the 1.0.0 release scope (was ruled OUT of 1.0.0 in `TASK-decide-1-0-0-epic-scope-exclusions.md`). Re-scoped: the original "new `GET /api/assets/search` endpoint" design is dropped — the unified search service already exists, so the work is wiring plus a pager, not a second search API.
**Priority:** High
**Effort:** Medium
**Type:** Feature Task
**Tags:** gallery, search, pagination, relevance, facets
**Epic:** epic-frontend-gallery
**Summary:** Make the gallery grid and gallery search rank by the shipped unified search service instead of plain filename `LIKE`, give the grid a pager, and return facet counts — without adding a new search endpoint.
**Context:** The premise of the old ticket ("client-side `globalThis.filterAssets` LIKE-substring filter, no backend authority, no pagination") no longer holds. What dev actually has: a server-side gallery search (`src/routes/views/search.ts:29-73`, `serveGallerySearch` — `LIKE` on name and description, `page` param, `offset` paging at `GRID_PAGE_SIZE` 200 in `src/routes/views/gallery.ts:17` and `:58`), a unified search service with an asset fuzzy tier (`src/search/providers/assets.ts:98-124`, `fuzzyScore` ranking) reachable through the single `/api/v1/search` omni route, and an htmx filter bar that already posts to `/dynamic/gallery/search` (`src/components/filter-bar.html`, wired at `src/views/gallery.html:26`). The legacy client helper `globalThis.filterAssets` (`src/frontend/pages/gallery.ts:11`, declared `src/frontend/loaders.d.ts:80`) has no callers left. The genuine residue: gallery results are not relevance-ranked, the grid has no pager UI (`src/components/load-more.html` exists but the gallery page never includes it), and no facet counts are returned.
**Acceptance Criteria:**
- [x] Gallery grid and gallery search results are ranked by the unified search service's asset fuzzy tier (`src/search/providers/assets.ts`), not by plain filename ordering.
- [x] No second search endpoint is introduced: `/api/v1/search` and `/dynamic/gallery/search` remain the only search entry points.
- [x] The gallery grid renders the existing load-more control (`src/components/load-more.html`), appending the next page of rows; the control appears only when a next page exists.
- [x] Search responses expose type and tag facet counts, and the filter bar renders them.
- [x] The dead `globalThis.filterAssets` helper and its `loaders.d.ts` declaration are removed.
- [x] Existing sort options (name / newest / oldest) keep working on the grid.
**Caveats:** Authorization (search results must apply the same visibility filter as the grid, or the pager leaks other users' assets); encrypted assets fall back to no fuzzy hit (no plaintext to match); pagination is offset-based at 200 rows per page, so deep pages stay linear; the load-more control is shared markup and its htmx target must stay `#asset-grid`.

## Resolution (2026-12-30)

Verified shipped on dev; branch `next-cycle-1230`:

- Unified fuzzy ranking: `src/routes/views/gallery.ts:10` imports `searchAssets` from
  `../../search`; query path `:117-164` calls it (`src/search/index.ts:15` →
  `src/search/convenience.ts:134` → `src/search/providers/assets.ts:841` `fuzzyScore`) and
  preserves hit order unless an explicit sort is passed.
- No second endpoint: only `/dynamic/gallery/search` (`src/routes/views/plugin-dynamic.ts:179` →
  `src/routes/views/search.ts:44` → `loadGalleryPage`) and `/api/v1/search`.
- Pager/load-more: `GRID_PAGE_SIZE = 200` (`gallery.ts:34`), page/offset/hasMore
  (`:106-107,163-164,199-207`), `buildGalleryNextPageUrl` (`:73-82`),
  `renderGalleryLoadMore` (`:285`, `search.ts:60`, `gallery-cards.ts:156-176`); control only
  rendered when `hasMore` and OOB-replaced/removed on append; `src/views/gallery.html:62`
  includes `load-more.html`.
- Facets: `buildGalleryFacets` (`gallery-query.ts:149-166`), `renderGalleryFacetsOob`
  (`gallery-cards.ts:141-145`) targeting `.filter-facets` (`src/components/filter-bar.html:60`);
  emitted by `gallery.ts:286` and `search.ts:60`.
- Dead `filterAssets` removed: only the comment at `src/frontend/loaders.d.ts:93` remains.
- Sort options: `gallery.ts:104-105,180-186` and `sortGalleryRows`
  (`gallery-query.ts:134-147`).
- Tests: `src/routes/views/gallery.test.ts`, `gallery-query.test.ts`, `gallery-cards.test.ts`,
  `view-models/gallery-grid.test.ts`, `search.test.ts`; targeted run: 119 pass / 4 skip /
  0 fail across 8 suites.

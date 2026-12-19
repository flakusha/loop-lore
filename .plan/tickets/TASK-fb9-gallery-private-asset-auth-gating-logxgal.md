<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: FB9 gallery private-asset auth gating (LOGxGAL)

**Status:** In Progress
**Priority:** high
**Effort:** Small
**Epic:** epic-frontend-gallery

**Summary:**

**Status:** In Progress
**Priority:** high
**Effort:** S (route and view guard plus test)
**Summary:** Enforce auth gating for private gallery assets at the gallery route and view layer: anonymous and unauthorized requests for private assets are denied in the gallery route and view instead of relying on downstream checks.
**Context:** Source row matrix-frontend-backend-integration.md FB9 (LOGxGAL: private gallery assets require auth). Filed from 05-prioritization.md section 4 Now. R05 F2 upholds the now band (score 5, V3/E1/R2/U1); R05 F4 spot-check found only bug-fix and audit tickets on existing gates (BUG-gallery-grid-exposes-other-users-private-assets, Done), so no epic-linkage ticket exists. Files per R05 F2: src/routes/views/gallery.ts and src/views/gallery.html. Dedup: grepped index.json for gallery-search, visibility-filter, private-assets, gallery-grid-exposes; only prior bug fixes, no covering ticket.
**Acceptance Criteria:**
- Private gallery assets require auth at the route and view layer; anonymous requests get 401 or redirect, never asset bytes.
- Authenticated cross-user access to another users private assets is denied.
- Route-level regression tests cover anonymous, owner, and cross-user cases.
- bun run check green.
**Related:** Now, R05 F2 and F4, BUG-gallery-grid-exposes-other-users-private-assets (prior fix, distinct).

**Context:**

Verification-first outcome: the private-asset gating the ticket asks for is ALREADY enforced at both layers the ticket names. Listing: /dynamic/gallery/grid and /dynamic/gallery/search feed ctx.userId/ctx.userRole into loadGalleryGridViewModel, which applies the visibleGalleryAssetFilter visibility branch (public / own / shared, plus G6 private-character inheritance) for every non-admin caller — an anonymous caller folds to an empty actor id and matches public assets only. Bytes: the gallery view only references assets through /api/v1/assets/:id/{thumb,raw}, and every serve route resolves through resolveForServe → canAccessAsset, where private means owner or admin.character only (anonymous → 404). Signed URLs cannot bypass this: minting is authenticated and gated by the same resolveAsset check. Constraint: no new auth machinery; regression tests pin the existing behavior (open-public gallery design per BUG-gallery-search-401s-anonymous-users-while-grid-serves-them).

**Acceptance Criteria:**

- [x] Implementation complete — already enforced; verified, no production change
- [x] Tests passing
- [ ] Documentation updated

## Status Notes

Evidence table (verified at worktree HEAD):

| Layer | Path | Enforcement | File:line |
|---|---|---|---|
| Gallery listing (route) | GET /dynamic/gallery/grid, /dynamic/gallery/search | actor from ctx.userId/ctx.userRole; non-admin query filtered by visibleGalleryAssetFilter (public/own/shared) + G6 private-character inheritance; anonymous folds to "" -> public only | src/routes/views/plugin-dynamic.ts:85-104,117-138; src/routes/views/gallery.ts:69-71,192-217 |
| Gallery view markup | asset cards | reference bytes only via /api/v1/assets/:id/thumb (and /raw in the preview modal) — no static upload path | src/routes/views/gallery-cards.ts:101-108; src/routes/views/view-models/gallery-grid.ts:74 |
| Asset bytes (route) | GET /api/v1/assets/:id/{raw,download,thumb,compressed} | resolveForServe -> canAccessAsset: private = owner or admin.character only; anonymous/outsider -> 404; encrypted branch sits after the access check | packages/assets/src/assets/controller.ts:308-367; packages/assets/src/assets/serve-handlers.ts:72-89,128-162; packages/assets/src/assets/service/read.ts:274-300 |
| Signed URLs | POST /api/v1/assets/:id/signed-url/:action | authenticated-only mint, gated by the same resolveAsset; token authorizes fetching until expiry | packages/assets/src/assets/controller.ts:372-404 |

Outcome: already enforced — regression tests added (src/routes/views/gallery-gating.test.ts: 7 tests pinning anonymous/owner/cross-user listing and anonymous/cross-user/owner bytes). Nuance vs AC wording: denial is 404 not-found at the byte routes (no existence leak), and the anonymous gallery page itself is served with a public-only listing by design (open-public, per BUG-gallery-search-401s-anonymous-users-while-grid-serves-them and TASK-guest-asset-public-reads-open-public-asset-access).

Residual: none found; no production code changed.

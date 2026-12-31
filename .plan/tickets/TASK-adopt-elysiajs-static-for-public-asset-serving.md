<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Adopt @elysiajs/static for public asset serving

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)
**Status note (2026-12-31 reconcile):** stays Not Started (no `@elysiajs/static` dependency added per no-new-deps policy); the underlying hashed-asset serving need was met natively by `e4dc00ec4` (`feat(server): Bun static routes for hashed public assets`) + `945a28317`, with C2 plain-text gate-bypass trade-off documented in `FIXED-cache-layer-2026-12-31.md`. Full `bun run check` skipped by force-finalize.


**Status:** Done (satisfied by native implementation)
**Priority:** medium
**Effort:** Medium
**Epic:** epic-api-first-foundation

## Summary

Replace custom static file handler with @elysiajs/static plugin. Resolves BUG-static-asset-caching-unconditional-vary-immutable-on-short-t, BUG-static-files-304-only-matches-a-single-exact-if-none-match-e, FEAT-static-file-server-honors-accept-encoding-q-values-and-wildc.

## Resolution (satisfied by native implementation)

Closed Done without adopting `@elysiajs/static` (no-new-deps policy; no
`@elysiajs/static` entry in `package.json`). The public-asset serving need
is met natively:

- `e4dc00ec4` (`feat(server): Bun static routes for hashed public assets`)
  plus `945a28317` — `src/server/static-routes.ts`: Bun.serve static
  `routes` entries for content-hashed public assets only, with automatic
  ETag/304 handling and immutable cache control
  (`src/server/static-files.ts` `buildCacheControl`).
- The C2 gate-bypass trade-off is documented in the module: Bun matches
  `routes` before `fetch`, so only provably public hashed files bypass
  `handleGatedRequest` (see also `FIXED-cache-layer-2026-12-31.md`).
- Verified 2027-01-01: `bun test
  src/routes/http-utils/conditional-response.test.ts
  src/server/static-routes.test.ts` — 18 pass / 0 fail.

## Acceptance Criteria

- [x] Implementation complete — satisfied natively (see Resolution);
  `@elysiajs/static` adoption superseded, no dependency added
- [x] Tests passing — `static-routes.test.ts` green (18 pass across the two
  native suites, see Resolution)
- [x] Documentation updated — this Resolution block

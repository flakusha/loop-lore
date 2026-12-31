<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Adopt @elysiajs/etag for HTTP caching

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)
**Status note (2026-12-31 reconcile):** stays Not Started (no `@elysiajs/etag` dependency added per no-new-deps policy); the underlying conditional-read need was met natively by `017937c46` (`feat(http): conditional JSON responses with weak ETag`) plus markdown negotiation. Full `bun run check` skipped by force-finalize.


**Status:** Done (satisfied by native implementation)
**Priority:** low
**Effort:** Medium
**Epic:** epic-api-first-foundation

## Summary

Add @elysiajs/etag plugin for automatic ETag generation and If-None-Match/If-Match handling. Complements @elysiajs/static or standalone for API response caching. Resolves BUG-static-files-304-only-matches-a-single-exact-if-none-match-e.

## Resolution (satisfied by native implementation)

Closed Done without adopting `@elysiajs/etag` (no-new-deps policy; no
`@elysiajs/etag` entry in `package.json`). The conditional-read need is met
natively:

- `017937c46` (`feat(http): conditional JSON responses with weak ETag`) —
  `src/routes/http-utils/conditional-response.ts`: `weakEtag` (weak
  `W/"…"` BLAKE3 validator), `isNotModified` (`If-None-Match` list and `*`
  handling), and `conditionalJsonResponse` (matching request yields a
  bodiless 304, mismatch yields the 200 body).
- Markdown negotiation reuses the same weak-ETag pattern
  (`src/routes/http-utils/markdown-negotiation.ts`).
- Verified 2027-01-01: `bun test
  src/routes/http-utils/conditional-response.test.ts
  src/server/static-routes.test.ts` — 18 pass / 0 fail.

## Acceptance Criteria

- [x] Implementation complete — satisfied natively (see Resolution);
  `@elysiajs/etag` adoption superseded, no dependency added
- [x] Tests passing — `conditional-response.test.ts` green (18 pass across
  the two native suites, see Resolution)
- [x] Documentation updated — this Resolution block

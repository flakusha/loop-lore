<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Adopt @elysiajs/static for public asset serving

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)
**Status note (2026-12-31 reconcile):** stays Not Started (no `@elysiajs/static` dependency added per no-new-deps policy); the underlying hashed-asset serving need was met natively by `e4dc00ec4` (`feat(server): Bun static routes for hashed public assets`) + `945a28317`, with C2 plain-text gate-bypass trade-off documented in `FIXED-cache-layer-2026-12-31.md`. Full `bun run check` skipped by force-finalize.


**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-api-first-foundation

## Summary

Replace custom static file handler with @elysiajs/static plugin. Resolves BUG-static-asset-caching-unconditional-vary-immutable-on-short-t, BUG-static-files-304-only-matches-a-single-exact-if-none-match-e, FEAT-static-file-server-honors-accept-encoding-q-values-and-wildc.

## Acceptance Criteria

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

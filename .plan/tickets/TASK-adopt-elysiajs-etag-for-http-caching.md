<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Adopt @elysiajs/etag for HTTP caching

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)
**Status note (2026-12-31 reconcile):** stays Not Started (no `@elysiajs/etag` dependency added per no-new-deps policy); the underlying conditional-read need was met natively by `017937c46` (`feat(http): conditional JSON responses with weak ETag`) plus markdown negotiation. Full `bun run check` skipped by force-finalize.


**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Epic:** epic-api-first-foundation

## Summary

Add @elysiajs/etag plugin for automatic ETag generation and If-None-Match/If-Match handling. Complements @elysiajs/static or standalone for API response caching. Resolves BUG-static-files-304-only-matches-a-single-exact-if-none-match-e.

## Acceptance Criteria

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

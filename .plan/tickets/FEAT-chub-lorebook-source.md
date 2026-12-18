<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# FEAT: Chub lorebook source

**Status:** Done
**Priority:** low
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Chub lorebooks (research §7 phase 2): search with `namespace=lorebooks`, download via `/api/lorebooks/<creator>/<slug>?full=true` (strip `lorebooks/` prefix; two-segment path validation), import through existing `importLorebook` (`src/routes/import/lorebook.ts`) — no actor row.

**Acceptance Criteria:**

- [ ] Lorebook browse in search page or dedicated tab; import creates lore entries only
- [ ] Path traversal segments (`.`, `..`, extra slashes) rejected 400
- [ ] Fixture tests for search normalisation + lorebook import

**Context:** See research doc character-hosting-platforms-download-integration-plan-2026-12-17 in .tmp/research.

## Resolution

Shipped on branch `char-sources-1217`: 6182f27dd. Size-gate splits + gate fixes in 0f06bcd3a/f5c0121ad.

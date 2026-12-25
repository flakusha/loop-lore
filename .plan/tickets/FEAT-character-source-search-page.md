<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# FEAT: character source search page

**Status:** Done
**Priority:** medium
**Effort:** Large
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Complementary "Find characters" search page (research §6): provider selector, search/tags/NSFW/sort filters, paginated grid (pageSize ≤48), Import per result firing the existing `character:imported` event, already-imported badge, rate-limit countdown from `retryAfterMs`. Routes: `GET /api/v1/character-sources`, `GET /api/v1/character-sources/:provider/search`, `POST /api/v1/actors/import-remote` (`import.own`), TypeBox schemas in `src/validation/schemas/`.

**Acceptance Criteria:**

- [ ] Routes delegate to adapters + import bytes-seam; duplicate `(host, fullPath)` → 409 with existing actor id
- [ ] NSFW gate mirrors `src/routes/characters/list.ts`; results for gated users exclude NSFW-rated
- [ ] UI: new page/tab beside Characters, i18n keys ×10 locales, loading + rate-limited states visible
- [ ] Route tests with stubbed adapter/fetch; targeted suites pass

**Context:** See research doc character-hosting-platforms-download-integration-plan-2026-12-17 in .tmp/research.

## Resolution

Shipped on branch `char-sources-1217`: 696d7dafb (P0 search page + remote import); P1/P2 kinds landed in 0b6ac89d8/6182f27dd. Size-gate splits + gate fixes in 0f06bcd3a/f5c0121ad.

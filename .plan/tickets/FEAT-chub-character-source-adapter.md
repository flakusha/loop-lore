<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# FEAT: Chub character source adapter

**Status:** Done
**Priority:** high
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Chub adapter (research §2/§7): search `GET https://api.chub.ai/search` + download `https://avatars.charhub.io/avatars/<fullPath>/chara_card_v2.png`, behind the rate limiter (TASK-character-source-rate-limiter) and `safeFetch` with pinned hosts `api.chub.ai`, `avatars.charhub.io`.

**Acceptance Criteria:**

- [ ] `src/characters/sources/chub.ts` implements the `CharacterSource` contract (search normalised to `SourceCharacter[]` + total count; download returns card `Buffer`, streaming cap 16 MB PNG/JSON)
- [ ] Optional configured API key (`samwise` header) server-side only; anonymous-first, 401/403-with-hint → `needs_key` health, never session scraping
- [ ] Recorded-fixture tests (stubbed fetch): search normalisation, download magic-byte validation, 429/backoff delegation to limiter, blocked-health mapping
- [ ] No live network in tests; manual live smoke behind env flag only

**Context:** See research doc character-hosting-platforms-download-integration-plan-2026-12-17 in .tmp/research.

## Resolution

Shipped on branch `char-sources-1217`: 696d7dafb. Size-gate splits + gate fixes in 0f06bcd3a/f5c0121ad.

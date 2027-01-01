<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: character source rate limiter

**Status:** Done
**Priority:** high
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Provider rate limiter for remote character sources (research: `.tmp/research/character-hosting-platforms-download-integration-plan-2026-12-17.md` §6). Token bucket + jittered min interval + TTL search cache + Retry-After/backoff + circuit-breaker, per provider. Blocks all character-source adapters.

**Acceptance Criteria:**

- [ ] `src/characters/sources/rate-limiter.ts`: ≤6 search req/min sustained (burst 2), 1 in-flight per provider, ≥1.5s jittered interval, queue-not-drop semantics
- [ ] 429/503 → honour `Retry-After` (cap 300s) else exp. backoff 2/4/8/16s, max 3 retries, then circuit-break 5 min; 403/challenge → blocked 15 min, no retry loop
- [ ] Search-page TTL cache 5 min keyed provider+query+filters+page; fake-clock unit tests cover budget, backoff, circuit-break, cache hit avoids upstream call
- [ ] `ponytail:` comment naming in-memory counter ceiling + shared-counter upgrade path for multi-instance
- [ ] Targeted tests pass; no live network in tests

**Context:** See research doc character-hosting-platforms-download-integration-plan-2026-12-17 in .tmp/research.

## Resolution

Shipped on branch `char-sources-1217`: 696d7dafb. Size-gate splits + gate fixes in 0f06bcd3a/f5c0121ad.

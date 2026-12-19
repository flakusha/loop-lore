<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# FEAT: More character hosts where a public download API exists

**Status:** Done
**Priority:** low
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

P3 long tail (research §8, §3 census): audit AICharacterCards, CharaVault, RisuRealm for a public programmatic card search/download surface (documented API or stable direct file download — no scraping, no stored third-party session cookies, no CAPTCHA/Cloudflare bypass). Per verified host add a CharacterSource adapter (src/characters/sources/types.ts) following the Chub pattern (limiter + safeFetch, recorded fixtures, stubbed fetch, ≤2MB caps), registered via the P3 registry; per unverified host record evidence and mark URL-import-only. AC: per-host evidence note in .tmp/research; adapter + fixture tests per verified host (search normalisation, download, traversal/malformed rejection), zero live calls in tests; no-go hosts documented not scraped. Context: research doc §3/§8; Chub P0 is reference adapter; generic URL import P1 covers feed-less hosts.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

## Resolution

Shipped on branch `char-sources-1217`: 5db0c4f61 (CharaVault adapter); further hosts register via the plugin registry. Size-gate splits + gate fixes in 0f06bcd3a/f5c0121ad.

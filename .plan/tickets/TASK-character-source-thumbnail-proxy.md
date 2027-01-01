<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: character source thumbnail proxy

**Status:** Done
**Priority:** low
**Effort:** Small
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Avatar thumbnail proxy for remote search results (research §7): fetch avatar from pinned provider CDN only via `safeFetch`, magic-byte validate PNG/WebP/JPEG, ≤2 MB cap, long cache headers, degrade to initials tile on failure. Never hotlink host URLs in `<img src>`.

**Acceptance Criteria:**

- [ ] Proxy route serves validated images with `Cache-Control: public, max-age=86400`
- [ ] Non-image/oversize/wrong-host payloads → 404/415, never proxied through
- [ ] Search page uses proxy URLs; stubbed-fetch tests pass

**Context:** See research doc character-hosting-platforms-download-integration-plan-2026-12-17 in .tmp/research.

## Resolution

Shipped on branch `char-sources-1217`: 91c6777b4. Size-gate splits + gate fixes in 0f06bcd3a/f5c0121ad.

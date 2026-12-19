<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# FEAT: import character by URL

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Paste-a-URL import (research §3 shape 2, P1): user pastes a card URL (AICharacterCards, CharaVault, GitHub raw, HF resolve, direct PNG/JSON) into the import modal; server fetches via `safeFetch` (https-only, private-host guard per `src/chat/service/link-previews.ts`, per-hop redirect revalidation, streaming caps) and feeds the import bytes-seam. Generic HF/GitHub-raw source rides on the same path.

**Acceptance Criteria:**

- [ ] Import modal gains "Paste a card URL" field posting to `POST /actors/import-url` with `{url}` (sibling of `import-remote`, same gate/seam)
- [ ] SSRF tests: private/loopback host refused, redirect-to-private refused, oversize stream aborted, content-type lie rejected by magic bytes
- [ ] `import.own` gate identical to file import

**Context:** See research doc character-hosting-platforms-download-integration-plan-2026-12-17 in .tmp/research.

## Resolution

Shipped on branch `char-sources-1217`: 0b6ac89d8. Size-gate splits + gate fixes in 0f06bcd3a/f5c0121ad.

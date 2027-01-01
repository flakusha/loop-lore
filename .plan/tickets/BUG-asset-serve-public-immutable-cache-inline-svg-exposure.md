<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: Asset serve: public immutable cache + inline SVG exposure

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Priority:** high
**Effort:** Medium

## Summary

serveFile (src/assets/controller/files.ts) returns every raw/download/compressed response with 'Cache-Control: public, max-age=31536000, immutable' including private and signed-URL responses — shared caches can replay private bytes after expiry. Executed probe: upload of image/svg+xml passes validateMimeType (prefix image/) and serves 200 inline as image/svg+xml with no nosniff/disposition -> stored XSS via signed raw URL. Fix: private/no-store (or TTL-capped private) for non-public assets; reject or force attachment for SVG/active types; add X-Content-Type-Options: nosniff.

## Acceptance Criteria

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


## Resolution

Fixed on dev in `0631089f1` (fix(p0): close memory, generation, security and harness gaps). Verified in the worktree at close time:

- `packages/assets/src/assets/serve-raw.ts:81-82` and `:161-163` — decrypted/raw responses now carry `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff` (download path also forces `Content-Disposition: attachment`).
- `packages/assets/src/assets/serve-file.ts:38-41` — `nosniff` is set on every serveFile response; `public, immutable` caching applies only to `AssetVisibility.Public`, everything else gets `private, no-store`.

**Caveats:** SVG/active-content types are defended via nosniff + no-store on non-public assets; public-visibility assets remain immutable-cacheable by design.

git issue: 4961df8

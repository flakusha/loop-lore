<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: assets serve: serveFile omits X-Content-Type-Options: nosniff, enabling MIME-sniff attacks

**Status:** Done
**Status Note:** commit adds nosniff centrally in serveFile; encrypted branch keeps its own explicit header
**Priority:** high
**Effort:** Medium
**Summary:** (see ## Summary)
**Context:** (see ## Observed / ## Evidence)
**Acceptance Criteria:** (see ## Acceptance Criteria)

## Summary

## Observed

serveFile (assets/serve-file.ts:20-35) sets Content-Type and Cache-Control but does NOT set X-Content-Type-Options: nosniff. Callers handleServeRaw encrypted branch (line 208-213) explicitly adds nosniff for the decrypted path, but the public-raw fallback at line 220 (handleServeRaw) and the compressed-variant fallback at line 268 (handleServeCompressed) go through serveFile without nosniff. An attacker who can point a victim's browser at an asset URL (via stored XSS, link, etc.) can serve SVG-as-script or other MIME-sniff vectors when the asset mime_type is image/svg+xml.

## Expected

All asset-serving responses must include X-Content-Type-Options: nosniff. The simplest fix is to set it once inside serveFile so all callers inherit it.

## Evidence

- src/assets/serve-file.ts:20-35 — Response headers contain Content-Type + Cache-Control only.
- src/assets/serve-handlers.ts:207-213 — encrypted branch sets nosniff explicitly (correct).
- src/assets/serve-handlers.ts:220 — non-encrypted raw fallback calls serveFile WITHOUT nosniff.
- src/assets/serve-handlers.ts:268 — compressed-variant fallback calls serveFile WITHOUT nosniff.
- reproduction: upload an SVG asset. Request /assets/:id/raw without chatId or with public visibility. Response lacks X-Content-Type-Options: nosniff. Browsers may MIME-sniff the SVG body and execute embedded scripts.

## Severity

high

## Fix direction

Add `'X-Content-Type-Options': 'nosniff'` to the headers object in serveFile (src/assets/serve-file.ts:30-34). Remove the explicit nosniff from the encrypted branch in handleServeRaw since serveFile will now provide it centrally.


## Resolution

Fixed on dev in `0631089f1` (fix(p0): close memory, generation, security and harness gaps). Verified in the worktree at close time: `packages/assets/src/assets/serve-file.ts:38` sets `X-Content-Type-Options: nosniff` centrally on every serveFile response (caller extras cannot override it, see comment at :34), so the raw fallback and compressed-variant fallback inherit it; `packages/assets/src/assets/serve-raw.ts:82,163` sets nosniff explicitly on the decrypted/download paths.

**Caveats:** documentation updates were deemed out of scope for this fix.

## Acceptance Criteria

- [x] Implementation complete
- [x] Tests passing
- [ ] Documentation updated

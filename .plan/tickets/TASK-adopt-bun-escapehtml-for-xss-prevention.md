<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Adopt Bun.escapeHTML for XSS prevention

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Not Started
**Status Note (2026-11-29, frontend-alpine slice):** Browser half, `src/frontend/alpine/**` subtree done. Canonical frontend helper = the EXISTING `src/frontend/html-escape.ts`; its table differed from `Bun.escapeHTML` in one char (apostrophe `&#39;` vs `&#x27;`) and was fixed to Bun-exact — a deliberate behaviour change in emitted attribute bytes (same decoded value), with the fallout handled: `alpine/chat-utils/render.test.ts` + `pages/shared.test.ts` pins updated, `pages/characters-journal-keyphrases.test.ts` unescape helper decodes both spellings. Equivalence pinned by new `src/frontend/html-escape.test.ts` (13 fixtures + 500 random strings vs `Bun.escapeHTML`; helper itself is Bun-free browser code). Context-specific variants kept with why-comments: `alpine/chat/music-embed.ts` escText (text-child, null-coalescing) + escAttr (double-quoted attr, allowlisted-URL inputs), `alpine/world-map.ts` escapeSvgText (SVG text), `alpine/admin-knowledge-graph.ts` escapeXml (SVG). No hand-rolled plain copies existed inside alpine/**. REMAINING frontend subtrees (outside alpine, escaper files with counts): top-level `src/frontend/asset-preview.ts` + `src/frontend/asset-preview-tags.ts` (2 local 5-char `&#39;` copies), `src/frontend/battle/commands.ts` (1 local copy), `src/frontend/pages/shared.ts:31` (re-export of the canonical — no-re-export violation, consumers should import `../html-escape` directly); canonical-importing consumers already fine: `effects/overlays.ts`, `vn/scene-renderer/render.ts`. Evidence: `.tmp/intercom/FIXED-nc-escapehtml-frontend-alpine-2026-11-29.md`.
**Priority:** high
**Effort:** Medium
**Epic:** epic-platform-api-adoption

## Summary

Centralize HTML escaping on Bun.escapeHTML. Resolves 4 stored-XSS tickets. Defense-in-depth with CSP.

## Acceptance Criteria

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

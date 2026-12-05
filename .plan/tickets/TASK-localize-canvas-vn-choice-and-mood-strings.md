<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Localize canvas, VN choice and mood strings

**Status:** Not Started
**Priority:** medium
**Effort:** Medium

**Summary:**

User-visible strings are hardcoded in `src/components/chat/game-canvas.html:40,55,61` ("Refresh", kind/coords, "Moved/Added/Removed"), `src/frontend/alpine/game-canvas/draw.ts:63-70` ("No scene state yet"), `src/frontend/vn/choice-cards.ts:63` ("Untitled choice"), `src/frontend/vn/choice-cards-select.ts:209,219,234` and `src/components/chat/mood-panel.html:95,97,104-105,119`. `t()` is available in templates and importable in VN TS; the `gameCanvas.*`/`mood.*` keys are missing from the 10 locale catalogs. Route every listed string through `t()` and add keys to all catalogs.

**Context:**

`BUG-html-lang-hardcoded-no-dir-handling-for-i18n.md` and `FEAT-expose-full-vn-settings-from-spec.md` are generic; no ticket names canvas or mood-panel keys. The unused `status.generatingEmotionAvatars` key at `src/public/locales/en.json:2289` can inform naming; `mood` currently has only `adjustHappiness` (`:1858-1860`).

**Acceptance Criteria:**

- [ ] Every listed canvas, VN choice and mood-panel string renders through `t()`.
- [ ] New keys exist in all 10 locale catalogs (`ar,de,en,es,fr,ja,ko,pt,ru,zh`).
- [ ] Placeholder label is passed into `drawPlaceholder` from a translated string.
- [ ] `bun run i18n:keys` stays green (verification belongs to the implementing lane).

**Epic:** .plan/epics/epic-i18n.md
**Related:** .plan/tickets/TASK-bind-chat-canvas-to-world-map-zones.md, .plan/tickets/TASK-in-chat-inventory-panel-reusing-inventoryfactory.md, .plan/tickets/FEAT-expose-full-vn-settings-from-spec.md
**Caveats:** i18n coverage, partial failure. Keep key names stable across locales; do not translate internal kind identifiers that are used as map keys.
**Evidence:** src/components/chat/game-canvas.html:40,55,61; src/frontend/alpine/game-canvas/draw.ts:63-70; src/frontend/vn/choice-cards.ts:63; src/frontend/vn/choice-cards-select.ts:209,219,234; src/components/chat/mood-panel.html:95-119; .tmp/research/inchat-canvas-extra-gaps-frontend-2026-12-05.md §5.

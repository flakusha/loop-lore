<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Keyboard and screen-reader canvas tokens

**Status:** Not Started
**Priority:** high
**Effort:** Medium

**Summary:**

`<canvas>` in `src/components/chat/game-canvas.html:45-50` is click-only: no `tabindex`, `role`, `aria-label` or fallback text; selection detail (`:53-56`) has no live region; token names are painted into the bitmap only (`src/frontend/alpine/game-canvas/draw.ts:131-152`), and `onCanvasClick` (`src/frontend/alpine/game-canvas/index.ts:133-160`) is the sole selection entry. Add focus/ARIA, a keyboard selection path reusing one `selectAt(x,y)` seam, and a polite live region for selection and diff text.

**Context:**

`TASK-screen-reader-support.md` and `TASK-task-web-aa-axe-ratchet.md` are generic audits with no canvas/token selectors; `docs/spec/game-canvas.md` has no a11y section. Refresh button must meet the 44 px touch target; global `:focus-visible` already exists (`src/public/css/app.css:2782`).

**Acceptance Criteria:**

- [ ] Canvas is focusable with an accessible name and role, plus keyboard-operable Refresh.
- [ ] Arrow keys cycle tokens and Enter/Space selects the current token.
- [ ] Selection and diff analysis are announced through an `aria-live="polite"` region.
- [ ] Refresh meets the 44 px touch target; targeted a11y checks pass.

**Epic:** .plan/epics/epic-accessibility-input.md
**Related:** .plan/tickets/TASK-screen-reader-support.md, .plan/tickets/TASK-task-web-aa-axe-ratchet.md, .plan/tickets/TASK-bind-chat-canvas-to-world-map-zones.md
**Caveats:** accessibility, interaction parity, stale state. Do not duplicate hit-test math between pointer and keyboard handlers; both must route through the same function.
**Evidence:** src/components/chat/game-canvas.html:45-63; src/frontend/alpine/game-canvas/index.ts:133-160; src/frontend/alpine/game-canvas/draw.ts:131-152; src/public/css/app.css:2782; .tmp/research/inchat-canvas-extra-gaps-frontend-2026-12-05.md §3.

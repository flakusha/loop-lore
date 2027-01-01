<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Hi-DPI resize breaks canvas hit-testing

**Status:** Done
**Priority:** medium
**Effort:** Medium

**Summary:**

The canvas is CSS-scaled (`src/components/chat/game-canvas.html:19-25`) but its backing store is fixed at `cols*cell`/`rows*cell` (`src/frontend/alpine/game-canvas/draw.ts:93-96`), while clicks are computed in CSS pixels (`src/frontend/alpine/game-canvas/index.ts:138-151,167-170`). No `devicePixelRatio` or `ResizeObserver` path exists in the component. Size the backing store to CSS size × dpr, apply `ctx.setTransform(dpr,0,0,dpr,0,0)`, and observe resize so redraw and hit-test stay aligned.

**Context:**

`TASK-device-tier-detector-for-3d-progressive-enhancement-gate.md` is a WebGL tier gate, not 2D backing-store scaling; the batch-1 zone-binding ticket assumes the existing draw math. Visual blur and mis-hit at dpr>1 are [UNVERIFIED] (no browser trace in the scout).

## Resolution

Already fixed on dev by `92c24651e` (`fix(frontend): align canvas backing store and hit-testing for hi-dpi`). Verified 2027-01-01 against dev `4d1fae759`:

- `src/frontend/alpine/game-canvas/draw.ts:74-100` — `sizeBackingStore` sizes canvas to `cssSize × dpr` and sets `setTransform(canvas.width / cssWidth, ...)`; grid stays 1 CSS px.
- `src/frontend/alpine/game-canvas/index.ts:174-213,555` — `currentDpr()` and `ResizeObserver` redraw on resize and disconnect on destroy.
- `src/frontend/alpine/game-canvas/canvas-dpi.test.ts:185,207,222,235,252` — dpr 1/2 backing store, lineWidth, labels, half-cell click hit-test, CSS-scaled hit, resize/observer release.
- Targeted: `canvas-dpi.test.ts` + `click.test.ts` green (181 pass across 9 files).

No code change required.

**Acceptance Criteria:**

- [x] At dpr=2, labels are sharp and grid lines remain 1 CSS px wide.
- [x] After a viewport resize, the canvas redraws with the new CSS size.
- [x] A click within half a cell of a token selects that token at both dpr 1 and dpr 2.
- [x] Targeted canvas draw/hit-test tests pass.

**Epic:** epic-game-frontend-scenes.md
**Related:** .plan/tickets/TASK-bind-chat-canvas-to-world-map-zones.md, .plan/tickets/TASK-wire-game-canvas-clicks-to-travel-and-vn-select-endpoints.md
**Caveats:** interaction accuracy, stale state, lifecycle. Stop `drawScene` from overwriting `canvas.width/height` unconditionally or pass dpr into it; disconnect the observer on destroy (see canvas lifecycle ticket).
**Evidence:** src/components/chat/game-canvas.html:19-25,45-50; src/frontend/alpine/game-canvas/index.ts:138-170; src/frontend/alpine/game-canvas/draw.ts:93-96; .tmp/research/inchat-canvas-extra-gaps-frontend-2026-12-05.md §2.

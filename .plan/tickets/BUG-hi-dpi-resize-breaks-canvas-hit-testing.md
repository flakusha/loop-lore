<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Hi-DPI resize breaks canvas hit-testing

**Status:** Not Started
**Priority:** medium
**Effort:** Medium

**Summary:**

The canvas is CSS-scaled (`src/components/chat/game-canvas.html:19-25`) but its backing store is fixed at `cols*cell`/`rows*cell` (`src/frontend/alpine/game-canvas/draw.ts:93-96`), while clicks are computed in CSS pixels (`src/frontend/alpine/game-canvas/index.ts:138-151,167-170`). No `devicePixelRatio` or `ResizeObserver` path exists in the component. Size the backing store to CSS size × dpr, apply `ctx.setTransform(dpr,0,0,dpr,0,0)`, and observe resize so redraw and hit-test stay aligned.

**Context:**

`TASK-device-tier-detector-for-3d-progressive-enhancement-gate.md` is a WebGL tier gate, not 2D backing-store scaling; the batch-1 zone-binding ticket assumes the existing draw math. Visual blur and mis-hit at dpr>1 are [UNVERIFIED] (no browser trace in the scout).

**Acceptance Criteria:**

- [ ] At dpr=2, labels are sharp and grid lines remain 1 CSS px wide.
- [ ] After a viewport resize, the canvas redraws with the new CSS size.
- [ ] A click within half a cell of a token selects that token at both dpr 1 and dpr 2.
- [ ] Targeted canvas draw/hit-test tests pass.

**Epic:** .plan/epics/epic-game-frontend-scenes.md
**Related:** .plan/tickets/TASK-bind-chat-canvas-to-world-map-zones.md, .plan/tickets/TASK-wire-game-canvas-clicks-to-travel-and-vn-select-endpoints.md
**Caveats:** interaction accuracy, stale state, lifecycle. Stop `drawScene` from overwriting `canvas.width/height` unconditionally or pass dpr into it; disconnect the observer on destroy (see canvas lifecycle ticket).
**Evidence:** src/components/chat/game-canvas.html:19-25,45-50; src/frontend/alpine/game-canvas/index.ts:138-170; src/frontend/alpine/game-canvas/draw.ts:93-96; .tmp/research/inchat-canvas-extra-gaps-frontend-2026-12-05.md §2.

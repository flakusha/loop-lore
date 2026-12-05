<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Game canvas leaks poll after htmx swap

**Status:** Not Started
**Priority:** high
**Effort:** Medium

**Summary:**

`gameCanvas().init()` installs a `visibilitychange` listener and a 15 s interval (`src/frontend/alpine/game-canvas/index.ts:59-89`); `destroy()` clears both but has no call site. htmx swaps replace the chat view (`src/views/chat.html:4`) and only log at `htmx:before:swap` / call `Alpine.initTree` at `htmx:after:init` (`src/frontend/alpine/htmx.ts:63-96`) without `Alpine.destroy`; the chat-scope teardown (`src/frontend/alpine/chat/lifecycle.ts:157-165`) covers VN, not the canvas. Leaked instances also use a global `document.querySelector` (`index.ts:177-179`), so an old component can fetch/draw into the new chat's canvas. Destroy departing canvas roots and capture `this.$el` in `init()`.

**Context:**

Batch-1 `TASK-bind-chat-canvas-to-world-map-zones.md` owns zone overlay binding; the graph-renderer refactor and click-wiring tickets own rendering/actions, not teardown. `this.$el` is an established repo pattern (`src/frontend/alpine/chat-panels.ts:144`). Runtime leak is [UNVERIFIED] (static source inference).

**Acceptance Criteria:**

- [ ] After an htmx swap removes the canvas, exactly one visibility listener and one interval remain.
- [ ] A removed component performs no fetch and no draw.
- [ ] Switching chats renders only the new chat's game state in the new canvas.
- [ ] Targeted Alpine/htmx tests pass.

**Epic:** .plan/epics/epic-2d-sprite-world.md
**Related:** .plan/tickets/TASK-wire-game-canvas-clicks-to-travel-and-vn-select-endpoints.md, .plan/tickets/TASK-bind-chat-canvas-to-world-map-zones.md, .plan/tickets/FEAT-generic-2d-graph-canvas-renderer-reusing-game-canvas.md
**Caveats:** lifecycle, stale state, parallelism, partial failure. Do not destroy unrelated Alpine components; scope teardown to departing canvas roots only.
**Evidence:** src/frontend/alpine/game-canvas/index.ts:59-89,177-179; src/frontend/alpine/htmx.ts:63-96; src/frontend/alpine/chat/lifecycle.ts:157-165; src/views/chat.html:4; src/components/chat/game-canvas.html:14; .tmp/research/inchat-canvas-extra-gaps-frontend-2026-12-05.md §1.

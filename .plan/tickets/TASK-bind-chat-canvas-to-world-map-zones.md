<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Bind chat canvas to world map zones

**Status:** Not Started
**Priority:** high
**Effort:** Medium

**Summary:**

The in-chat canvas draws only the LLM's grid snapshot: `src/frontend/alpine/game-canvas/index.ts:94-127` polls game-state, `src/frontend/alpine/game-canvas/draw.ts:84-159` draws grid/tokens, and the component has no world, map, zone or location reference. The world page has a read-only SVG zone view (`src/frontend/alpine/world-map.ts:99-171`). Render `listZones` rectangles (`src/worlds/maps.ts:151-187`) as a layer in `drawScene`, expose the existing `resolveZoneAtPoint` hit-test on canvas clicks, and keep token selection intact. No new tables and no second canvas.

**Context:**

This is the cheapest visible bridge between the shipped game-state canvas and the shipped map/zone API. It is distinct from `FEAT-2d-world-view-only-canvas-map`, which needs actor snapshots and a separate world canvas. Actor sprites/walk frames stay out of scope.

**Acceptance Criteria:**

- [ ] A chat with a world map shows zone rectangles behind tokens; absence of a map keeps today's grid rendering.
- [ ] Canvas click on a zone resolves a zone id through the existing `zone-at` contract; token clicks still select a token.
- [ ] Zone data is fetched through the existing map/zones routes with chat-scoped authorization; no new endpoint.
- [ ] Targeted canvas tests and typecheck:frontend pass.

**Epic:** .plan/epics/epic-2d-sprite-world.md
**Related:** .plan/tickets/TASK-wire-game-canvas-clicks-to-travel-and-vn-select-endpoints.md, .plan/tickets/FEAT-2d-world-view-only-canvas-map-custom-canvas-zones-sprites-at.md, .plan/tickets/TASK-2d-world-review-zone-rect-editor-for-map-zones-authoring.md
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability. Poll failures must leave the last good zone layer, not blank the canvas; zone ids must never be used to bypass travel authorization.
**Evidence:** src/frontend/alpine/game-canvas/index.ts:94-160; src/frontend/alpine/game-canvas/draw.ts:84-159; src/frontend/alpine/world-map.ts:99-171; src/worlds/maps.ts:151-187; .tmp/research/inchat-canvas-worldgen-nav-2026-12-05.md §2, §5.4.

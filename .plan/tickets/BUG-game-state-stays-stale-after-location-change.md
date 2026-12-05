<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Game state stays stale after location change

**Status:** Not Started
**Priority:** medium
**Effort:** Medium

**Summary:**

`game_states` is keyed by chat only (`src/db/migrations/006_crafting_rpg.ts:452-459`; latest-row lookup `src/game-state/service.ts:118-127`), and no code deletes or resets it when the chat location changes. `PUT /chats/:id/location` records an audit row (`src/routes/chats/extras.ts:72,121` → `src/chat/service/location-events.ts:33-53`) but the prompt section (`src/assistant/prompt/sections/game-state.ts:64-70`) and the canvas poll (`src/frontend/alpine/game-canvas/index.ts:17,59-74`) still serve the old grid. Add a nullable `location_id` to `game_states` and have latest-row queries ignore rows whose location differs from the chat's current one.

**Context:**

`TASK-battle-to-world-writeback-on-endbattle-location-plus-loot.md` owns battle return legs, not game-state invalidation; the 2026-12-05 inventory/worldgen docs trace VN → location write-back but never address the already-persisted snapshot. Historical rows must stay readable.

**Acceptance Criteria:**

- [ ] After `PUT /chats/:id/location` and VN choice write-back, neither `GET /game-state` nor the prompt section serves the previous location's grid.
- [ ] The canvas shows its placeholder until a new game-state block arrives for the new location.
- [ ] Historical snapshots for the chat remain queryable.
- [ ] A migration and targeted service/route tests cover the location-scoped lookup.

**Epic:** .plan/epics/epic-worlds-extension.md
**Related:** .plan/tickets/TASK-battle-to-world-writeback-on-endbattle-location-plus-loot.md, .plan/tickets/FEAT-game-state-extraction-and-analysis-pipeline.md, .plan/tickets/TASK-bind-chat-canvas-to-world-map-zones.md
**Caveats:** stale state, migration backfill, partial failure, concurrency with in-flight polls. Do not delete history; filter the "latest" query instead.
**Evidence:** src/db/migrations/006_crafting_rpg.ts:452-459; src/game-state/service.ts:118-127; src/routes/chats/extras.ts:72,121; src/chat/service/location-events.ts:33-53; src/assistant/prompt/sections/game-state.ts:64-70; src/frontend/alpine/game-canvas/index.ts:17,59-74; .tmp/research/inchat-canvas-extra-gaps-backend-2026-12-05.md §4.

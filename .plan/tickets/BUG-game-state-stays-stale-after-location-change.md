<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Game state stays stale after location change

**Status:** Done
**Priority:** medium
**Effort:** Medium

**Summary:**

`game_states` is keyed by chat only (`src/db/migrations/006_crafting_rpg.ts:452-459`; latest-row lookup `src/game-state/service.ts:118-127`), and no code deletes or resets it when the chat location changes. `PUT /chats/:id/location` records an audit row (`src/routes/chats/extras.ts:72,121` → `src/chat/service/location-events.ts:33-53`) but the prompt section (`src/assistant/prompt/sections/game-state.ts:64-70`) and the canvas poll (`src/frontend/alpine/game-canvas/index.ts:17,59-74`) still serve the old grid. Add a nullable `location_id` to `game_states` and have latest-row queries ignore rows whose location differs from the chat's current one.

**Context:**

`TASK-battle-to-world-writeback-on-endbattle-location-plus-loot.md` owns battle return legs, not game-state invalidation; the 2026-12-05 inventory/worldgen docs trace VN → location write-back but never address the already-persisted snapshot. Historical rows must stay readable.

## Resolution

Already fixed on dev by `4a4b93653` (`fix(game-state): ignore stale snapshots after location change`). Verified 2027-01-01 against dev `4d1fae759`:

- `src/db/migrations/030_game_states_location_id.ts:18,21` + `src/db/migrations/registry.ts:34,112` — nullable `game_states.location_id` and `idx_game_states_chat_location`; history stays readable.
- `src/game-state/service.ts:45-63,120,155-191` — snapshots store `locationId`; `getLatestGameState` filters by `location_id` when scoped.
- `src/routes/game-state.test.ts:168-227` — old-location grid returns 404 after move, history retained, new-location row served, legacy NULL row ignored.
- `src/game-state/service.test.ts:338-380` — location-scoped latest/history and legacy NULL tests.
- `src/assistant/prompt/sections/game-state.ts:89` uses `current_location_id`; `src/frontend/alpine/game-canvas/index.ts:318` placeholder until new scene.
- Targeted: `service.test.ts` + `routes/game-state.test.ts` green (181 pass across 9 files).

No code change required.

**Acceptance Criteria:**

- [x] After `PUT /chats/:id/location` and VN choice write-back, neither `GET /game-state` nor the prompt section serves the previous location's grid.
- [x] The canvas shows its placeholder until a new game-state block arrives for the new location.
- [x] Historical snapshots for the chat remain queryable.
- [x] A migration and targeted service/route tests cover the location-scoped lookup.

**Epic:** epic-worlds-extension.md
**Related:** .plan/tickets/TASK-battle-to-world-writeback-on-endbattle-location-plus-loot.md, .plan/tickets/FEAT-game-state-extraction-and-analysis-pipeline.md, .plan/tickets/TASK-bind-chat-canvas-to-world-map-zones.md
**Caveats:** stale state, migration backfill, partial failure, concurrency with in-flight polls. Do not delete history; filter the "latest" query instead.
**Evidence:** src/db/migrations/006_crafting_rpg.ts:452-459; src/game-state/service.ts:118-127; src/routes/chats/extras.ts:72,121; src/chat/service/location-events.ts:33-53; src/assistant/prompt/sections/game-state.ts:64-70; src/frontend/alpine/game-canvas/index.ts:17,59-74; .tmp/research/inchat-canvas-extra-gaps-backend-2026-12-05.md §4.

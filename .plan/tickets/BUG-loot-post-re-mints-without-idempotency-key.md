<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Loot POST re-mints without idempotency key

**Status:** Not Started
**Priority:** medium
**Effort:** Medium

**Summary:**

`POST .../equipment/loot` calls `generateLoot` and mints a fresh row per drop on every request (`src/routes/battle/equipment.ts:176-254`; random rolls at `src/rpg/loot/generation.ts:22-50,66-70`). The body carries `lootTable, monsterLevel, worldId, actorId, locationId` but no roll/request id, and there is no dedupe check. Accept an optional `rollId`, emit through `emitWorldEvent` with `dedupeKey = loot:${worldId}:${rollId}` (`src/rpg/world-discovery/events.ts:39-67`), and skip the mint loop when the event already existed.

**Context:**

`TASK-battle-to-world-writeback-on-endbattle-location-plus-loot.md` requires idempotence for the endBattle auto-loot path, not this standalone POST; `TASK-persist-loot-drops.md` documents the mint path. Reuse the existing world-event storage instead of adding a table. The anonymous non-persistence branch (`equipment.ts:197-199`) must not change.

**Acceptance Criteria:**

- [ ] Two POSTs with the same `rollId`, world and destination mint one set of `world_item_ids`.
- [ ] A replay returns the original ids with no new `world_items` rows.
- [ ] Anonymous/no-destination requests keep today's non-persistence behavior.
- [ ] Targeted equipment-route tests cover first call, replay and anonymous branch.

**Epic:** .plan/epics/epic-battle-action-systems.md
**Related:** .plan/tickets/TASK-battle-to-world-writeback-on-endbattle-location-plus-loot.md, .plan/tickets/TASK-persist-loot-drops.md, .plan/tickets/TASK-in-chat-inventory-panel-reusing-inventoryfactory.md
**Caveats:** idempotency, authorization, concurrency, partial failure, replay safety. `rollId` must be client-supplied and bounded; do not use `Date.now()` as the key (see travel dedupe defect).
**Evidence:** src/routes/battle/equipment.ts:176-254; src/rpg/loot/generation.ts:22-50,66-70; src/rpg/world-discovery/events.ts:39-67; .tmp/research/inchat-canvas-extra-gaps-backend-2026-12-05.md §8.

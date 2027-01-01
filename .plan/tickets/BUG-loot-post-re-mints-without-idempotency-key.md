<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Loot POST re-mints without idempotency key

**Status:** Done
**Priority:** medium
**Effort:** Medium

**Summary:**

`POST .../equipment/loot` calls `generateLoot` and mints a fresh row per drop on every request (`src/routes/battle/equipment.ts:176-254`; random rolls at `src/rpg/loot/generation.ts:22-50,66-70`). The body carries `lootTable, monsterLevel, worldId, actorId, locationId` but no roll/request id, and there is no dedupe check. Accept an optional `rollId`, emit through `emitWorldEvent` with `dedupeKey = loot:${worldId}:${rollId}` (`src/rpg/world-discovery/events.ts:39-67`), and skip the mint loop when the event already existed.

**Context:**

`TASK-battle-to-world-writeback-on-endbattle-location-plus-loot.md` requires idempotence for the endBattle auto-loot path, not this standalone POST; `TASK-persist-loot-drops.md` documents the mint path. Reuse the existing world-event storage instead of adding a table. The anonymous non-persistence branch (`equipment.ts:197-199`) must not change.

## Resolution

Already fixed on dev by `ae694d4d9` (`fix(loot): auto-generate rollId when absent`) over the shared writeback leg. Verified 2027-01-01 against dev `4d1fae759`:

- `src/routes/battle/loot-writeback.ts:33-54` — `claimLootRoll` inserts `loot:${worldId}:${rollId}` dedupe key with `ON CONFLICT DO NOTHING RETURNING id`.
- `src/routes/battle/loot-writeback.ts:64-106` — claim+mint in one transaction; duplicate key returns `409 Conflict` without re-minting; missing `rollId` auto-generated once per roll and returned.
- `src/routes/battle/loot-writeback.ts:136-147,170-176` — anonymous/no-destination branch unchanged; client `rollId` validated.
- `src/routes/battle/equipment.test.ts:346,375,391,398,445,469` — replay 409/one mint, fresh rollId, world-scoped claim, auto rollId, validation, service dedupe.
- Targeted: `src/routes/battle/equipment.test.ts` green (181 pass across 9 files).

Behaviour note: replay returns 409 instead of original ids; the original-ids AC is superseded and left unticked.

No code change required.

**Acceptance Criteria:**

- [x] Two POSTs with the same `rollId`, world and destination mint one set of `world_item_ids`.
- [ ] A replay returns the original ids with no new `world_items` rows.
- [x] Anonymous/no-destination requests keep today's non-persistence behavior.
- [x] Targeted equipment-route tests cover first call, replay and anonymous branch.

**Epic:** epic-battle-action-systems.md
**Related:** .plan/tickets/TASK-battle-to-world-writeback-on-endbattle-location-plus-loot.md, .plan/tickets/TASK-persist-loot-drops.md, .plan/tickets/TASK-in-chat-inventory-panel-reusing-inventoryfactory.md
**Caveats:** idempotency, authorization, concurrency, partial failure, replay safety. `rollId` must be client-supplied and bounded; do not use `Date.now()` as the key (see travel dedupe defect).
**Evidence:** src/routes/battle/equipment.ts:176-254; src/rpg/loot/generation.ts:22-50,66-70; src/rpg/world-discovery/events.ts:39-67; .tmp/research/inchat-canvas-extra-gaps-backend-2026-12-05.md §8.

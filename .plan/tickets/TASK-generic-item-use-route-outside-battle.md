<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Generic item-use route outside battle

**Status:** Not Started
**Priority:** medium
**Effort:** Medium

**Summary:**

Consumable use exists only inside an active battle: `src/assistant/commands/battle-actions.ts:72-143` → `src/rpg/service/battles/items.ts:148-230`. The actor-items route family exposes equip/unequip/equipped/carry/transfer only (`src/routes/actor-items/service.ts:124-220`), so there is no way for an in-chat inventory panel to use an item outside battle. Add one guarded item-use endpoint that applies the existing consumable effect, decrements inventory atomically, and is idempotent under retry.

**Context:**

This is the backend leg for the in-chat inventory panel and a clean alternative to routing every item click through the battle slash-command bridge. Reuse `consumeInventoryUnit` with its compare-and-update guard (`BUG-consumeinventoryunit-uses-stale-quantity-toctou-on-inventory.md`); do not add a second effect engine.

**Acceptance Criteria:**

- [ ] POST item-use accepts an item owned by the requesting actor and applies the consumable effect.
- [ ] Quantity decrement is compare-and-set; concurrent/retried requests cannot double-consume.
- [ ] Active-battle use keeps its current path and contract.
- [ ] Tests cover success, insufficient quantity, foreign actor and retry; targeted route suite passes.

**Epic:** .plan/epics/epic-inventory-ui.md
**Related:** .plan/tickets/TASK-in-chat-inventory-panel-reusing-inventoryfactory.md, .plan/tickets/TASK-persist-loot-drops.md, .plan/tickets/BUG-consumeinventoryunit-uses-stale-quantity-toctou-on-inventory.md
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability. The effect and quantity decrement must be transactional; duplicate POSTs must be distinguishable from legitimate repeat use.
**Evidence:** src/assistant/commands/battle-actions.ts:72-143; src/rpg/service/battles/items.ts:148-230; src/routes/actor-items/service.ts:124-220; .tmp/research/inchat-canvas-chat-vn-inventory-2026-12-05.md §4 G5.

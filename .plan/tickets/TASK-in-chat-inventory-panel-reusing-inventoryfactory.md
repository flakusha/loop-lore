<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: In-chat inventory panel reusing inventoryFactory

**Status:** Not Started
**Priority:** medium
**Effort:** Medium

**Summary:**

Inventory CRUD ships on the world page only: `src/views/world-detail.html:154` mounts `src/components/inventory-panels.html:11-17` with `inventoryFactory('')`; the Alpine store loads/equips/transfers (`src/frontend/alpine/inventory.ts:205-284,299-314`) against `src/routes/actor-items/service.ts:124-220`. Chat has no inventory mount (`grep inventory src/components/chat` → 0), so any in-chat item interaction is a page detour. Add a compact, opt-in panel to the chat view reusing `inventoryFactory(actorId)` and the existing routes; the actor comes from the chat participant/battle roster.

**Context:**

Do not create a second inventory state convention or duplicate the actor-items routes. The panel refreshes after mutations exactly like the world-page panels; no SSE in scope. A separate ticket covers a generic item-use route outside battle.

**Acceptance Criteria:**

- [ ] A chat-side panel lists carried/equipped items for the resolved actor using `inventoryFactory`.
- [ ] Equip/unequip/drop/transfer call the existing actor-items routes and re-fetch both lists on success.
- [ ] Missing or unauthorized actor degrades to a hidden/disabled panel, never a failed request loop.
- [ ] Targeted Alpine tests and typecheck:frontend pass; no new state helper.

**Epic:** .plan/epics/epic-inventory-ui.md
**Related:** .plan/tickets/TASK-chat-ask-type-fast-menu.md, .plan/tickets/TASK-npc-inventory-frontend.md, .plan/tickets/TASK-persist-loot-drops.md
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability. Resolve the actor from server-visible chat membership; a caller-supplied actor id must not authorize another user's inventory.
**Evidence:** src/views/world-detail.html:154; src/components/inventory-panels.html:11-17; src/frontend/alpine/inventory.ts:205-227,229-263,299-314; src/routes/actor-items/service.ts:124-220; .tmp/research/inchat-canvas-chat-vn-inventory-2026-12-05.md §2.4, §4 G2.

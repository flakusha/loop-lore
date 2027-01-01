<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Battle-to-world writeback on endBattle (location plus loot)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

2026-12-05 re-verification: `endBattle` (`src/rpg/service/battles.ts:113-134`) still writes status + `ended_at` only; loot remains a caller-driven POST (`src/routes/battle/equipment.ts:176-254`, `giveToNpc`/`placeInLocation` at `:223-234`), and the chat location write path is `PUT /api/v1/chats/:id/location` (`src/routes/chats/extras.ts:39-140`). Battle start from encounter is `src/routes/worlds/encounter-routes.ts:196-243` → `src/rpg/service/battles.ts:40-102`. Reuse these existing legs on terminal status; keep writeback best-effort and idempotent under repeated end calls. Evidence: `.tmp/research/inchat-canvas-chat-vn-inventory-2026-12-05.md` §2.5, §4 G7.

**Context:**

Do not duplicate loot generation or location-change bookkeeping: call the same `ItemsService` sinks and the same transactional chat-location handler the user-facing routes use. The entrance-table half stays with `FEAT-2d-world-shared-battle-entrance-rule-table-chat-sprite`.

**Acceptance Criteria:**

- [ ] Terminal battle status triggers actor location writeback through the existing chat-location route.
- [ ] Loot is minted once via `giveToNpc`/`placeInLocation`; repeated `endBattle` calls do not double-mint.
- [ ] Empty-roster refusal and the fast-travel lock remain unchanged; targeted battle/battle-equipment tests pass.

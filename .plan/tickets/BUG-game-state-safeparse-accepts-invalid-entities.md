<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Game-state safeParse accepts invalid entities

**Status:** Done
**Priority:** high
**Effort:** Medium

**Summary:**

`src/game-state/service.ts:200-219` checks only positive-integer `grid.width/height` and `Array.isArray(entities)`; entities/items are never validated. `src/validation/schemas/world-state.ts:46-67` requires `id,name,kind,x,y` and a bounded `kind` for entities plus `id,name,x,y` for items, and `src/routes/game-state.ts:88-94` applies `GameStateSchema` to the 200 response. A block such as `{"grid":{"width":10,"height":8},"entities":[{"id":"x"}]}` passes `safeParse`, is persisted, then fails response validation. Validate each entry at the trust boundary and guard readback as well.

**Context:**

Prior coverage only tests `width: 0` and `entities: "nope"` (`src/game-state/service.test.ts:90-106`). `BUG-raw-json-parse-outside-safe-json.md` is a generic `JSON.parse` sweep, not this schema gap. The exact HTTP status of today's bad-row path is [UNVERIFIED] (no runtime request in the scout).

**Acceptance Criteria:**

- [ ] A block whose entity lacks `name`/`kind`/integer coords is warned and dropped at `extractAndStore`; no row is inserted.
- [ ] A row already stored in the old shape cannot make `GET /game-state` return a 5xx; it degrades to 404/placeholder.
- [ ] A regression test persists a half-populated entity and asserts both write rejection and safe readback.
- [ ] Targeted game-state service and route tests pass.

**Epic:** epic-2d-sprite-world.md
**Related:** .plan/tickets/BUG-game-state-prompt-grid-keys-reject-valid-blocks.md, .plan/tickets/FEAT-game-state-extraction-and-analysis-pipeline.md
**Caveats:** security, stale state, partial failure, rollback. Prefer one shared schema check over duplicating field lists; keep the warning payload free of full prompt text.
**Evidence:** src/game-state/service.ts:200-219,118-167; src/validation/schemas/world-state.ts:46-81; src/routes/game-state.ts:88-94; src/game-state/service.test.ts:90-106; .tmp/research/inchat-canvas-extra-gaps-backend-2026-12-05.md §3.

## Resolution (2027-01-01)

All AC are met on the current tree (AC diff against the ticket checklist).

- Write path: `safeParse` validates grid dimensions, every entity via `Value.Check(GameStateEntitySchema, ...)`, items via `GameStateItemSchema`, and an optional string caption (`src/game-state/service.ts:298-314`); `extractAndStore` warns, records a `dropped` sample, and returns `null` before any insert when validation fails (`src/game-state/service.ts:106-110`).
- Readback: `getLatestGameState` re-runs `safeParse` on the stored row and returns `null` for an old-shape row (`src/game-state/service.ts:214-215`), which the route serves as 404 (`src/routes/game-state.ts`, `if (!latest) return notFound`); a corrupt predecessor degrades only the diff (`src/game-state/service.ts:217-222`).
- Regression tests: half-populated entity/item rejection at `src/game-state/service.test.ts:227-242`, schema-failing entity at `:256-260`, and corrupt-row readback at `:408-424`.

## Resolution (2027-01-01)

Re-verified on the current tree; all AC satisfied.

- `safeParse` in `src/game-state/service.ts:280-317` validates grid dimensions, then checks the block entity against `GameStateEntitySchema` via `Value.Check` (`:302-303`) and items against `GameStateItemSchema` (`:305-307`), warns and returns null on failure (`:283-286,312`).
- `extractAndStore` routes every extracted block through it (`service.ts:106`), so invalid entities are warned and dropped with no row insert; `getLatestGameState` also returns null for malformed legacy rows (`:214,221`).
- Route returns 404 when no valid state exists (`src/routes/game-state.ts:88-95`).
- Tests: `src/game-state/service.test.ts:227-290` (half-populated entity, bad kind/coords, bad item) and `src/routes/game-state.test.ts:229-238` (invalid legacy row → 404).

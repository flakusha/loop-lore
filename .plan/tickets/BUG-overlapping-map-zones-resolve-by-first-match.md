<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Overlapping map zones resolve by first match

**Status:** Done
**Priority:** medium
**Effort:** Medium

**Summary:**

`src/worlds/maps.ts:141-149` resolves a point with `zones.find(containsPoint)` over `listZones` ordered by `z,y,x` (`:137-139`), while `upsertZone` (`:90-121`) rejects only degenerate extents, never intersection with another zone on the same `(map_id, z)`. Inclusive boundaries (`maps.ts:9-20,151-157`) make shared edges ambiguous, so the result depends on insertion order. Add one bounded intersection check in `upsertZone` before insert/update, returning `MapError`, and document the edge-touching rule.

**Context:**

`TASK-2d-world-review-zone-rect-editor-for-map-zones-authoring.md` owns the rect editor and the zone PUT/DELETE routes; this ticket is the write-time data-integrity guard behind them, not a second editor. No migration needed; `ck_map_zones_extent` (`src/db/migrations/011_locations_factions_npc.ts:215-229`) stays as is.

## Resolution

Already fixed on dev by `e679a08c9` (`fix(worlds): reject overlapping map zones on the same layer`). Verified 2027-01-01 against dev `4d1fae759`:

- `src/worlds/maps.ts:89-198` — `assertNoZoneOverlap` runs inside `upsertZone` transaction; `rectanglesOverlap` requires sharing at least one tile, so edge-touching zones are allowed.
- `src/worlds/maps.ts:14-15,156-166,278-280` — inclusive-edge and edge-touching rules documented; resolution order documented as z,y,x listing order.
- `src/worlds/maps.test.ts:159,176,204,253,487,513` — overlap rejection, edge-touching allow, legacy-overlap shrink, pre-existing-overlap determinism, same-layer suite.
- Targeted: `bun test --isolate src/worlds/maps.test.ts` green (181 pass across 9 files).

No code change required.

**Acceptance Criteria:**

- [x] `upsertZone` rejects a rect that intersects another zone on the same `(map_id, z)` with `MapError`.
- [x] Edge-touching zones are explicitly allowed or rejected by one documented rule.
- [x] A determinism test pins the resolved zone for a point covered by two pre-existing zones.
- [x] Targeted maps tests pass.

**Epic:** epic-worlds-extension.md
**Related:** .plan/tickets/TASK-expose-zone-update-and-delete-routes.md, .plan/tickets/TASK-2d-world-review-zone-rect-editor-for-map-zones-authoring.md, .plan/tickets/TASK-bind-chat-canvas-to-world-map-zones.md
**Caveats:** TOCTOU, concurrency, stale state. The intersection check and insert must share the same transaction/lock so two concurrent writes cannot both pass.
**Evidence:** src/worlds/maps.ts:9-20,90-121,137-157; src/db/migrations/011_locations_factions_npc.ts:215-229; .tmp/research/inchat-canvas-extra-gaps-backend-2026-12-05.md §7.

<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Overlapping map zones resolve by first match

**Status:** Not Started
**Priority:** medium
**Effort:** Medium

**Summary:**

`src/worlds/maps.ts:141-149` resolves a point with `zones.find(containsPoint)` over `listZones` ordered by `z,y,x` (`:137-139`), while `upsertZone` (`:90-121`) rejects only degenerate extents, never intersection with another zone on the same `(map_id, z)`. Inclusive boundaries (`maps.ts:9-20,151-157`) make shared edges ambiguous, so the result depends on insertion order. Add one bounded intersection check in `upsertZone` before insert/update, returning `MapError`, and document the edge-touching rule.

**Context:**

`TASK-2d-world-review-zone-rect-editor-for-map-zones-authoring.md` owns the rect editor and the zone PUT/DELETE routes; this ticket is the write-time data-integrity guard behind them, not a second editor. No migration needed; `ck_map_zones_extent` (`src/db/migrations/011_locations_factions_npc.ts:215-229`) stays as is.

**Acceptance Criteria:**

- [ ] `upsertZone` rejects a rect that intersects another zone on the same `(map_id, z)` with `MapError`.
- [ ] Edge-touching zones are explicitly allowed or rejected by one documented rule.
- [ ] A determinism test pins the resolved zone for a point covered by two pre-existing zones.
- [ ] Targeted maps tests pass.

**Epic:** .plan/epics/epic-worlds-extension.md
**Related:** .plan/tickets/TASK-expose-zone-update-and-delete-routes.md, .plan/tickets/TASK-2d-world-review-zone-rect-editor-for-map-zones-authoring.md, .plan/tickets/TASK-bind-chat-canvas-to-world-map-zones.md
**Caveats:** TOCTOU, concurrency, stale state. The intersection check and insert must share the same transaction/lock so two concurrent writes cannot both pass.
**Evidence:** src/worlds/maps.ts:9-20,90-121,137-157; src/db/migrations/011_locations_factions_npc.ts:215-229; .tmp/research/inchat-canvas-extra-gaps-backend-2026-12-05.md §7.

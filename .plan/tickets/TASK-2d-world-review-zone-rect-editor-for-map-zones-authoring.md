<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: 2D world review: zone-rect editor for map_zones authoring

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-2d-sprite-world
**Summary:** Zone-rect editor for map_zones authoring in world-management UI.
**Context:** epic-2d-sprite-world; epic-world-management-ui covers CRUD, not rects.
**Acceptance Criteria:** Rects editable; reuses view-only canvas component.

## Summary

2026-12-05 correction: `map_zones` and `world_maps` already ship (`src/db/migrations/002_worlds.ts:313-325`, `src/worlds/maps.ts:52-187`), and `upsertZone` has an update branch, but the route layer exposes only POST/GET with no `zoneId`, PUT or DELETE (`src/routes/worlds/map-zone-routes.ts:77-87,106-212`). The writer API must land first: `.plan/tickets/TASK-expose-zone-update-and-delete-routes.md`. Then add the rect editor to world management, reusing the read-only canvas pattern from `src/frontend/alpine/world-map.ts:99-171`. No new table.

## Acceptance Criteria

- [ ] Zone update/delete routes exist before the editor calls them.
- [ ] Rect edits (x, y, w, h, z_layer, parallax) round-trip through the zone API with world/owner scoping.
- [ ] The editor reuses the canvas drawing helpers; targeted world-management tests pass.

<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Expose zone update and delete routes

**Status:** Not Started
**Priority:** high
**Effort:** Medium

**Summary:**

`upsertZone` already has an update branch (`src/worlds/maps.ts:90-121`), but `ZoneBody` has no `zoneId` and the routes expose only POST/GET (`src/routes/worlds/map-zone-routes.ts:77-87,106-212`); there is no PUT/DELETE. Zone anchoring checks the zone but not that `locationId` belongs to the map's world (`src/worlds/maps.ts:131-143`). Expose update/delete with the existing `requireZoneInWorld` and owner gates, accept `zoneId` in the request body, and validate the anchor's world.

**Context:**

The read-only SVG zone view (`src/frontend/alpine/world-map.ts:99-171`) proves the API shape; the zone-rect editor ticket is blocked on a writer. No new table or canvas component is in scope.

**Acceptance Criteria:**

- [ ] `PUT`/`DELETE` zone routes work with the same world/owner authorization as POST.
- [ ] `upsertZone` updates when `zoneId` is supplied and creates when it is absent; cross-world `zoneId` is rejected.
- [ ] Anchoring a zone to a location outside the map's world is rejected.
- [ ] Round-trip tests cover create → update → anchor → delete and the reject paths.

**Epic:** .plan/epics/epic-worlds-extension.md
**Related:** .plan/tickets/TASK-2d-world-review-zone-rect-editor-for-map-zones-authoring.md, .plan/tickets/FEAT-2d-world-view-only-canvas-map-custom-canvas-zones-sprites-at.md
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability. Re-check ownership inside the update/delete transaction; a stale world scope must never authorize a cross-world zone mutation.
**Evidence:** src/worlds/maps.ts:90-121,131-143; src/routes/worlds/map-zone-routes.ts:77-87,106-212; .tmp/research/inchat-canvas-worldgen-nav-2026-12-05.md §2, §5.2.

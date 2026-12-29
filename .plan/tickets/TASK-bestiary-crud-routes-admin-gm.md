<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Bestiary Bestiary CRUD Routes Admin GM

**Status:** In Progress
**Status Note:** 2026-12-29 lane-crud-1229f: catalog CRUD on the 074 tables shipped — `src/rpg/catalog-entries.ts` service + `src/routes/rpg/catalog-routes.ts` (list/get/create/update/delete on `/api/rpg/worlds/:worldId/bestiary-catalog[/:entryId]`, read-only `GET .../locations/:locationId/population`); writes world-owner gated (`requireWorldOwner`, mirroring bestiary-admin CRUD), reads any authenticated user; 422 convention matched to bestiary.test.ts. REMAINING: idempotent force-spawn/force-cull against the new `bestiary_entries`/`location_population` tables (existing force routes cover only the monster_templates/monster_spawns substrate and need a migration for the catalog tables). In Progress, not Done.
**Priority:** high
**Effort:** Medium
**Epic:** epic-enemies-monsters
**Tags:** bestiary, crud


Bestiary: Bestiary CRUD Routes Admin GM


- [x] Implementation complete (catalog CRUD + population read; force-spawn/cull pending, see Status Note)
- [x] Tests passing
- [ ] Documentation updated

**Summary:**
Elysia CRUD routes for the bestiary catalog and per-location population, gated to admin/GM roles.

**Context:**
Once the schema is in place, admins need to author species, set repopulation rules, and adjust per-location population counts. Standard CRUD with admin/GM gate; reads available to all authenticated users (bestiary is a public reference).

**Acceptance Criteria:**
- `src/routes/bestiary.ts` mounted at `elysia-app.ts` with `GET /api/worlds/:worldId/bestiary` (auth, paginated), `GET /api/bestiary/:id` (auth), `POST/PUT/DELETE` (admin/GM).
- `GET /api/worlds/:worldId/locations/:locationId/population` (auth) returns rows + count.
- `POST /api/admin/bestiary/:speciesId/force-spawn` and `POST /api/admin/bestiary/:speciesId/force-cull` consume admin endpoints from this epic.
- Validation via existing Elysia t (`src/validation/schemas.ts`) extended with `BestiaryCategory`, `BestiaryBehaviour`, `RepopulationRule`.
- 401/403/422 tests. Idempotent force-spawn (cap respected).


git issue: f9bb7e7

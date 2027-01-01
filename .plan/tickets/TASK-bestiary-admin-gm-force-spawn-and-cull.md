<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Bestiary Bestiary Admin GM Force Spawn And Cull

**Status:** In Progress
**Status Note:** 2026-12-26 overlap check (dev @af2cc666a): spawn POST exists (`src/routes/rpg/bestiary.ts`) but admin/GM force-spawn/cull endpoints as specd not found. Stays Not Started. — 2026-12-30 (worktree tree/next-cycle-1229g): implemented in `src/rpg/catalog-admin.ts` as `forceSpawnCatalogEntry` / `forceCullCatalogEntry`, exposed as `POST /api/admin/bestiary-catalog/:entryId/force-spawn` and `/force-cull` (admin.system-guarded; the world is resolved from the catalog entry — the ticket's `/api/admin/bestiary/:speciesId` shape was superseded), commits `2d35b9fca` + `6e94ccaef`. Audit decision: rows go to the existing `log_entries` table (action `bestiary.force_spawn`/`bestiary.force_cull`, JSON `meta` with location/world/before/after/requested/reason) inside the same transaction — the operator chose the existing table over a new dedicated `bestiary_admin_log`, so the `bestiary_admin_log` AC stays unticked. Cap reading: a spawn is clamped to the species' repopulation rule cap when a valid rule exists in `generation_json`, and is otherwise unbounded apart from the request schema maximum of 100. Smoke-tested in dev-server with logged-in GM: still unticked.
**Priority:** medium
**Effort:** Medium
**Epic:** epic-enemies-monsters
**Tags:** bestiary, admin, gm


Bestiary: Bestiary Admin GM Force Spawn And Cull


- [x] Implementation complete (2d35b9fca)
- [x] Tests passing (2d35b9fca: catalog-admin + catalog-admin-routes suites)
- [x] Documentation updated (2d35b9fca: docs/reference/api.md)

**Summary:**
Admin/GM endpoints to force a population count up or down; used for plot events, debugging, and player quests.

**Context:**
GMs need to spawn a specific species at a location to enable a quest, or cull an overpowered monster after a complaint. Both endpoints are admin-gated, idempotent, audited.

**Acceptance Criteria:**
- [x] `POST /api/admin/bestiary-catalog/:entryId/force-spawn` body `{ locationId, count, reason }` increments `location_population.count` up to `cap`, records `generation++`, writes audit row (2d35b9fca; route shipped as the catalog-entry shape)
- [x] `POST /api/admin/bestiary-catalog/:entryId/force-cull` body `{ locationId, count, reason }` decrements count (floor 0), updates `last_death_tick`, writes audit row (2d35b9fca)
- [x] 404 if species/location missing; 403 if not admin; 422 on negative or excessive counts (2d35b9fca)
- Audit table populated (`bestiary_admin_log(species_id, location_id, action, count_delta, reason, actor_user_id, created_at)`).
- Smoke-tested in dev-server with logged-in GM.


git issue: bad551e

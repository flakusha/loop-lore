// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Crafting station service — full CRUD for station definitions and placed
 * instances.
 *
 * Station defs describe a *type* of workstation (anvil, forge, …) together
 * with crafting bonuses.  Instances are physical placements in the world,
 * with durability tracking.  The type definitions, raw DB row shapes, and
 * row mappers live in `./station-types.ts`.
 */

import type { Kysely, } from "kysely";
import type { CraftingStationType, } from "../../db/enums-crafting.js";
import type { DB, } from "../../db/schema.js";
import { worldScoped, } from "../../db/world-scope.js";
import { uid, } from "../../utils.js";
import { applyListWindow, type ListWindowOpts, } from "../shared/rpg-service-utils.js";
import {
  mapDef,
  mapInstance,
} from "./station-types.js";
import type {
  CreateStationDefOpts,
  CreateStationInstanceOpts,
  StationDef,
  StationInstance,
  UpdateStationDefOpts,
  UpdateStationInstanceOpts,
} from "./station-types.js";
export type {
  CreateStationDefOpts,
  CreateStationInstanceOpts,
  StationDef,
  StationInstance,
  UpdateStationDefOpts,
  UpdateStationInstanceOpts,
} from "./station-types.js";

// ── Service ───────────────────────────────────────────────

/** Full CRUD for station definitions and placed instances. */
export class StationsService {
  /**
   * @param db
   */
  constructor(private readonly db: Kysely<DB>,) {}

  // ── Definitions ─────────────────────────────────────────

  /**
   * Create a new station definition. Returns the new ID.
   * @param opts
   * @returns the id of the new station definition
   */
  async createStationDef(opts: CreateStationDefOpts,): Promise<string> {
    const id = uid();
    const now = new Date().toISOString();
    await this.db.insertInto("crafting_station_defs",).values({
      id,
      world_id: opts.worldId,
      name: opts.name,
      description: opts.description ?? null,
      station_type: opts.stationType,
      tier: opts.tier ?? 1,
      speed_bonus: opts.speedBonus ?? 0,
      quality_bonus: opts.qualityBonus ?? 0,
      success_bonus: opts.successBonus ?? 0,
      material_saving_chance: opts.materialSavingChance ?? 0,
      max_durability: opts.maxDurability ?? 100,
      created_at: now,
      updated_at: now,
    },).execute();

    return id;
  }

  /**
   * Get a single station definition by ID.
   * @param id
   * @param worldId - When given, the definition must belong to that world.
   *   Omitting it is a bare-ID lookup across worlds: only for pre-reads that
   *   derive the world from the row; request handlers must pass their worldId.
   * @returns the definition, or null when no such ID exists
   */
  async getStationDef(id: string, worldId?: string,): Promise<StationDef | null> {
    let query = this.db.selectFrom("crafting_station_defs",)
      .where("id", "=", id,);

    if (worldId !== undefined) { query = query.where("world_id", "=", worldId,); }

    const row = await query
      .selectAll()
      .executeTakeFirst();

    return row ? mapDef(row,) : null;
  }

  /**
   * List station definitions for a world, optionally filtered by type.
   * @param worldId
   * @param type
   * @param opts - Optional limit/offset window.
   * @returns the world's station definitions, by tier then name
   */
  async listStationDefs(
    worldId: string,
    type?: CraftingStationType,
    opts?: ListWindowOpts,
  ): Promise<StationDef[]> {
    let q = worldScoped(this.db, "crafting_station_defs", worldId,)
      .orderBy("tier", "asc",)
      .orderBy("name", "asc",)
      .orderBy("id", "asc",);

    if (type) { q = q.where("station_type", "=", type,); }
    const rows = (await applyListWindow(q, opts,).selectAll().execute()) as unknown as Parameters<
      typeof mapDef
    >[0][];

    return Array.from(rows, mapDef,);
  }

  /**
   * Update a station definition. Returns false when not found.
   * @param id
   * @param opts
   * @param worldId - The definition must belong to that world.
   * @returns true when the definition exists in that world and was written
   */
  async updateStationDef(id: string, opts: UpdateStationDefOpts, worldId: string,): Promise<boolean> {
    const u: Record<string, unknown> = {};
    if (opts.name !== undefined) { u.name = opts.name; }
    if (opts.description !== undefined) { u.description = opts.description; }
    if (opts.stationType !== undefined) { u.station_type = opts.stationType; }
    if (opts.tier !== undefined) { u.tier = opts.tier; }
    if (opts.speedBonus !== undefined) { u.speed_bonus = opts.speedBonus; }
    if (opts.qualityBonus !== undefined) { u.quality_bonus = opts.qualityBonus; }
    if (opts.successBonus !== undefined) { u.success_bonus = opts.successBonus; }
    if (opts.materialSavingChance !== undefined) { u.material_saving_chance = opts.materialSavingChance; }
    if (opts.maxDurability !== undefined) { u.max_durability = opts.maxDurability; }
    if (Object.keys(u,).length === 0) {
      return (await this.getStationDef(id, worldId,)) !== null;
    }

    u.updated_at = new Date().toISOString();
    const r = await this.db.updateTable("crafting_station_defs",)
      .set(u,)
      .where("id", "=", id,)
      .where("world_id", "=", worldId,)
      .executeTakeFirst();

    return Number(r.numUpdatedRows,) > 0;
  }

  /**
   * Delete a station definition. Returns false when not found.
   * @param id
   * @param worldId - The definition must belong to that world.
   * @returns true when a definition row was removed
   */
  async deleteStationDef(id: string, worldId: string,): Promise<boolean> {
    const r = await this.db.deleteFrom("crafting_station_defs",)
      .where("id", "=", id,)
      .where("world_id", "=", worldId,)
      .executeTakeFirst();

    return (r.numDeletedRows ?? 0n) > 0n;
  }

  // ── Instances ───────────────────────────────────────────

  /**
   * Place a new station instance. Returns the new ID.
   * @param opts
   * @returns the id of the placed instance
   */
  async createInstance(opts: CreateStationInstanceOpts,): Promise<string> {
    const id = uid();
    const now = new Date().toISOString();
    await this.db.insertInto("crafting_station_instances",).values({
      id,
      station_def_id: opts.stationDefId,
      world_id: opts.worldId,
      location_id: opts.locationId ?? null,
      owner_actor_id: opts.ownerActorId ?? null,
      current_durability: opts.currentDurability,
      is_active: opts.isActive === false ? 0 : 1,
      created_at: now,
      updated_at: now,
    },).execute();

    return id;
  }

  /**
   * Get a single station instance by ID, scoped to a world.
   * @param worldId
   * @param id
   * @param stationDefId - When given, the instance must belong to that definition.
   * @returns the instance, or null when it is missing or lives in another world
   */
  async getInstance(worldId: string, id: string, stationDefId?: string,): Promise<StationInstance | null> {
    let query = this.db.selectFrom("crafting_station_instances",)
      .where("id", "=", id,)
      .where("world_id", "=", worldId,);

    if (stationDefId !== undefined) { query = query.where("station_def_id", "=", stationDefId,); }

    const row = await query
      .selectAll()
      .executeTakeFirst();

    return row ? mapInstance(row,) : null;
  }

  /**
   * Look up a station instance by bare ID — no world scoping. Intended for
   * authorization flows that need to read the row first to derive its worldId
   * before performing a scoped mutation. Prefer {@link getInstance} (with
   * worldId) for direct reads from request handlers.
   * @param id
   * @returns the instance, or null when no such ID exists
   */
  async getInstanceById(id: string,): Promise<StationInstance | null> {
    const row = await this.db.selectFrom("crafting_station_instances",)
      .where("id", "=", id,)
      .selectAll()
      .executeTakeFirst();

    return row ? mapInstance(row,) : null;
  }

  /**
   * List station instances for a world, optionally filtered by location or
   * station definition.
   * @param worldId
   * @param locationId
   * @param opts - Optional limit/offset window.
   * @param stationDefId - When given, only instances of that definition.
   * @returns the world's placed stations, oldest first
   */
  async listInstances(
    worldId: string,
    locationId?: string,
    opts?: ListWindowOpts,
    stationDefId?: string,
  ): Promise<StationInstance[]> {
    let q = worldScoped(this.db, "crafting_station_instances", worldId,)
      .orderBy("created_at", "asc",)
      .orderBy("id", "asc",);

    if (locationId) { q = q.where("location_id", "=", locationId,); }
    if (stationDefId !== undefined) { q = q.where("station_def_id", "=", stationDefId,); }
    const rows = (await applyListWindow(q, opts,).selectAll().execute()) as unknown as Parameters<
      typeof mapInstance
    >[0][];

    return Array.from(rows, mapInstance,);
  }

  /**
   * Update a station instance, scoped to a world. Returns false when not found.
   * @param worldId
   * @param id
   * @param opts
   * @param stationDefId - When given, the instance must belong to that definition.
   * @returns true when the instance exists in that world and was written
   */
  async updateInstance(
    worldId: string,
    id: string,
    opts: UpdateStationInstanceOpts,
    stationDefId?: string,
  ): Promise<boolean> {
    const u: Record<string, unknown> = {};
    if (opts.locationId !== undefined) { u.location_id = opts.locationId; }
    if (opts.ownerActorId !== undefined) { u.owner_actor_id = opts.ownerActorId; }
    if (opts.currentDurability !== undefined) { u.current_durability = opts.currentDurability; }
    if (opts.isActive !== undefined) { u.is_active = opts.isActive ? 1 : 0; }
    if (Object.keys(u,).length === 0) {
      if (stationDefId === undefined) { return true; }
      return (await this.getInstance(worldId, id, stationDefId,)) !== null;
    }

    u.updated_at = new Date().toISOString();
    let query = this.db.updateTable("crafting_station_instances",)
      .set(u,)
      .where("id", "=", id,)
      .where("world_id", "=", worldId,);

    if (stationDefId !== undefined) { query = query.where("station_def_id", "=", stationDefId,); }

    const r = await query.executeTakeFirst();

    return Number(r.numUpdatedRows,) > 0;
  }

  /**
   * Delete a station instance, scoped to a world. Returns false when not found.
   * @param worldId
   * @param id
   * @param stationDefId - When given, the instance must belong to that definition.
   * @returns true when an instance row was removed
   */
  async deleteInstance(worldId: string, id: string, stationDefId?: string,): Promise<boolean> {
    let query = this.db.deleteFrom("crafting_station_instances",)
      .where("id", "=", id,)
      .where("world_id", "=", worldId,);

    if (stationDefId !== undefined) { query = query.where("station_def_id", "=", stationDefId,); }

    const r = await query.executeTakeFirst();

    return (r.numDeletedRows ?? 0n) > 0n;
  }
}

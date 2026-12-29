// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin/GM force-spawn and force-cull over the 074 `location_population`
 * table. Unlike ./bestiary-admin's `convergeSpawns` (which converges the
 * placed `monster_spawns` rows of the legacy template layer), these
 * operations move a catalog entry's per-location population COUNT by a
 * delta: spawn increments toward the entry's repopulation `cap` (when a
 * valid rule exists in `generation_json`; with no rule the spawn is
 * unbounded apart from the request schema's own maximum — the director's
 * reading of the open question, overridable), cull decrements with a floor
 * at 0. Both audit into `log_entries` in the same transaction.
 */
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { DB, } from "../db/schema";
import { withTransaction, } from "../db/transaction";
import { jsonStringifyOr, } from "../utils";
import { parseRepopulationRule, } from "./bestiary-catalog";

/** Thrown when a force operation is handed a non-positive count. */
export class InvalidCatalogAdminCountError extends Error {
  /**
   * @param count
   */
  constructor(count: number,) {
    super(`force count must be a positive integer, got ${count}`,);
    this.name = "InvalidCatalogAdminCountError";
  }
}

/** Shared options for {@link forceSpawnCatalogEntry} and {@link forceCullCatalogEntry}. */
export interface CatalogAdminForceOptions {
  db: Kysely<DB>;
  /** World the ENTRY lives in; the location must belong to it too. */
  worldId: string;
  entryId: string;
  locationId: string;
  /** Delta to apply, must be > 0. */
  count: number;
  reason: string;
  userId: string;
  now: Date;
}

/** Result of a force operation; `capped` is true when the cap limited a spawn. */
export interface CatalogAdminForceResult {
  entryId: string;
  locationId: string;
  before: number;
  after: number;
  capped: boolean;
}

export type CatalogAdminForceAction = "bestiary.force_spawn" | "bestiary.force_cull";

/**
 * Shared transaction body. Returns null (a typed not-found) when the entry
 * or the location does not exist in `worldId`.
 * @param options
 * @param action
 * @throws {InvalidCatalogAdminCountError} When `count` is not positive —
 *   nothing is written and no audit row lands.
 */
async function forceCatalogEntry(
  options: CatalogAdminForceOptions,
  action: CatalogAdminForceAction,
): Promise<CatalogAdminForceResult | null> {
  const { db, worldId, entryId, locationId, count, reason, userId, now, } = options;
  if (!Number.isInteger(count,) || count <= 0) {
    throw new InvalidCatalogAdminCountError(count,);
  }

  const spawn = action === "bestiary.force_spawn";
  const at = now.toISOString();

  return withTransaction(db, async (trx,) => {
    const entry = await trx.selectFrom("bestiary_entries",)
      .select(["id", "generation_json",],)
      .where("id", "=", entryId,)
      .where("world_id", "=", worldId,)
      .executeTakeFirst();

    if (!entry) { return null; }

    const location = await trx.selectFrom("locations",).select("id",)
      .where("id", "=", locationId,)
      .where("world_id", "=", worldId,)
      .executeTakeFirst();

    if (!location) { return null; }

    const tick = (await trx.selectFrom("world_simulation_state",)
      .select("tick_count",)
      .where("world_id", "=", worldId,)
      .executeTakeFirst())?.tick_count ?? 0;

    const existing = await trx.selectFrom("location_population",).selectAll()
      .where("location_id", "=", locationId,)
      .where("species_id", "=", entryId,)
      .executeTakeFirst();

    const before = existing?.count ?? 0;
    let after: number;
    let capped = false;

    if (spawn) {
      // Director's reading: the repopulation `cap` binds a force-spawn only
      // when the entry carries a valid repopulation rule; without one the
      // force-spawn is unbounded apart from the request schema's maximum.
      const rule = parseRepopulationRule(entry.generation_json,);
      const cap = rule === null ? null : rule.cap;
      after = cap === null ? before + count : Math.min(before + count, cap,);
      capped = cap !== null && after < before + count;

      if (existing) {
        await trx.updateTable("location_population",).set({
          count: after,
          generation: existing.generation + 1,
          last_spawn_tick: tick,
        },).where("location_id", "=", locationId,)
          .where("species_id", "=", entryId,).execute();
      } else {
        await trx.insertInto("location_population",).values({
          location_id: locationId,
          species_id: entryId,
          count: after,
          generation: 1,
          last_spawn_tick: tick,
          last_death_tick: null,
        },).execute();
      }
    } else {
      after = Math.max(before - count, 0,);
      if (existing) {
        await trx.updateTable("location_population",).set({
          count: after,
          last_death_tick: tick,
        },).where("location_id", "=", locationId,)
          .where("species_id", "=", entryId,).execute();
      }
      // No row: treat existing as 0 and audit only; never create a 0 row.
    }

    const meta = {
      locationId,
      worldId,
      before,
      after,
      requested: count,
      reason,
      mode: spawn ? "force-spawn" : "force-cull",
    };

    await trx.insertInto("log_entries",).values({
      id: randomUUID(),
      level: 6,
      timestamp: Date.now(),
      time: at,
      message: `Bestiary ${meta.mode}: ${entryId} at ${locationId} ${before} -> ${after} (${reason})`,
      module: "rpg-bestiary",
      action,
      event_type: "admin",
      entity_type: "bestiary_entry",
      entity_id: entryId,
      user_id: userId,
      meta: jsonStringifyOr(meta,),
    },).execute();

    return { entryId, locationId, before, after, capped, };
  },);
}

/**
 * Force-spawn a catalog entry at a location by a delta, respecting the
 * entry's repopulation cap when a valid rule exists. Audits in the same
 * transaction.
 * @param options
 * @returns the counts and whether the cap limited the spawn, or null when
 *   the entry or location does not exist in `worldId`.
 * @throws {InvalidCatalogAdminCountError} When `count` is not positive.
 */
export async function forceSpawnCatalogEntry(
  options: CatalogAdminForceOptions,
): Promise<CatalogAdminForceResult | null> {
  return forceCatalogEntry(options, "bestiary.force_spawn",);
}

/**
 * Force-cull a catalog entry at a location by a delta, floored at 0. A
 * missing population row is treated as 0 and only audited. Audits in the
 * same transaction.
 * @param options
 * @returns the counts, or null when the entry or location does not exist in
 *   `worldId`.
 * @throws {InvalidCatalogAdminCountError} When `count` is not positive.
 */
export async function forceCullCatalogEntry(
  options: CatalogAdminForceOptions,
): Promise<CatalogAdminForceResult | null> {
  return forceCatalogEntry(options, "bestiary.force_cull",);
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { withTransaction, } from "../../db/transaction";
import { notFound, } from "../../validation/middleware";
import { jsonNoContent, } from "../http-utils";
import { requireWorldOwner, } from "./access";

/**
 * @param database
 * @param worldId
 * @param locId
 * @param userId
 * @param userRole
 * @returns {Promise<Response>}
 */
export async function handleDeleteLocation(
  database: Kysely<DB>,
  worldId: string,
  locId: string,
  userId: string | null,
  userRole: string | null,
) {
  const worldErr = await requireWorldOwner(database, worldId, userId, userRole,);
  if (worldErr) { return worldErr; }

  // One transaction (mirrors handleDeleteWorld): every no-cascade FK to
  // locations.id is released before the row delete, or SQLite aborts with a
  // FOREIGN KEY constraint error (500) and the location survives.
  return withTransaction(database, async (trx,) => {
    const existing = await trx
      .selectFrom("locations",)
      .select("id",)
      .where("id", "=", locId,)
      .where("world_id", "=", worldId,)
      .executeTakeFirst();

    if (!existing) { return notFound("Location not found",); }

    // location_states rows hold an FK to locations.id without ON DELETE
    // CASCADE (worlds-delete.ts:43).
    await trx.deleteFrom("location_states",).where("location_id", "=", locId,).execute();

    // travel_route_stops.location_id has no ON DELETE action
    // (worlds-delete.ts:49-55).
    await trx.deleteFrom("travel_route_stops",).where("location_id", "=", locId,).execute();

    // Actor positions reference locations with no ON DELETE action
    // (worlds-delete.ts:60-69).
    await trx
      .deleteFrom("actor_locations",)
      .where((eb,) =>
        eb.or([
          eb("physical_location_id", "=", locId,),
          eb("spatial_location_id", "=", locId,),
        ],)
      )
      .execute();

    // Chats survive but lose their location binding (worlds-delete.ts:72-80).
    // chats.current_location_id names a unique location id, so no world_id
    // predicate is needed — matching the reference teardown.
    await trx
      .updateTable("chats",)
      .set({ current_location_id: null, },)
      .where("current_location_id", "=", locId,)
      .execute();

    // Nested locations: release children before deleting the parent
    // (worlds-delete.ts:88-96).
    await trx
      .updateTable("locations",)
      .set({ parent_location_id: null, },)
      .where("parent_location_id", "=", locId,)
      .execute();

    // Historical logs keep their rows but lose the location binding
    // (worlds-delete.ts:98-104).
    await trx
      .updateTable("interaction_logs",)
      .set({ location_id: null, },)
      .where("location_id", "=", locId,)
      .execute();

    // World-scoped rows whose location ref is nullable: worlds-delete removes
    // the rows because the whole world is gone; a single-location delete
    // releases the reference so state/items/quests survive.
    await trx.updateTable("npc_states",).set({ location_id: null, },).where("location_id", "=", locId,).execute();
    await trx.updateTable("world_items",).set({ location_id: null, },).where("location_id", "=", locId,).execute();
    await trx.updateTable("quests",).set({ time_location_id: null, },).where("time_location_id", "=", locId,).execute();

    await trx.deleteFrom("locations",).where("id", "=", locId,).where("world_id", "=", worldId,).execute();
    return jsonNoContent();
  },);
}

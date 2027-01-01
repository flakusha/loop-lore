// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../../db";
import { safeJsonParse, } from "../../../utils";

/**
 * Get the write-validated connections of a location for pathfinding
 * @param db
 * @param locationId
 * @returns {Promise<string[]>}
 */
export async function getLocationConnections(db: Kysely<DB>, locationId: string,): Promise<string[]> {
  const location = await db
    .selectFrom("locations",)
    .select(["world_id", "connections",],)
    .where("id", "=", locationId,)
    .executeTakeFirst();

  if (!location) { return []; }

  const parsed = safeJsonParse<string[]>(location.connections,);
  if (!parsed.ok || !Array.isArray(parsed.value,)) { return []; }

  const ids = parsed.value.filter((id,) => typeof id === "string");
  if (ids.length === 0) { return []; }

  // Deterministic order: the wander/flee leaves index into this array with
  // the seeded tick rng, so sorting by location id keeps the old
  // location_states (location_id, id) replay contract. Self and cross-world
  // ids are dropped here so a legacy blob cannot neighbor a location.
  const connected = await db
    .selectFrom("locations",)
    .select("id",)
    .where("world_id", "=", location.world_id,)
    .where("id", "in", ids,)
    .where("id", "!=", locationId,)
    .orderBy("id",)
    .execute();

  return connected.map((row,) => row.id);
}

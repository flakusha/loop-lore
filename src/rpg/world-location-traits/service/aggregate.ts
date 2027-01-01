// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import type { LocationTraitRow, WorldTraitRow, } from "./types";

/**
 * Get all world and location traits for a single actor
 * @param db
 * @param actorId
 * @returns {Promise<{ worldTraits: WorldTraitRow[]; locationTraits: LocationTraitRow[]; }>}
 */
export async function getAllTraitsForActor(
  db: Kysely<DB>,
  actorId: string,
): Promise<{
  worldTraits: WorldTraitRow[];
  locationTraits: LocationTraitRow[];
}> {
  const worldTraits = (await db
    .selectFrom("character_world_traits",)
    .selectAll()
    .where("actor_id", "=", actorId,)
    .execute()) as WorldTraitRow[];

  const locationTraits = (await db
    .selectFrom("character_location_traits",)
    .selectAll()
    .where("actor_id", "=", actorId,)
    .execute()) as LocationTraitRow[];

  return { worldTraits, locationTraits, };
}

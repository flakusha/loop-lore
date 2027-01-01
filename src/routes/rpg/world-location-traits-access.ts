// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Actor ownership gate for by-id world/location trait rows.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { notFoundResponse, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { requireNsfwActorAccess, } from "../nsfw/shared";
import { requireWorldOwner, } from "../worlds/access";

/**
 * Resolve the actor and world owning a by-id trait so PUT/DELETE get the same
 * actor + world-owner gates as the list/create routes.
 * @param database - database handle used for the trait and actor lookups.
 * @param table
 * @param id
 * @param ctx
 * @returns the userId, or a 404/401/403 response
 */
export async function requireTraitActorAccess(
  database: Kysely<DB>,
  table: "character_world_traits" | "character_location_traits",
  id: string,
  ctx: unknown,
): Promise<string | Response> {
  const row = table === "character_world_traits"
    ? await database
      .selectFrom("character_world_traits",)
      .select(["actor_id", "world_id",],)
      .where("id", "=", id,)
      .executeTakeFirst()
    : await database
      .selectFrom("character_location_traits",)
      .innerJoin("locations", "locations.id", "character_location_traits.location_id",)
      .select(["character_location_traits.actor_id", "locations.world_id",],)
      .where("character_location_traits.id", "=", id,)
      .executeTakeFirst();

  if (!row) { return notFoundResponse("Trait",); }
  const auth = requestAuth(ctx,);
  const userId = await requireNsfwActorAccess(database, row.actor_id, auth,);
  if (typeof userId !== "string") { return userId; }
  const denied = await requireWorldOwner(database, row.world_id, userId, auth.userRole,);
  if (denied) { return denied; }
  return userId;
}

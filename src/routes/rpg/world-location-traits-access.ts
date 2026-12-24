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

/**
 * Resolve the actor owning a by-id trait so PUT/DELETE get the same
 * ownership gate as the list/create routes, which carry an actor id.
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
  const row = await database
    .selectFrom(table,)
    .select("actor_id",)
    .where("id", "=", id,)
    .executeTakeFirst();

  if (!row) { return notFoundResponse("Trait",); }
  return requireNsfwActorAccess(
    database,
    row.actor_id,
    requestAuth(ctx,),
  );
}

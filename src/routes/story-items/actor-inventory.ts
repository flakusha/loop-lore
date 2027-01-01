// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Actor World Items Route
 *
 * GET /api/v1/actors/:actorId/world-items — read-only list of the world item
 * instances an actor owns through `world_items.owner_actor_id` (pickups, loot,
 * quest rewards), which the flat `actor_items` CRUD cannot see.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { getActorInventory, } from "../../story/items/actor-inventory";
import { ErrorResponse, Id, } from "../../validation/schemas";
import { resolveActorAccess, } from "../actor-access";
import { jsonResponse, } from "../http-utils";
import { withOwnerAuth, } from "../http-utils/auth-narrowing";

const ActorWorldItemResponse = t.Object({
  worldItemId: t.String(),
  itemId: t.String(),
  name: t.String(),
  description: t.String(),
  category: t.String(),
  rarity: t.String(),
  quantity: t.Number(),
  properties: t.Record(t.String(), t.Unknown(),),
  worldId: t.Optional(t.String(),),
  isActive: t.Optional(t.Boolean(),),
  currentDurability: t.Optional(t.Union([t.Number(), t.Null(),],),),
  maxDurability: t.Optional(t.Union([t.Number(), t.Null(),],),),
  value: t.Number(),
  weight: t.Number(),
  visibility: t.String(),
},);

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function actorInventoryRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "story-items-actor-inventory", },)
    .get(`${prefix}/actors/:actorId/world-items`, async (ctx,) => {
      return withOwnerAuth(
        ctx,
        (userId,) => resolveActorAccess(database, ctx.params.actorId, userId,),
        async () => jsonResponse(await getActorInventory({ db: database, }, ctx.params.actorId,),),
      );
    }, {
      params: t.Object({ actorId: Id, },),
      response: {
        200: t.Array(ActorWorldItemResponse,),
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
      },
      detail: {
        summary: "List actor world items",
        description: "List the world item instances owned by an actor (pickups, loot, quest rewards).",
        tags: ["Actor Items",],
      },
    },);
}

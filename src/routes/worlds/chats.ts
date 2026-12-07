// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { can, } from "../../users/permissions";
import { unauthorized, } from "../../validation/middleware";
import { extractAuth, jsonResponse, routeSpec, } from "../http-utils";
import { requireWorldAccess, } from "./access";
import type { HandleOpts, } from "./types";

/**
 * List chats in a world the user participates in, optionally filtered by
 * location — the grouped enumeration that powers the world channel tree.
 * In a chat-only world, `chats.current_location_id` is the static channel
 * binding; the frontend groups the returned rows by location.
 * @param database
 * @param worldId
 * @param userId
 * @param userRole
 * @param locationId
 */
async function handleListWorldChats(
  database: Kysely<DB>,
  worldId: string,
  userId: string | null,
  userRole: string | null,
  locationId: string | null,
) {
  const worldErr = await requireWorldAccess(database, worldId, userId, userRole,);
  if (worldErr) { return worldErr; }
  if (!userId) { return unauthorized(); }

  let query = database
    .selectFrom("chats",)
    .leftJoin("locations", "locations.id", "chats.current_location_id",)
    .select([
      "chats.id",
      "chats.name",
      "chats.current_location_id",
      "chats.updated_at",
      "locations.name as location_name",
    ],)
    .where("chats.world_id", "=", worldId,)
    .where("chats.is_pinned", "!=", "archived",)
    .where(
      "chats.id",
      "in",
      database
        .selectFrom("chat_participants",)
        .select("chat_id",)
        .where("actor_id", "=", userId,),
    );

  if (!can(userRole, "admin.chat",)) {
    query = query.where(({ not, exists, selectFrom, ref, },) =>
      not(
        exists(
          selectFrom("moderation_actions",)
            .select("moderation_actions.id",)
            .where("moderation_actions.target_user_id", "=", userId,)
            .where("moderation_actions.deleted_at", "is", null,)
            .where("moderation_actions.action_type", "in", ["ban", "block",],)
            .where((mb,) =>
              mb.or([
                mb("moderation_actions.scope", "=", "global",),
                mb.and([
                  mb("moderation_actions.scope", "=", "chat",),
                  mb("moderation_actions.scope_id", "=", ref("chats.id",),),
                ],),
              ],)
            )
            .where((mb,) =>
              mb.or([
                mb("moderation_actions.expires_at", "is", null,),
                mb("moderation_actions.expires_at", ">", new Date().toISOString(),),
              ],)
            ),
        ),
      )
    );
  }

  if (locationId) {
    query = query.where("chats.current_location_id", "=", locationId,);
  }

  const chats = await query.orderBy("chats.updated_at", "desc",).execute();
  return jsonResponse({ data: chats, },);
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { worlds: { ":worldId": { ...; }; }; }; }, { ...; }, { ...; }>}
 */
export function chatsRoutes(opts: HandleOpts, prefix = "/api",) {
  const { database, } = opts;

  return new Elysia({ name: "worlds-chats", },)
    .get(
      `${prefix}/worlds/:worldId/chats`,
      async (ctx: any,) => {
        const { userId, userRole, } = extractAuth(ctx,);
        const locationId = (ctx.query?.locationId as string | undefined) ?? null;
        return handleListWorldChats(database, ctx.params.worldId as string, userId, userRole, locationId,);
      },
      {
        params: t.Object({ worldId: t.String(), },),
        query: t.Optional(t.Object({ locationId: t.Optional(t.String(),), },),),
        ...routeSpec({
          response: {
            200: t.Object({ data: t.Array(t.Any(),), },),
          },
          summary: "List world chats",
          description:
            "List chats in a world the user participates in, optionally filtered by location (world channel tree).",
          tags: ["Worlds", "Chats",],
        },),
      },
    );
}

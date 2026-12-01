// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, } from "elysia";
import { ChatVisibility, } from "../../db/enums";
import { WorldVisibility, } from "../../db/enums-story";
import { can, } from "../../users/permissions";
import { jsonPaginated, requireUserId, } from "../http-utils";
import { log, } from "./log";
import { type HandlerOpts, JoinableQuery, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { joinable: { ...; }; }; }; }, { ...; }, { ...; }>}
 */
export function joinableRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "chat-membership-joinable", },)
      // ── Discover joinable chats ───────────────────────────────
      .get(
        `${prefix}/chats/joinable`,
        async (ctx: any,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          const query = ctx.query as typeof JoinableQuery.static;
          const limit = query.limit ?? 20;
          const offset = query.offset ?? 0;

          // Find chats where:
          // 1. Chat has a world_id (world-linked chats are discoverable)
          // 2. Chat is PUBLIC (private chats must not be enumerable)
          // 3. User is NOT already a participant
          let qb = database
            .selectFrom("chats",)
            .innerJoin("chat_participants", "chat_participants.chat_id", "chats.id",)
            .select([
              "chats.id as chatId",
              "chats.name as chatName",
              "chats.type as chatType",
              "chats.mode as chatMode",
              "chats.world_id as worldId",
              "chats.updated_at as lastActiveAt",
              database.fn.count<number>("chat_participants.actor_id",).as("participantCount",),
            ],)
            .where("chats.world_id", "is not", null,)
            .where("chats.visibility", "=", ChatVisibility.Public,)
            .groupBy("chats.id",);

          // Exclude chats user is already in
          const userChatIds = database
            .selectFrom("chat_participants",)
            .select("chat_id",)
            .where("actor_id", "=", userId,);

          qb = qb.where("chats.id", "not in", userChatIds,);

          // World filter
          if (query.world) {
            qb = qb.where("chats.world_id", "=", query.world,);
          }

          // Location filter
          if (query.location) {
            qb = qb.where("chats.current_location_id", "=", query.location,);
          }

          // Restrict to worlds the caller can access: worlds they own, public
          // worlds, worlds they are a member of — or, for admins (`admin.chat`),
          // every world. Mirrors the world-access check in `join.ts`.
          const userRole = ctx.userRole as string | null;
          if (!can(userRole, "admin.chat",)) {
            const accessibleWorlds = database
              .selectFrom("worlds",)
              .select("worlds.id",)
              .where((eb,) =>
                eb.or([
                  eb("worlds.owner_id", "=", userId,),
                  eb("worlds.visibility", "=", WorldVisibility.Public,),
                  eb.exists(
                    eb
                      .selectFrom("world_members",)
                      .select("world_members.world_id",)
                      .whereRef("world_members.world_id", "=", "worlds.id",)
                      .where("world_members.actor_id", "=", userId,),
                  ),
                ],)
              );

            qb = qb.where("chats.world_id", "in", accessibleWorlds,);
          }

          const results = await qb
            .orderBy("chats.updated_at", "desc",)
            .limit(limit,)
            .offset(offset,)
            .execute();

          log().info("Joinable chats", { world: query.world, location: query.location, resultCount: results.length, },);

          return jsonPaginated({
            data: results,
            total: results.length,
            page: Math.floor(offset / limit,) + 1,
            pageSize: limit,
          },);
        },
        { query: JoinableQuery, },
      )
  );
}

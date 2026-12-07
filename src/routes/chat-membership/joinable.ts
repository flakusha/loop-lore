// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type Context, Elysia, } from "elysia";
import { ChatVisibility, } from "../../db/enums";
import { WorldVisibility, } from "../../db/enums-story";
import { can, } from "../../users/permissions";
import { jsonError, jsonPaginated, requireUserId, } from "../http-utils";
import { log, } from "./log";
import { type HandlerOpts, JoinableQuery, NearbyQuery, } from "./types";

type Ctx = Context & { userId: string | null; userRole: string | null };

type Database = HandlerOpts["database"];

/** Worlds the caller may browse: owned, public, or joined; admins see all. */
function accessibleWorlds(database: Database, userId: string,) {
  return database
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
}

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
            qb = qb.where("chats.world_id", "in", accessibleWorlds(database, userId,),);
            qb = qb.where(({ not, exists, selectFrom, ref, },) =>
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

          const countRow = await database
            .selectFrom(qb.clearOrderBy().clearLimit().clearOffset().as("filtered",),)
            .select((eb,) => eb.fn.countAll<number>().as("total",)).executeTakeFirst();

          const results = await qb
            .orderBy("chats.updated_at", "desc",)
            .limit(limit,)
            .offset(offset,)
            .execute();

          log().info("Joinable chats", { world: query.world, location: query.location, resultCount: results.length, },);

          return jsonPaginated({
            data: results,
            total: countRow?.total ?? 0,
            page: Math.floor(offset / limit,) + 1,
            pageSize: limit,
          },);
        },
        { query: JoinableQuery, },
      )
      // ── Discover nearby actors with joinable chats ──────────
      .get(
        `${prefix}/chats/joinable/nearby`,
        async (ctx,) => {
          const auth = ctx as unknown as Ctx;
          const userId = requireUserId(auth,);
          if (typeof userId !== "string") { return userId; }

          const query = ctx.query as typeof NearbyQuery.static;
          const radius = query.radius ?? 10;
          const limit = query.limit ?? 20;
          const offset = query.offset ?? 0;

          const anchor = await database
            .selectFrom("locations",)
            .select(["id", "world_id", "coord_x", "coord_y", "coord_z",],)
            .where("id", "=", query.location,)
            .executeTakeFirst();

          if (!anchor) {
            return jsonError({ message: "Location not found", status: 404, },);
          }

          // Locations without world coordinates only match actors at that same location.
          const hasCoords = anchor.coord_x !== null && anchor.coord_y !== null && anchor.coord_z !== null;
          let candidatesQb = database
            .selectFrom("actor_locations",)
            .innerJoin("locations", "locations.id", "actor_locations.spatial_location_id",)
            .select([
              "actor_locations.actor_id as actorId",
              "actor_locations.spatial_location_id as locationId",
              "locations.coord_x as coordX",
              "locations.coord_y as coordY",
              "locations.coord_z as coordZ",
            ],)
            .where("actor_locations.actor_id", "!=", userId,)
            .where("locations.world_id", "=", anchor.world_id,);

          if (hasCoords) {
            candidatesQb = candidatesQb
              .where("locations.coord_x", "is not", null,)
              .where("locations.coord_y", "is not", null,)
              .where("locations.coord_z", "is not", null,);
          } else {
            candidatesQb = candidatesQb.where("actor_locations.spatial_location_id", "=", anchor.id,);
          }

          const candidates = await candidatesQb.execute();
          const nearby = candidates
            .map((row,) => ({
              actorId: row.actorId,
              locationId: row.locationId,
              distance: hasCoords
                ? Math.hypot(
                  (row.coordX as number) - (anchor.coord_x as number),
                  (row.coordY as number) - (anchor.coord_y as number),
                  (row.coordZ as number) - (anchor.coord_z as number),
                )
                : 0,
            }))
            .filter((row,) => row.distance <= radius)
            .sort((a, b,) => a.distance - b.distance || a.actorId.localeCompare(b.actorId,));

          if (nearby.length === 0) {
            return jsonPaginated({ data: [], total: 0, page: Math.floor(offset / limit,) + 1, pageSize: limit, },);
          }

          // Keep the exact-location route's public-chat and world-access gates.
          const userChatIds = database
            .selectFrom("chat_participants",)
            .select("chat_id",)
            .where("actor_id", "=", userId,);

          let chatQb = database
            .selectFrom("chat_participants",)
            .innerJoin("chats", "chats.id", "chat_participants.chat_id",)
            .select([
              "chat_participants.actor_id as actorId",
              "chats.id as chatId",
              "chats.name as chatName",
              "chats.updated_at as lastActiveAt",
            ],)
            .where("chat_participants.actor_id", "in", nearby.map((n,) => n.actorId),)
            .where("chats.world_id", "=", anchor.world_id,)
            .where("chats.visibility", "=", ChatVisibility.Public,)
            .where("chats.id", "not in", userChatIds,);

          if (!can(auth.userRole, "admin.chat",)) {
            chatQb = chatQb.where("chats.world_id", "in", accessibleWorlds(database, userId,),);
            chatQb = chatQb.where(({ not, exists, selectFrom, ref, },) =>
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

          const chatsByActor = new Map<
            string,
            Array<{ chatId: string; chatName: string; lastActiveAt: string }>
          >();

          for (const row of await chatQb.execute()) {
            const chats = chatsByActor.get(row.actorId,) ?? [];
            chats.push({
              chatId: row.chatId,
              chatName: row.chatName,
              lastActiveAt: row.lastActiveAt,
            },);

            chatsByActor.set(row.actorId, chats,);
          }

          const matched = nearby.filter((row,) => chatsByActor.has(row.actorId,));
          const results = matched.slice(offset, offset + limit,).map((row,) => ({
            actorId: row.actorId,
            locationId: row.locationId,
            distance: Math.round(row.distance * 100,) / 100,
            chats: chatsByActor.get(row.actorId,)!,
          }));

          log().info("Nearby joinable actors", { location: query.location, radius, resultCount: results.length, },);
          return jsonPaginated({
            data: results,
            total: matched.length,
            page: Math.floor(offset / limit,) + 1,
            pageSize: limit,
          },);
        },
        { query: NearbyQuery, },
      )
  );
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { getLocationHistory, } from "../../chat/service";
import { getModerationBlock, } from "../../chat/service/access";
import { ChatParticipantRole, ChatVisibility, } from "../../db/enums";
import { WorldVisibility, } from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import { can, } from "../../users/permissions";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { forbiddenResponse as forbidden, jsonCreated, jsonError, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { log, } from "./log";
import type { HandlerOpts, } from "./types";

/**
 * Outcome of the join gate.
 */
interface JoinGate {
  /** Rejection reason (403), or null when the join may proceed. */
  reason: string | null;
  /** The caller is already a participant (400 on a redundant join). */
  alreadyParticipant: boolean;
}

/**
 * Who may join a chat.
 *
 * Owners (`chat_owners`) and participants (`chat_participants`) already hold
 * chat access — see `checkChatAccess` — so they are never blocked here. Any
 * other caller may only join a PUBLIC chat, and only when that chat lives in
 * a world the caller can access (world owner/admin, public world, or world
 * member). A private chat stays closed: joining grants participant read
 * access to every message of the chat.
 * @param database
 * @param chatId
 * @param worldId the chat's world (a join requires a world-linked chat)
 * @param visibility the chat's `chats.visibility`
 * @param userId the joining user
 * @param userRole the joining user's role
 * @returns {Promise<JoinGate>}
 */
async function checkJoinGate(
  database: Kysely<DB>,
  chatId: string,
  worldId: string,
  visibility: string,
  userId: string,
  userRole: string | null,
): Promise<JoinGate> {
  const owner = await database
    .selectFrom("chat_owners",)
    .select("user_id",)
    .where("chat_id", "=", chatId,)
    .where("user_id", "=", userId,)
    .executeTakeFirst();

  const participant = await database
    .selectFrom("chat_participants",)
    .select("chat_id",)
    .where("chat_id", "=", chatId,)
    .where("actor_id", "=", userId,)
    .executeTakeFirst();

  const moderation = await getModerationBlock(database, chatId, userId,);
  if (moderation) {
    return {
      reason: moderation === "ban" ? "User is banned" : "User is blocked",
      alreadyParticipant: participant !== undefined,
    };
  }

  if (owner || participant) {
    return { reason: null, alreadyParticipant: participant !== undefined, };
  }

  // Check user can access the chat's world (owner/admin, public, or world member)
  const world = await database
    .selectFrom("worlds",)
    .select(["owner_id", "visibility",],)
    .where("id", "=", worldId,)
    .executeTakeFirst();

  const isOwnerOrAdmin = world !== undefined &&
    (world.owner_id === userId || can(userRole, "admin.chat",));

  const isPublicWorld = world?.visibility === WorldVisibility.Public;
  if (!isOwnerOrAdmin && !isPublicWorld) {
    const member = await database
      .selectFrom("world_members",)
      .select("actor_id",)
      .where("world_id", "=", worldId,)
      .where("actor_id", "=", userId,)
      .executeTakeFirst();

    if (!member) {
      return { reason: "You are not a member of this world", alreadyParticipant: false, };
    }
  }

  // Private (and unlisted) chats are closed to non-members.
  if (visibility !== ChatVisibility.Public) {
    return { reason: "This chat is private", alreadyParticipant: false, };
  }

  return { reason: null, alreadyParticipant: false, };
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { join: { ...; }; }; }; }; }, { ...; }, { ...; }>}
 */
export function joinRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "chat-membership-join", },)
      // ── Join a chat ──────────────────────────────────────────
      .post(
        `${prefix}/chats/:id/join`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          const chatId = (ctx.params as { id: string }).id;

          // Check chat exists and is world-linked (joinable)
          const chatWorld = await database
            .selectFrom("chats",)
            .select(["world_id", "visibility",],)
            .where("id", "=", chatId,)
            .executeTakeFirst();

          if (!chatWorld?.world_id) {
            return jsonError({ message: "Chat is not joinable — no world assigned", status: 400, },);
          }

          const userRole = requestAuth(ctx,).userRole;

          const gate = await checkJoinGate(
            database,
            chatId,
            chatWorld.world_id,
            chatWorld.visibility,
            userId,
            userRole,
          );

          if (gate.reason) {
            return forbidden(gate.reason,);
          }

          // Check user is not already a participant
          if (gate.alreadyParticipant) {
            return jsonError({ message: "Already a participant in this chat", status: 400, },);
          }

          // Add user as participant
          await database
            .insertInto("chat_participants",)
            .values({
              chat_id: chatId,
              actor_id: userId,
              role_in_chat: ChatParticipantRole.Member,
              joined_at: new Date().toISOString(),
            },)
            .execute();

          log().info("User joined chat", { chatId, userId, },);

          const chat = await database
            .selectFrom("chats",)
            .select(["name", "current_location_id", "world_id",],)
            .where("id", "=", chatId,)
            .executeTakeFirst();

          let location: { id: string; name: string } | null = null;

          if (chat?.current_location_id) {
            const row = await database
              .selectFrom("locations",)
              .select(["id", "name",],)
              .where("id", "=", chat.current_location_id,)
              .where("world_id", "=", chat.world_id,)
              .executeTakeFirst();

            if (row) {
              location = { id: row.id, name: row.name, };
            }
          }

          let recentLocationEvents: Array<{
            id: string;
            fromLocationId: string | null;
            toLocationId: string | null;
            sectionId: string | null;
            source: string;
            createdAt: string;
          }> = [];

          if (location) {
            try {
              const history = await getLocationHistory(database, chatId,);

              recentLocationEvents = history.slice(-10,).map((event,) => ({
                id: event.id,
                fromLocationId: event.fromLocationId,
                toLocationId: event.toLocationId,
                sectionId: event.sectionId,
                source: event.source,
                createdAt: event.createdAt,
              }));
            } catch {
              recentLocationEvents = [];
            }
          }

          return jsonCreated({
            chatId,
            joined: true,
            chatTitle: chat?.name ?? null,
            location,
            recentLocationEvents,
          },);
        },
        {
          params: t.Object({ id: t.String({ format: "uuid", },), },),
          response: {
            201: SuccessResponse,
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
          },
        },
      )
  );
}

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat Invite Routes
 *
 *   POST   /api/chats/:id/invites            — create an invite (owner/admin)
 *   GET    /api/chats/:id/invites            — list a chat's invites (owner/admin)
 *   DELETE /api/chats/:id/invites/:inviteId  — revoke an invite (owner/admin)
 *   POST   /api/invites/:code/join           — join a chat by redeeming a code (any authed user)
 *
 * Join mechanics: redeeming a code adds the authenticated user's actor to the
 * chat as a participant (role "member"), granting access via checkChatAccess.
 * If the chat is encrypted (standard), encryption keys are distributed to the
 * new participant (mirroring the existing POST /api/chats/:id/participants flow).
 *
 * The route shape is shared with world invites in `./invite-routes`.
 *
 * See .plan/tickets/TASK-invite-code-generation.md and .plan/tickets/TASK-join-flow-mechanics.md.
 */
import { t, } from "elysia";
import type { Kysely, } from "kysely";
import {
  createInvite,
  listInvites,
  redeemInvite,
  revokeInvite,
} from "../chat/invites";
import { isChatOwner, } from "../chat/service";
import type { DB, } from "../db/schema";
import { getLogger, type Logger, } from "../logger";
import { can, } from "../users/permissions";
import {
  ErrorResponse,
  InviteChatParams,
  InviteCreateBody,
  InviteJoinParams,
  InviteParams,
  InviteSchema,
  SuccessResponse,
} from "../validation/schemas";
import type { HandlerOpts, } from "./http-utils/handler-context";
import { inviteRoutes, } from "./invite-routes";

/** */
function log(): Logger {
  return getLogger().child({ module: "invites", },);
}

/**
 * Distribute encryption keys when the joined chat is encrypted (non-fatal).
 * @param database
 * @param chatId
 * @param userId
 */
async function distributeKeysIfEncrypted(
  database: Kysely<DB>,
  chatId: string,
  userId: string,
): Promise<void> {
  const chat = await database
    .selectFrom("chats",)
    .select("encryption_level",)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  if (chat?.encryption_level === "standard") {
    try {
      const { distributeKeysOnJoin, } = await import("../crypto/key-distribution");
      await distributeKeysOnJoin(database, chatId, userId,);
    } catch (keyError) {
      log().warn("Failed to distribute keys on invite join (non-fatal)", {
        chatId,
        participantId: userId,
        error: String(keyError,),
      },);
    }
  }
}

/**
 * True if the user owns the chat (owners set) or is an admin.
 * Routes stay thin: existence + admin shape here, ownership in the service.
 * @param database
 * @param chatId
 * @param userId
 * @param userRole
 */
async function checkInviteAccess(
  database: Kysely<DB>,
  chatId: string,
  userId: string,
  userRole: string | null,
): Promise<boolean> {
  const chat = await database
    .selectFrom("chats",)
    .select("id",)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  return Boolean(chat,) && ((await isChatOwner(database, chatId, userId,)) || can(userRole, "admin.chat",));
}

/**
 * @param opts
 * @param prefix
 * @returns Elysia plugin with the chat invite endpoints
 */
export function invitesRoutes(opts: HandlerOpts, prefix = "/api",) {
  return inviteRoutes({
    cfg: {
      pluginName: "invites",
      logModule: "invites",
      label: "chat",
      notFoundMessage: "Chat not found",
      targetPath: `${prefix}/chats/:id/invites`,
      revokePath: `${prefix}/chats/:id/invites/:inviteId`,
      joinPath: `${prefix}/invites/:code/join`,
      targetId: (params,) => (params as { id: string }).id,
      hasAccess: checkInviteAccess,
      joinPermission: "chat.join",
      joinIdKey: "chatId",
      createBody: InviteCreateBody,
      create: async ({ database, targetId: chatId, userId, body, },) => {
        const result = await createInvite(database, {
          chatId,
          createdBy: userId,
          expiresAt: body.expiresAt ?? null,
          maxUses: body.maxUses ?? null,
        },);

        return result.ok ? { ok: true, value: result.value, } : { ok: false, error: result.error, };
      },
      list: (database, chatId,) => listInvites(database, chatId,),
      revoke: async ({ database, targetId: chatId, inviteId, },) => {
        const result = await revokeInvite(database, chatId, inviteId,);
        return result.ok ? { ok: true, } : { ok: false, error: result.error, };
      },
      redeem: async ({ database, code, userId, },) => {
        const outcome = await redeemInvite(database, { code, actorId: userId, },);
        return outcome.ok
          ? { ok: true, targetId: outcome.chatId, alreadyMember: outcome.alreadyMember, }
          : { ok: false, error: outcome.error, };
      },
      onJoined: distributeKeysIfEncrypted,
      createParams: InviteChatParams,
      listParams: InviteChatParams,
      revokeParams: InviteParams,
      joinParams: InviteJoinParams,
      createResponse: { 201: InviteSchema, 400: ErrorResponse, 401: ErrorResponse, 404: ErrorResponse, },
      listResponse: { 200: SuccessResponse, 401: ErrorResponse, 404: ErrorResponse, },
      revokeResponse: { 204: t.Void(), 401: ErrorResponse, 404: ErrorResponse, },
      joinResponse: {
        200: SuccessResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        410: ErrorResponse,
      },
    },
    opts,
  },);
}

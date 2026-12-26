// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { checkChatAccess, joinParty, leaveParty, } from "../../chat/service";
import { ChatParticipantRole, } from "../../db/enums";
import { notifyChatInvite, } from "../../notifications/service";
import {
  ChatIdParams,
  ChatParticipantParams,
  ChatParticipantRoleSchema,
  ChatParticipantUpdateBody,
  ErrorResponse,
  SuccessResponse,
} from "../../validation/schemas";
import { resolveActorAccess, } from "../actor-access";
import {
  HttpStatus,
  jsonCreated,
  jsonError,
  jsonNoContent,
  jsonResponse,
  notFoundResponse as notFound,
  requireUserId,
} from "../http-utils";
import { enforceAgeGate, enforceNsfwConsentGate, } from "../messages/guards";
import { requireChatManager, } from "./chat-manager-guard";
import { log, } from "./log";
import type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { participants: { ...; }; }; }; }; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function participantRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;

  return (
    new Elysia({ name: "chats-participants", },)
      .get(
        `${prefix}/chats/:id/participants`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = (ctx as { userRole?: string | null }).userRole as string | null;
          const id = (ctx.params as { id: string }).id;

          const access = await checkChatAccess(database, id, userId, userRole,);
          if (!access.ok) {
            return notFound("Chat not found",);
          }

          const participants = await database
            .selectFrom("chat_participants",)
            .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
            .select([
              "chat_participants.chat_id",
              "chat_participants.actor_id",
              "chat_participants.role_in_chat",
              "chat_participants.talkativity",
              "chat_participants.initiative",
              "chat_participants.joined_at",
              "chat_participants.last_read_message_id",
              "chat_participants.impersonate_actor_id",
              "chat_participants.persona_id",
              "actors.display_name",
              "actors.actor_type",
              // Group-chat per-actor avatar fallback: the actor row's base
              // portrait, so the FE resolves an author without emotion
              // variants to THAT actor's portrait (additive — existing
              // consumers ignore unknown fields).
              "actors.avatar_asset_id",
              // Actor kind for the member-grid facet: same `agent_type` the
              // picker's kind filter reads, so the member list can facet with
              // the shared filterActorsByKind helper (additive — existing
              // consumers ignore unknown fields).
              "actors.agent_type",
            ],)
            .where("chat_participants.chat_id", "=", id,)
            .execute();

          return jsonResponse(participants,);
        },
        { params: ChatIdParams, response: { 200: SuccessResponse, 401: ErrorResponse, 404: ErrorResponse, }, },
      )
      .post(
        `${prefix}/chats/:id/participants`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = (ctx as { userRole?: string | null }).userRole as string | null;
          const id = (ctx.params as { id: string }).id;
          const body = ctx.body as { actorId: string; role?: ChatParticipantRole };

          const denied = await requireChatManager(database, id, userId, userRole,);
          if (denied) { return denied; }

          // Trust boundary: the invited actor must exist and belong to the
          // inviter. Cross-user joins go through the invite-code flow
          // (`POST /api/invites/:code/join`), where the joiner consents.
          const owned = await resolveActorAccess(database, body.actorId, userId,);
          if (owned) { return owned; }
          const invited = await database
            .selectFrom("actors",)
            .select("user_id",)
            .where("id", "=", body.actorId,)
            .executeTakeFirst();

          // Age gate: fail-closed for participant-add (theme-5 send-time parity).
          const ageRejection = await enforceAgeGate(database, userId,);
          if (ageRejection) { return ageRejection; }

          // Same verdict as send, after ownership/actor resolution and before
          // any membership, key-distribution or invite side effect. The guard
          // skips the verdict entirely for non-NSFW chats/actors.
          const consentRejection = await enforceNsfwConsentGate({
            database,
            config,
            userId,
            chatId: id,
            actorId: body.actorId,
            surface: "participant_add",
          },);

          if (consentRejection) { return consentRejection; }

          const result = await joinParty(database, {
            chatId: id,
            actorId: body.actorId,
            role: body.role ?? ChatParticipantRole.Member,
          },);

          if ("code" in result) {
            const status = result.code === "not_found" ? HttpStatus.NotFound : HttpStatus.BadRequest;
            return jsonError(result.message, status, result.code as never,);
          }

          // Distribute encryption keys if chat is encrypted
          const chatRecord = await database
            .selectFrom("chats",)
            .select("encryption_level",)
            .where("id", "=", id,)
            .executeTakeFirst();

          if (chatRecord?.encryption_level === "standard") {
            try {
              const { distributeKeysOnJoin, } = await import("../../crypto/key-distribution");
              await distributeKeysOnJoin(database, id, body.actorId,);
              log().info("Distributed encryption keys to new participant", {
                chatId: id,
                participantId: body.actorId,
              },);
            } catch (keyError) {
              log().warn("Failed to distribute keys (non-fatal)", {
                chatId: id,
                participantId: body.actorId,
                error: String(keyError,),
              },);
            }
          }

          void notifyChatInvite(database, {
            chatId: id,
            invitedUserId: invited?.user_id ?? userId,
            inviterId: userId,
          },)
            // Notification failure is non-fatal — swallow.
            // eslint-disable-next-line @typescript-eslint/no-empty-function
            .catch(() => {},);

          return jsonCreated({ participant: result.participant, },);
        },
        {
          params: ChatIdParams,
          body: t.Object({
            actorId: t.String({ minLength: 1, },),
            role: t.Optional(ChatParticipantRoleSchema,),
          },),
          response: {
            201: SuccessResponse,
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
          },
        },
      )
      .put(
        `${prefix}/chats/:id/participants/:actorId`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = (ctx as { userRole?: string | null }).userRole as string | null;
          const { id, actorId, } = ctx.params as { id: string; actorId: string };
          const body = ctx.body as typeof ChatParticipantUpdateBody.static;

          const denied = await requireChatManager(database, id, userId, userRole,);
          if (denied) { return denied; }

          const updates: Record<string, unknown> = {};
          if (typeof body.talkativity === "number") {
            updates.talkativity = Math.min(10, Math.max(1, body.talkativity,),);
          }

          if (typeof body.initiative === "number") { updates.initiative = body.initiative; }
          if (typeof body.role === "string") { updates.role_in_chat = body.role; }

          if (Object.keys(updates,).length === 0) {
            return jsonError({ message: "No valid fields to update", status: HttpStatus.BadRequest, },);
          }

          const updated = await database
            .updateTable("chat_participants",)
            .set(updates,)
            .where("chat_id", "=", id,)
            .where("actor_id", "=", actorId,)
            .executeTakeFirst();

          if (Number(updated?.numUpdatedRows ?? 0,) === 0) {
            return notFound("Participant not found",);
          }

          return jsonResponse({ ok: true, },);
        },
        {
          params: ChatParticipantParams,
          body: ChatParticipantUpdateBody,
          response: { 200: SuccessResponse, 400: ErrorResponse, 401: ErrorResponse, 404: ErrorResponse, },
        },
      )
      .delete(
        `${prefix}/chats/:id/participants/:actorId`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = (ctx as { userRole?: string | null }).userRole as string | null;
          const { id, actorId, } = ctx.params as { id: string; actorId: string };

          const denied = await requireChatManager(database, id, userId, userRole,);
          if (denied) { return denied; }

          // The chat's encryption tier decides whether the leave rotates the
          // chat key (the `beforeRemove` hook below).
          const chatRecord = await database
            .selectFrom("chats",)
            .select("encryption_level",)
            .where("id", "=", id,)
            .executeTakeFirst();

          const result = await leaveParty(database, {
            chatId: id,
            actorId,
            beforeRemove: async () => {
              // Rotate the encryption key BEFORE the participant row is
              // removed (forward secrecy). A failed rotation aborts the
              // leave, so the participant row survives and the caller can
              // retry — the old order deleted the row first and answered
              // 500 after the removal had already taken effect, leaving
              // the removed member with the live key (BE-2).
              if (chatRecord?.encryption_level !== "standard") { return; }
              const { rotateKeyOnLeave, } = await import("../../crypto/key-distribution");
              await rotateKeyOnLeave(database, id, actorId,);
              log().info("Rotated encryption key after participant leave", {
                chatId: id,
                departedParticipantId: actorId,
              },);
            },
          },);

          if ("code" in result) {
            const status = result.code === "not_found" ? HttpStatus.NotFound : HttpStatus.BadRequest;
            return jsonError(result.message, status, result.code as never,);
          }

          return jsonNoContent();
        },
        {
          params: ChatParticipantParams,
          response: { 204: t.Void(), 400: ErrorResponse, 401: ErrorResponse, 404: ErrorResponse, },
        },
      )
  );
}

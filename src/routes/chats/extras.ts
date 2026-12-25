// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 271
// Cohesive chats-extras route table; response maps added by the 2026-12-25 wave.

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import {
  type ServiceError,
  updateAssistantImpersonation,
  updateImpersonation,
} from "../../chat/service";
import {
  type LocationChangeSource,
  recordLocationChange,
} from "../../chat/service/location-events";
import { ensureSectionForLocation, } from "../../chat/service/section-transition";
import type { DB, } from "../../db/schema";
import { isFastTravelLocked, } from "../../locations/fast-travel";
import { can, } from "../../users/permissions";
import {
  ChatIdParams,
  ChatImpersonateBody,
  ChatLocationUpdateBody,
  ChatMarkReadBody,
  ChatPersonaUpdateBody,
  ErrorResponse,
} from "../../validation/schemas";
import { autoSyncChatBackground, } from "../chat-backgrounds";
import {
  forbiddenResponse as forbidden,
  HttpStatus,
  jsonError,
  jsonResponse,
  notFoundResponse as notFound,
  requireUserId,
} from "../http-utils";
import { requireChatManager, } from "./chat-manager-guard";
import type { HandlerOpts, } from "./types";

/**
 * Shared transactional chat-location write behind PUT /chats/:id/location.
 * Battle-end writeback calls the same leg so the manager guard, world
 * binding, discovery gate, journey section and background sync stay single.
 * @param database db handle
 * @param params chat, caller, destination and event source
 * @returns HTTP response (200 on success)
 */
export async function writeChatLocation(
  database: Kysely<DB>,
  params: {
    chatId: string;
    userId: string;
    userRole: string | null;
    locationId: string | null;
    source?: LocationChangeSource;
  },
): Promise<Response> {
  const { chatId: id, userId, userRole, locationId, source = "manual", } = params;

  const denied = await requireChatManager(database, id, userId, userRole,);
  if (denied) { return denied; }

  const fullChat = await database
    .selectFrom("chats",)
    .selectAll()
    .where("id", "=", id,)
    .executeTakeFirst();

  if (!fullChat) { return notFound("Chat not found",); }

  if (!fullChat.world_id) {
    return jsonError({ message: "Chat has no world assigned", status: HttpStatus.BadRequest, },);
  }

  if (locationId === null) {
    await database.transaction().execute(async (tx,) => {
      await tx
        .updateTable("chats",)
        .set({ current_location_id: null, updated_at: new Date().toISOString(), },)
        .where("id", "=", id,)
        .execute();

      await recordLocationChange(tx, {
        chatId: id,
        fromLocationId: fullChat.current_location_id,
        toLocationId: null,
        source,
      },);
    },);

    return jsonResponse({ ok: true, current_location_id: null, },);
  }

  const location = await database
    .selectFrom("locations",)
    .select(["id", "name",],)
    .where("id", "=", locationId,)
    .where("world_id", "=", fullChat.world_id,)
    .executeTakeFirst();

  if (!location) { return notFound("Location not found in this world",); }

  // World owner / admin.world bypass, mirroring the adjacency travel hop.
  const worldRow = await database
    .selectFrom("worlds",)
    .select("owner_id",)
    .where("id", "=", fullChat.world_id,)
    .executeTakeFirst();

  const privileged = worldRow?.owner_id === userId || can(userRole, "admin.world",);
  if (
    await isFastTravelLocked(database, {
      worldId: fullChat.world_id,
      destinationId: locationId,
      userId,
      isPrivileged: privileged,
    },)
  ) {
    return forbidden("Destination locked — discover it first",);
  }

  await database.transaction().execute(async (tx,) => {
    await tx
      .updateTable("chats",)
      .set({ current_location_id: locationId, updated_at: new Date().toISOString(), },)
      .where("id", "=", id,)
      .execute();

    await recordLocationChange(tx, {
      chatId: id,
      fromLocationId: fullChat.current_location_id,
      toLocationId: locationId,
      source,
    },);

    // Multi-location spanning: the destination gets a journey section
    // (no-op when the latest section already covers it).
    await ensureSectionForLocation(tx, {
      chatId: id,
      locationId,
      label: location.name,
    },);

    // Location-scoped background auto-sync (additive; doesn't move the
    // single current_location_id link or any 401-guard logic).
    await autoSyncChatBackground(tx, id, locationId,);
  },);

  return jsonResponse({ ok: true, current_location_id: locationId, location_name: location.name, },);
}

/**
 * HTTP mapping for a refused impersonation write — shared by the user and
 * the assistant leg, so both answer with the same status and error code.
 * @param error the ServiceError returned by the impersonation service
 * @returns the error Response
 */
function impersonationErrorResponse(error: ServiceError,): Response {
  const status = error.code === "not_found"
    ? HttpStatus.NotFound
    : (error.code === "forbidden" ? HttpStatus.Forbidden : HttpStatus.BadRequest);

  return jsonError(error.message, status, error.code as never,);
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { location: { ...; }; }; }; }; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function extrasRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "chats-extras", },)
      .put(
        `${prefix}/chats/:id/location`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          return await writeChatLocation(database, {
            chatId: (ctx.params as { id: string }).id,
            userId,
            userRole: ((ctx as { userRole?: string | null }).userRole as string | null) ?? null,
            locationId: (ctx.body as typeof ChatLocationUpdateBody.static).locationId,
          },);
        },
        {
          body: ChatLocationUpdateBody,
          params: ChatIdParams,
          response: {
            200: t.Any(),
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
      .put(
        `${prefix}/chats/:id/persona`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const id = (ctx.params as { id: string }).id;
          const body = ctx.body as typeof ChatPersonaUpdateBody.static;

          // Any authenticated participant sets their OWN persona: the write is
          // keyed by (chat_id, actor_id = caller), so nobody edits another
          // participant row. A missing row answers 404 like updateImpersonation.
          const updated = await database
            .updateTable("chat_participants",)
            .set({ persona_id: body.personaId ?? null, },)
            .where("chat_id", "=", id,)
            .where("actor_id", "=", userId,)
            .executeTakeFirst();

          if (updated.numUpdatedRows === 0n) {
            return jsonError("You are not a participant of this chat", HttpStatus.NotFound, "not_found" as never,);
          }

          return jsonResponse({ ok: true, },);
        },
        {
          body: ChatPersonaUpdateBody,
          params: ChatIdParams,
          response: {
            200: t.Any(),
            401: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
      .put(
        `${prefix}/chats/:id/impersonate`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = (ctx as { userRole?: string | null }).userRole as string | null;
          const id = (ctx.params as { id: string }).id;
          const body = ctx.body as typeof ChatImpersonateBody.static;

          // The typed discriminator: a present, non-null `assistantActorId`
          // routes the write to the manager-only assistant leg; anything else
          // is the participant-self user leg, guarded by the service.
          let result: ServiceError | undefined;
          if (body.assistantActorId) {
            const denied = await requireChatManager(database, id, userId, userRole,);
            if (denied) { return denied; }
            result = await updateAssistantImpersonation(database, {
              chatId: id,
              assistant: { kind: "assistant", actorId: body.assistantActorId, },
              impersonateActorId: body.impersonateActorId ?? null,
              principalUserId: userId,
            },);
          } else {
            result = await updateImpersonation(database, id, userId, body.impersonateActorId ?? null,);
          }

          if (result && "code" in result) { return impersonationErrorResponse(result,); }

          return jsonResponse({ ok: true, },);
        },
        {
          body: ChatImpersonateBody,
          params: ChatIdParams,
          response: {
            200: t.Any(),
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
      .put(
        `${prefix}/chats/:id/mark-read`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const id = (ctx.params as { id: string }).id;
          const body = ctx.body as typeof ChatMarkReadBody.static;

          const participant = await database
            .selectFrom("chat_participants",)
            .select(["chat_id",],)
            .where("chat_id", "=", id,)
            .where("actor_id", "=", userId,)
            .executeTakeFirst();

          if (!participant) { return forbidden("Not a participant of this chat",); }

          const message = await database
            .selectFrom("messages",)
            .select(["id", "created_at",],)
            .where("id", "=", body.messageId,)
            .where("chat_id", "=", id,)
            .executeTakeFirst();

          if (!message) { return notFound("Message not found in this chat",); }

          // O(1) counter reset: last_read_created_at is the denormalized
          // read watermark the unread triggers compare against; the trigger
          // arms on messages keep incrementing only participants whose
          // watermark is older, so zeroing here plus the watermark is the
          // whole reset (migration 122).
          await database
            .updateTable("chat_participants",)
            .set({
              last_read_message_id: body.messageId,
              last_read_created_at: message.created_at,
              unread_count: 0,
            },)
            .where("chat_id", "=", id,)
            .where("actor_id", "=", userId,)
            .execute();

          return jsonResponse({ ok: true, },);
        },
        {
          body: ChatMarkReadBody,
          params: ChatIdParams,
          response: {
            200: t.Any(),
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
  );
}

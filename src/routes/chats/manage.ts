// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 285

import { Elysia, t, } from "elysia";
import {
  checkChatAccess,
  checkChatSettingsAccess,
  getChat,
  hardDeleteChat,
  migrateChat,
  updateChat,
} from "../../chat/service";
import { getOwnedTemplate, } from "../../generation/template-service";
import { jsonParseOr, } from "../../utils";
import {
  ChatIdParams,
  ChatMigrateBody,
  ChatRenameBody,
  ChatUpdateBody,
  ErrorResponse,
  SuccessResponse,
} from "../../validation/schemas";
import {
  extractAuth,
  forbiddenResponse as forbidden,
  HttpStatus,
  type HttpStatusCode,
  jsonCreated,
  jsonError,
  jsonNoContent,
  jsonResponse,
  notFoundResponse as notFound,
  requireUserId,
} from "../http-utils";
import { archiveRoutes, } from "./archive-routes";
import { convertToGroupRoutes, } from "./convert-to-group";
import { gmGuidanceRoutes, } from "./gm-guidance";
import { promptSectionsRoutes, } from "./prompt-sections";
import { promptTemplateRoutes, } from "./prompt-template";
import { turnSkipRoutes, } from "./turn-skip-routes";
import type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { migrate: { ...; }; }; }; }; } & ... 9 more ... & { ...; }, { ...; }, { ...; } & { ...; }>}
 */
export function manageRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "chats-manage", },)
      .post(
        `${prefix}/chats/:id/migrate`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = (ctx as { userRole?: string | null }).userRole as string | null;
          const id = (ctx.params as { id: string }).id;
          const body = ctx.body as typeof ChatMigrateBody.static;

          const access = await checkChatSettingsAccess(database, id, userId, userRole,);
          if (!access.ok) { return forbidden(); }

          const result = await migrateChat(database, id, {
            templateId: body.templateId,
            createdBy: userId,
            name: body.name,
            carry: body.carry,
          },);

          if ("code" in result) {
            const status = result.code === "not_found"
              ? HttpStatus.NotFound
              : (result.code === "forbidden" ? HttpStatus.Forbidden : HttpStatus.BadRequest);

            return jsonError(result.message, status, result.code,);
          }

          return jsonCreated({ newChatId: result.newChatId, sourceChatId: result.sourceChatId, },);
        },
        {
          body: ChatMigrateBody,
          params: ChatIdParams,
          response: {
            201: SuccessResponse,
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
          },
        },
      )
      .get(
        `${prefix}/chats/:id`,
        async (ctx,) => {
          // Guest-open read: public chats admit the synthetic guest tier
          // (userId null). Mutations below keep requireUserId.
          const { userId, userRole, } = extractAuth(ctx,);
          const id = (ctx.params as { id: string }).id;
          const access = await checkChatAccess(database, id, userId, userRole,);
          if (!access.ok) { return notFound(access.error.message,); }

          const result = await getChat(database, id,);
          if (!result) { return notFound("Chat not found",); }
          return jsonResponse({
            ...result.chat,
            participants: result.participants,
            character_id: result.characterId,
          },);
        },
        { params: ChatIdParams, response: { 200: SuccessResponse, 404: ErrorResponse, }, },
      )
      .put(
        `${prefix}/chats/:id`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = (ctx as { userRole?: string | null }).userRole as string | null;
          const id = (ctx.params as { id: string }).id;
          const body = ctx.body as typeof ChatUpdateBody.static;

          const access = await checkChatSettingsAccess(database, id, userId, userRole,);
          if (!access.ok) { return forbidden(); }

          // Only pass key-mechanic fields when the client explicitly sent them —
          // Elysia defaults optional enums (mode → "direct", turnStrategy →
          // "round_robin", and inside gmConfig assistantRole → "off", type →
          // "llm"), which would otherwise trip the online immutability guard.
          // gmConfig is a mixed blob: use the raw sub-key set for the guard so
          // schema-injected defaults are not mistaken for GM-execution edits.
          let rawBody: Record<string, unknown> = {};
          const rawText = (ctx as { rawBodyText?: string }).rawBodyText;
          if (rawText) {
            rawBody = jsonParseOr(rawText, {},);
          }

          const hasExplicit = (key: string,) => key in rawBody;
          const rawGmConfig = rawBody.gmConfig;

          if (body.promptTemplateId) {
            const ownedTemplate = await getOwnedTemplate(database, body.promptTemplateId, userId,);
            if (!ownedTemplate) { return jsonError("Template not found", HttpStatus.BadRequest,); }
          }

          const result = await updateChat(database, id, {
            name: body.name,
            mode: hasExplicit("mode",) ? body.mode : undefined,
            turnStrategy: hasExplicit("turnStrategy",) ? body.turnStrategy : undefined,
            worldId: hasExplicit("worldId",) ? body.worldId : undefined,
            isPinned: body.isPinned,
            isPaused: body.isPaused,
            freezePanel: body.freezePanel,
            gmConfig: rawGmConfig && typeof rawGmConfig === "object"
              ? rawGmConfig as typeof body.gmConfig
              : undefined,
            renderingOverride: hasExplicit("renderingOverride",) ? body.renderingOverride : undefined,
            thinkingVisibility: body.thinkingVisibility,
            promptOverride: hasExplicit("promptOverride",) ? body.promptOverride : undefined,
            promptTemplateId: hasExplicit("promptTemplateId",) ? body.promptTemplateId : undefined,
            authorNote: hasExplicit("authorNote",) ? body.authorNote : undefined,
            quickReplies: hasExplicit("quickReplies",) ? body.quickReplies : undefined,
            outputStylePreset: hasExplicit("outputStylePreset",) ? body.outputStylePreset : undefined,
            customInstructions: hasExplicit("customInstructions",) ? body.customInstructions : undefined,
            autonomyConfig: hasExplicit("autonomyConfig",) ? body.autonomyConfig : undefined,
            streaming: hasExplicit("streaming",) ? body.streaming : undefined,
            chatPin: hasExplicit("chatPin",) ? body.chatPin : undefined,
            userRole,
          },);

          if ("code" in result) {
            const statusMap: Record<string, HttpStatusCode> = {
              not_found: HttpStatus.NotFound,
              forbidden: HttpStatus.Forbidden,
              key_mechanic_conflict: HttpStatus.Conflict,
            };

            const status = statusMap[result.code] ?? HttpStatus.BadRequest;
            if (result.code === "key_mechanic_conflict") {
              return jsonError({
                message: result.message,
                status,
                code: result.code,
                data: {
                  fields: result.details.fields,
                  migrateEndpoint: `/api/v1/chats/${id}/migrate`,
                },
              },);
            }

            return jsonError(result.message, status, result.code,);
          }

          return jsonResponse({ ok: true, },);
        },
        {
          body: ChatUpdateBody,
          params: ChatIdParams,
          response: {
            200: SuccessResponse,
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            409: ErrorResponse,
          },
        },
      )
      .post(
        `${prefix}/chats/:id/rename`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = (ctx as { userRole?: string | null }).userRole as string | null;
          const id = (ctx.params as { id: string }).id;
          const body = ctx.body as typeof ChatRenameBody.static;

          const access = await checkChatSettingsAccess(database, id, userId, userRole,);
          if (!access.ok) {
            const status = access.error.code === "not_found"
              ? HttpStatus.NotFound
              : HttpStatus.Forbidden;

            return jsonError(access.error.message, status, access.error.code as never,);
          }

          // Validate name length (1-60 characters)
          if (!body.name || body.name.length === 0 || body.name.length > 60) {
            return jsonError("Chat name must be 1-60 characters", HttpStatus.BadRequest, "validation_error",);
          }

          // Check for duplicate name among user's chats
          const existing = await database
            .selectFrom("chats",)
            .select("id",)
            .where("created_by", "=", userId,)
            .where("name", "=", body.name,)
            .where("id", "!=", id,)
            .executeTakeFirst();

          if (existing) {
            return jsonError(
              "A chat with this name is already in use",
              HttpStatus.BadRequest,
              "duplicate_name",
            );
          }

          // Update name and name_source
          const updated = await database
            .updateTable("chats",)
            .set({
              name: body.name,
              name_source: body.name_source ?? null,
            },)
            .where("id", "=", id,)
            .executeTakeFirst();

          if (Number(updated?.numUpdatedRows ?? 0,) === 0) {
            return notFound("Chat not found",);
          }

          return jsonResponse({ ok: true, },);
        },
        {
          body: ChatRenameBody,
          params: ChatIdParams,
          response: {
            200: SuccessResponse,
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
          },
        },
      )
      .use(convertToGroupRoutes(opts, prefix,),)
      .delete(
        `${prefix}/chats/:id`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const userRole = (ctx as { userRole?: string | null }).userRole as string | null;
          const id = (ctx.params as { id: string }).id;

          // hardDeleteChat enforces the settings-access guard and cascades to
          // messages, asset_links, actor_memories (shared memories) and the
          // parent row — same shape as the batch path with the per-chat
          // ownership check from the route layer.
          const result = await hardDeleteChat(database, id, userId, userRole,);
          if ("code" in result) {
            const status = result.code === "not_found"
              ? HttpStatus.NotFound
              : HttpStatus.Forbidden;

            return jsonError(result.message, status, result.code,);
          }

          return jsonNoContent();
        },
        {
          params: ChatIdParams,
          response: { 204: t.Void(), 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, },
        },
      )
      .use(gmGuidanceRoutes(opts, prefix,),)
      .use(promptTemplateRoutes(opts, prefix,),)
      .use(promptSectionsRoutes(opts, prefix,),)
      .use(archiveRoutes(opts, prefix,),)
      .use(turnSkipRoutes(opts, prefix,),)
  );
}

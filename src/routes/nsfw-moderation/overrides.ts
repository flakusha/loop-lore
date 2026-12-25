// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * NSFW Moderation — per-chat / per-world override, plus effective-NSFW lookup.
 */
import { Elysia, t, } from "elysia";
import { checkChatAccess, } from "../../chat/service";
import { NsfwModerationService, } from "../../nsfw/moderation-service";
import { notFound, } from "../../validation/middleware";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { moderationServerError, requireModerationAction, } from "./shared";
import type { HandlerOpts, } from "./types";

const nsfwOverrideBody = t.Object({
  override: t.Union([t.Literal("enabled",), t.Literal("disabled",), t.Null(),],),
},);

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { nsfw: { moderation: { ...; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function overridesRoutes(opts: HandlerOpts, prefix = "/api",) {
  const svc = new NsfwModerationService(opts.database,);
  const database = opts.database;

  return (
    new Elysia({ name: "nsfw-moderation-overrides", },)
      .get(`${prefix}/nsfw/moderation/effective/:chatId`, async (ctx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const access = await checkChatAccess(
          database,
          ctx.params.chatId,
          userId,
          requestAuth(ctx,).userRole,
        );

        if (!access.ok) { return notFound("Chat not found",); }
        try {
          const result = await svc.getEffectiveNsfw(
            ctx.params.chatId,
            userId,
          );

          return jsonResponse({ ...SuccessResponse, data: result, },);
        } catch (error: unknown) {
          return moderationServerError("get effective NSFW failed", error,);
        }
      }, {
        params: t.Object({ chatId: t.String(), },),
        response: { 200: SuccessResponse, 422: ErrorResponse, 500: ErrorResponse, },
      },)
      .put(`${prefix}/nsfw/moderation/chat/:chatId`, async (ctx,) => {
        const auth = requireModerationAction(ctx,);
        if (typeof auth !== "string") { return auth; }
        // Chat-scoped guard: the moderator must also be able to access the
        // chat they are flipping the override on.
        const access = await checkChatAccess(
          database,
          ctx.params.chatId,
          auth,
          requestAuth(ctx,).userRole,
        );

        if (!access.ok) { return notFound("Chat not found",); }
        try {
          const { override, } = ctx.body as { override: "enabled" | "disabled" | null };
          await svc.setChatNsfwOverride(ctx.params.chatId, override, auth,);
          return jsonResponse(SuccessResponse,);
        } catch (error: unknown) {
          return moderationServerError("set chat NSFW override failed", error,);
        }
      }, {
        params: t.Object({ chatId: t.String(), },),
        body: nsfwOverrideBody,
        response: { 200: SuccessResponse, 422: ErrorResponse, 500: ErrorResponse, },
      },)
      .put(`${prefix}/nsfw/moderation/world/:worldId`, async (ctx,) => {
        const auth = requireModerationAction(ctx,);
        if (typeof auth !== "string") { return auth; }
        try {
          const { override, } = ctx.body as { override: "enabled" | "disabled" | null };
          await svc.setWorldNsfwOverride(ctx.params.worldId, override, auth,);
          return jsonResponse(SuccessResponse,);
        } catch (error: unknown) {
          return moderationServerError("set world NSFW override failed", error,);
        }
      }, {
        params: t.Object({ worldId: t.String(), },),
        body: nsfwOverrideBody,
        response: { 200: SuccessResponse, 422: ErrorResponse, 500: ErrorResponse, },
      },)
  );
}

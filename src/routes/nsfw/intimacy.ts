// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { IntimacyService, } from "../../rpg/intimacy/service";
import { ErrorResponse, NsfwIntimacyActionBody, } from "../../validation/schemas";
import { internalError, jsonError, jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import {
  checkNsfwTargetAccess,
  log,
  nsfwAccessErrorResponse,
  requireNsfwActorAccess,
  requireNsfwRouteAccess,
} from "./shared";
import type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { nsfw: { intimacy: { ...; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function intimacyRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;
  const intimacyService = new IntimacyService(database,);

  return (
    new Elysia({ name: "nsfw-intimacy", },)
      .get(
        `${prefix}/nsfw/intimacy/:actorId/:targetId`,
        async (ctx,) => {
          const auth = await requireNsfwActorAccess(database, ctx.params.actorId, requestAuth(ctx,),);
          if (typeof auth !== "string") { return auth; }
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            const worldId = (ctx.query.worldId as string) ?? null;
            const pair = await intimacyService.getPair(
              ctx.params.actorId,
              ctx.params.targetId,
              worldId,
            );

            return jsonResponse(pair,);
          } catch (error) {
            return internalError(log(), "Failed to get intimacy pair", error,);
          }
        },
        { response: { 200: t.Any(), 401: ErrorResponse, 403: ErrorResponse, 500: ErrorResponse, }, },
      )
      .get(
        `${prefix}/nsfw/intimacy/:actorId`,
        async (ctx,) => {
          const auth = await requireNsfwActorAccess(database, ctx.params.actorId, requestAuth(ctx,),);
          if (typeof auth !== "string") { return auth; }
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const access = await requireNsfwRouteAccess(database, config, userId,);
          if (!access.ok) { return nsfwAccessErrorResponse(access.reason,); }
          try {
            const worldId = (ctx.query.worldId as string) ?? undefined;
            const pairs = await intimacyService.getActorPairs(
              ctx.params.actorId,
              worldId,
            );

            return jsonResponse(pairs,);
          } catch (error) {
            return internalError(log(), "Failed to get actor pairs", error,);
          }
        },
        { response: { 200: t.Any(), 401: ErrorResponse, 403: ErrorResponse, 500: ErrorResponse, }, },
      )
      .post(
        `${prefix}/nsfw/intimacy/action`,
        async (ctx,) => {
          try {
            const userId = requireUserId(ctx,);
            if (typeof userId !== "string") { return userId; }
            const body = ctx.body;
            const chatId = (body.chatId as string) ?? null;
            const actorId = (body.actorId as string) ?? "";
            const targetActorId = (body.targetActorId as string) ?? "";

            const ownership = await requireNsfwActorAccess(database, actorId, requestAuth(ctx,),);
            if (typeof ownership !== "string") { return ownership; }

            if (
              targetActorId &&
              !(await checkNsfwTargetAccess(database, targetActorId, userId, requestAuth(ctx,).userRole, chatId,))
            ) {
              return jsonError("Forbidden", 403,);
            }

            const consent = await requireNsfwRouteAccess(database, config, userId, {
              chatId,
              actorId,
            },);

            if (!consent.ok) { return nsfwAccessErrorResponse(consent.reason,); }

            const result = await intimacyService.applyAction({
              database,
              actorId,
              targetActorId,
              worldId: (body.worldId as string) ?? null,
              action: {
                id: body.actionId as string,
                name: body.actionName as string,
                type: body.actionType as any,
                delta: body.delta as number,
                minIntimacy: (body.minIntimacy as number) ?? 0,
                requiresConsent: (body.requiresConsent as boolean) ?? false,
              },
              context: body.context as string | undefined,
            },);

            return jsonResponse(result,);
          } catch (error) {
            return internalError(log(), "Failed to apply intimacy action", error,);
          }
        },
        { body: NsfwIntimacyActionBody, response: { 200: t.Any(), 422: ErrorResponse, }, },
      )
  );
}
